import { randomBytes, randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication, ValidationPipe } from '@nestjs/common';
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
  VIDEO_JOBS,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../src/queue/queue.constants';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { User } from '../src/users/entities/user.entity';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';

interface PartUrlsBody {
  parts: { partNumber: number; url: string }[];
}

interface CompletedPart {
  partNumber: number;
  etag: string;
}

const PASSWORD = 'password123';
const PART_SIZE = 5242880;
// Two parts with the 5 MiB part size of the test env.
const DRAFT_SIZE = 10485760;

describe('videos-upload-complete', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let queue: Queue<ProcessVideoJobData>;
  let throttlerStorage: ThrottlerStorageService;
  let ownerToken: string;
  let otherToken: string;
  let publicId: string;
  let partUrls: Map<number, string>;

  const http = () => request(app.getHttpServer());
  const complete = (id: string, token: string, parts: CompletedPart[]) =>
    http()
      .post(`/videos/${id}/upload/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts });
  const errorOf = (res: request.Response): string | undefined =>
    (res.body as { error?: string }).error;

  /** Registers a user (which creates its channel), confirms it and logs in. */
  const verifiedUserToken = async (): Promise<string> => {
    const email = `complete-${randomUUID().slice(0, 8)}@example.com`;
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

  /** PUTs `size` random bytes into the part URL and returns the part's ETag. */
  const putPart = async (
    partNumber: number,
    size: number,
  ): Promise<CompletedPart> => {
    const put = await fetch(partUrls.get(partNumber)!, {
      method: 'PUT',
      body: new Uint8Array(randomBytes(size)),
    });
    expect(put.status).toBe(200);
    const etag = put.headers.get('etag');
    expect(etag).toBeTruthy();
    return { partNumber, etag: etag! };
  };

  const uploadBothParts = async (): Promise<CompletedPart[]> => [
    await putPart(1, PART_SIZE),
    await putPart(2, PART_SIZE),
  ];

  const draftRow = (): Promise<Video> =>
    videoRepository.findOneByOrFail({ public_id: publicId });

  const totalJobs = async (): Promise<number> => {
    const counts = await queue.getJobCounts();
    return Object.values(counts).reduce((sum, n) => sum + n, 0);
  };

  beforeAll(async () => {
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
    queue = moduleFixture.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
    jest
      .spyOn(moduleFixture.get(MailService), 'sendConfirmationEmail')
      .mockResolvedValue(undefined);
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    throttlerStorage.storage.clear();
    ownerToken = await verifiedUserToken();
    otherToken = await verifiedUserToken();
    const draft = await http()
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        title: 'Two parts',
        sizeBytes: DRAFT_SIZE,
        contentType: 'video/mp4',
      })
      .expect(201);
    publicId = (draft.body as { publicId: string }).publicId;
    const urls = await http()
      .post(`/videos/${publicId}/upload/part-urls`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ partNumbers: [1, 2] })
      .expect(200);
    partUrls = new Map(
      (urls.body as PartUrlsBody).parts.map((part) => [
        part.partNumber,
        part.url,
      ]),
    );
  });

  afterEach(async () => {
    // Abort open multipart uploads and delete completed objects in the test bucket.
    for (const video of await videoRepository.find()) {
      if (video.upload_id) {
        await storage.abortMultipartUpload(video.source_key, video.upload_id);
      }
      await storage.deleteObject(video.source_key);
    }
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await cleanAllTables(dataSource);
    await app.close();
  });

  // 1. Conclusão do upload e disparo do processamento

  test('complete-dispara-processamento', async () => {
    const parts = await uploadBothParts();

    const res = await complete(publicId, ownerToken, parts);

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ publicId, status: 'processing' });
    const row = await draftRow();
    expect(row.status).toBe(VideoStatus.PROCESSING);
    expect(row.size_bytes).toBe(DRAFT_SIZE);
    expect(row.upload_id).toBeNull();
    const job = await queue.getJob(row.id);
    expect(job).toBeDefined();
    expect(job!.name).toBe(VIDEO_JOBS.PROCESS);
  });

  test('complete-repetido-retorna-409-sem-novo-job', async () => {
    const parts = await uploadBothParts();
    const first = await complete(publicId, ownerToken, parts);
    expect(first.status).toBe(202);

    const again = await complete(publicId, ownerToken, parts);

    expect(again.status).toBe(409);
    expect(errorOf(again)).toBe('VIDEO_NOT_IN_DRAFT');
    const row = await draftRow();
    expect(await queue.getJob(row.id)).toBeDefined();
    expect(await totalJobs()).toBe(1);
  });

  // 2. Conclusão do upload — respostas de erro

  test('tamanho-menor-que-o-declarado-retorna-422', async () => {
    const parts = [await putPart(1, PART_SIZE), await putPart(2, 1048576)];

    const res = await complete(publicId, ownerToken, parts);

    expect(res.status).toBe(422);
    expect(errorOf(res)).toBe('UPLOAD_SIZE_MISMATCH');
    const row = await draftRow();
    expect(row.status).toBe(VideoStatus.FAILED);
    expect(row.failure_reason).toBe('UPLOAD_SIZE_MISMATCH');
    await expect(storage.headObject(row.source_key)).rejects.toThrow();
    expect(await totalJobs()).toBe(0);
  });

  test('lista-de-partes-invalida-mantem-draft', async () => {
    const [part1] = await uploadBothParts();

    const missing = await complete(publicId, ownerToken, [part1]);
    expect(missing.status).toBe(422);
    expect(errorOf(missing)).toBe('INVALID_UPLOAD_PARTS');

    const wrongEtag = await complete(publicId, ownerToken, [
      part1,
      { partNumber: 2, etag: `"${'0'.repeat(32)}"` },
    ]);
    expect(wrongEtag.status).toBe(422);
    expect(errorOf(wrongEtag)).toBe('INVALID_UPLOAD_PARTS');

    const row = await draftRow();
    expect(row.status).toBe(VideoStatus.DRAFT);
    expect(row.upload_id).not.toBeNull();
  });

  test('nao-dono-retorna-404', async () => {
    const parts = await uploadBothParts();

    const res = await complete(publicId, otherToken, parts);

    expect(res.status).toBe(404);
    expect(errorOf(res)).toBe('VIDEO_NOT_FOUND');
    expect((await draftRow()).status).toBe(VideoStatus.DRAFT);
  });
});
