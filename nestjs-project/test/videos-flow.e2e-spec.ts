import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { getQueueToken } from '@nestjs/bullmq';
import {
  INestApplication,
  INestApplicationContext,
  ValidationPipe,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import {
  VIDEO_MAINTENANCE_QUEUE,
  VIDEO_PROCESSING_QUEUE,
} from '../src/queue/queue.constants';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import {
  createMediaFixtures,
  createMultiPartMp4,
  removeMediaFixtures,
  type MediaFixtures,
} from '../src/test/media-fixtures';
import { User } from '../src/users/entities/user.entity';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import { VideoMaintenanceProcessor } from '../src/video-processing/video-maintenance.processor';
import { VideoProcessor } from '../src/video-processing/video.processor';
import { WorkerModule } from '../src/worker.module';
import { MultipartUploadClient } from './support/multipart-upload-client';

interface PlaybackBody {
  title: string;
  durationSeconds: number;
  streamUrl: string;
  downloadUrl: string;
  thumbnailUrl: string;
}

const PASSWORD = 'password123';
const PART_SIZE = 5242880;
const PROCESSING_TIMEOUT_MS = 60_000;
const FLOW_TEST_TIMEOUT_MS = 120_000;

describe('videos-flow', () => {
  let app: INestApplication<App>;
  let worker: INestApplicationContext;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let fixtures: MediaFixtures;
  let multiPartMp4: string;
  let client: MultipartUploadClient;

  const http = () => request(app.getHttpServer());
  const errorOf = (res: request.Response): string | undefined =>
    (res.body as { error?: string }).error;

  /** Registers a user (which creates its channel), confirms it and logs in. */
  const verifiedUserToken = async (): Promise<string> => {
    const email = `flow-${randomUUID().slice(0, 8)}@example.com`;
    await http()
      .post('/auth/register')
      .send({ email, password: PASSWORD })
      .expect(201);
    await dataSource
      .getRepository(User)
      .update({ email }, { is_confirmed: true });
    const login = await http()
      .post('/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    return (login.body as { access_token: string }).access_token;
  };

  /** Polls the row until the in-process worker moves it out of `processing`. */
  const waitForProcessed = async (publicId: string): Promise<Video> => {
    const deadline = Date.now() + PROCESSING_TIMEOUT_MS;
    for (;;) {
      const video = await videoRepository.findOneByOrFail({
        public_id: publicId,
      });
      if (video.status !== VideoStatus.PROCESSING) {
        return video;
      }
      if (Date.now() > deadline) {
        throw new Error(`Video ${publicId} still processing after timeout`);
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  };

  /** Empties the test-prefix queues `context` registers. */
  const obliterateQueues = async (
    context: INestApplicationContext,
    names: string[],
  ): Promise<void> => {
    for (const name of names) {
      await context
        .get<Queue>(getQueueToken(name), { strict: false })
        .obliterate({ force: true });
    }
  };

  beforeAll(async () => {
    fixtures = await createMediaFixtures();
    multiPartMp4 = join(fixtures.dir, 'multi-part.mp4');
    await createMultiPartMp4(multiPartMp4);

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    storage = moduleFixture.get(StorageService);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
    jest
      .spyOn(moduleFixture.get(MailService), 'sendConfirmationEmail')
      .mockResolvedValue(undefined);

    // Leftover jobs of other suites must not reach the worker.
    await obliterateQueues(app, [VIDEO_PROCESSING_QUEUE]);
    // The video worker, as `src/worker.ts` boots it, on the test prefix.
    worker = await NestFactory.createApplicationContext(WorkerModule, {
      logger: ['error', 'warn'],
    });
    await Promise.all([
      worker.get(VideoProcessor).worker.waitUntilReady(),
      worker.get(VideoMaintenanceProcessor).worker.waitUntilReady(),
    ]);
  }, FLOW_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
    client = new MultipartUploadClient(app, await verifiedUserToken());
  });

  afterEach(async () => {
    for (const video of await videoRepository.find()) {
      if (video.upload_id) {
        await storage.abortMultipartUpload(video.source_key, video.upload_id);
      }
      await storage.deleteObject(video.source_key);
      if (video.thumbnail_key) {
        await storage.deleteObject(video.thumbnail_key);
      }
    }
  });

  afterAll(async () => {
    if (worker) {
      // Also drops the sweep scheduler the worker registered on boot.
      await obliterateQueues(worker, [
        VIDEO_PROCESSING_QUEUE,
        VIDEO_MAINTENANCE_QUEUE,
      ]);
      await worker.close();
    }
    await cleanAllTables(dataSource);
    await app.close();
    await removeMediaFixtures(fixtures);
  });

  test(
    'multi-part MP4 reaches ready and is served for streaming and download',
    async () => {
      const fileSize = (await stat(multiPartMp4)).size;

      const upload = await client.upload(multiPartMp4, {
        title: 'Trip to the coast',
        contentType: 'video/mp4',
      });

      expect(upload.session.partSizeBytes).toBe(PART_SIZE);
      expect(upload.session.partCount).toBeGreaterThan(1);
      expect(upload.putPartNumbers).toHaveLength(upload.session.partCount);
      expect(upload.completeStatus).toBe(202);
      const processed = await waitForProcessed(upload.session.publicId);
      expect(processed.status).toBe(VideoStatus.READY);

      const res = await http().get(`/videos/${upload.session.publicId}`);

      expect(res.status).toBe(200);
      const body = res.body as PlaybackBody;
      expect(body.title).toBe('Trip to the coast');
      expect(body.durationSeconds).toBeGreaterThan(0);

      const range = await fetch(body.streamUrl, {
        headers: { Range: 'bytes=0-1023' },
      });
      expect(range.status).toBe(206);
      expect(range.headers.get('content-type')).toBe('video/mp4');
      expect((await range.arrayBuffer()).byteLength).toBe(1024);

      const download = await fetch(body.downloadUrl);
      expect(download.status).toBe(200);
      expect((await download.arrayBuffer()).byteLength).toBe(fileSize);

      const thumbnail = await fetch(body.thumbnailUrl);
      expect(thumbnail.status).toBe(200);
      expect(thumbnail.headers.get('content-type')).toBe('image/jpeg');
    },
    FLOW_TEST_TIMEOUT_MS,
  );

  test(
    'interrupted upload resumes from the uploaded parts and reaches ready',
    async () => {
      const interrupted = await client.upload(multiPartMp4, {
        title: 'Resumed upload',
        contentType: 'video/mp4',
        stopAfterParts: 1,
      });
      expect(interrupted.putPartNumbers).toEqual([1]);
      expect(interrupted.completeStatus).toBeUndefined();

      const resumed = await client.resume(
        multiPartMp4,
        interrupted.session.publicId,
      );

      expect(resumed.putPartNumbers).not.toContain(1);
      expect(resumed.putPartNumbers).toHaveLength(
        interrupted.session.partCount - 1,
      );
      expect(resumed.completeStatus).toBe(202);
      const processed = await waitForProcessed(interrupted.session.publicId);
      expect(processed.status).toBe(VideoStatus.READY);
    },
    FLOW_TEST_TIMEOUT_MS,
  );

  test(
    'file outside the allowlist declared as video/mp4 fails as UNSUPPORTED_FORMAT and is not exposed',
    async () => {
      const upload = await client.upload(fixtures.unsupported, {
        title: 'Not playable',
        contentType: 'video/mp4',
      });
      expect(upload.completeStatus).toBe(202);

      const processed = await waitForProcessed(upload.session.publicId);

      expect(processed.status).toBe(VideoStatus.FAILED);
      expect(processed.failure_reason).toBe('UNSUPPORTED_FORMAT');
      const res = await http().get(`/videos/${upload.session.publicId}`);
      expect(res.status).toBe(404);
      expect(errorOf(res)).toBe('VIDEO_NOT_FOUND');
    },
    FLOW_TEST_TIMEOUT_MS,
  );
});
