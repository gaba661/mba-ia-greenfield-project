import { randomBytes, randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import uploadConfig from '../config/upload.config';
import videoConfig from '../config/video.config';
import {
  VIDEO_JOBS,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../queue/queue.constants';
import { QueueModule } from '../queue/queue.module';
import { StorageUploadNotFoundError } from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoUploadService } from './video-upload.service';
import {
  UnsupportedFormatException,
  UploadExpiredException,
  UploadSizeMismatchException,
} from './video.exceptions';
import { VideosModule } from './videos.module';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoUploadService (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let service: VideoUploadService;
  let storage: StorageService;
  let videoRepository: Repository<Video>;
  let queue: Queue<ProcessVideoJobData>;
  let user: User;
  let channel: Channel;

  /** Aborts open multipart uploads and deletes completed source objects. */
  const cleanStorage = async (): Promise<void> => {
    for (const video of await videoRepository.find()) {
      if (video.upload_id) {
        await storage.abortMultipartUpload(video.source_key, video.upload_id);
      }
      await storage.deleteObject(video.source_key);
    }
  };

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [queueConfig, storageConfig, uploadConfig, videoConfig],
        }),
        QueueModule,
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        VideosModule,
      ],
    }).compile();
    service = module.get(VideoUploadService);
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    const suffix = randomUUID().slice(0, 8);
    user = await dataSource.getRepository(User).save({
      email: `uploader-${suffix}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'Uploader',
      nickname: `uploader-${suffix}`,
      user_id: user.id,
    });
  });

  afterEach(async () => {
    await cleanStorage();
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await cleanAllTables(dataSource);
    await module.close();
  });

  it('should store the draft with an upload id the storage recognizes', async () => {
    const result = await service.initiate(user.id, {
      title: 'Trip to the coast',
      sizeBytes: 12_000_000,
      contentType: 'video/webm',
    });

    const row = await videoRepository.findOneByOrFail({
      public_id: result.publicId,
    });
    expect(row).toMatchObject({
      channel_id: channel.id,
      title: 'Trip to the coast',
      status: VideoStatus.DRAFT,
      source_key: `videos/${row.id}/source`,
      declared_size_bytes: 12_000_000,
      thumbnail_key: null,
    });
    expect(row.upload_id).toEqual(expect.any(String));
    await expect(
      storage.listParts(row.source_key, row.upload_id!),
    ).resolves.toEqual([]);
  });

  it('should report the part contract of the configured part size', async () => {
    const result = await service.initiate(user.id, {
      title: 'Short clip',
      sizeBytes: 12_000_000,
      contentType: 'video/mp4',
    });

    // The test env sets UPLOAD_PART_SIZE_BYTES to the 5 MiB S3 minimum.
    expect(result.partSizeBytes).toBe(5242880);
    expect(result.partCount).toBe(3);
  });

  it('should write nothing when the content type is rejected', async () => {
    await expect(
      service.initiate(user.id, {
        title: 'Old format',
        sizeBytes: 1000,
        contentType: 'video/x-msvideo',
      }),
    ).rejects.toBeInstanceOf(UnsupportedFormatException);

    expect(await videoRepository.count()).toBe(0);
  });

  describe('part URLs and resume', () => {
    // Two parts with the 5 MiB part size of the test env.
    const SIZE = 10485760;
    const PART_SIZE = 5242880;

    const startDraft = async (): Promise<string> =>
      (
        await service.initiate(user.id, {
          title: 'Two parts',
          sizeBytes: SIZE,
          contentType: 'video/mp4',
        })
      ).publicId;

    it('should issue a part URL that accepts the PUT and list the part with its ETag', async () => {
      const publicId = await startDraft();

      const batch = await service.issuePartUrls(user.id, publicId, [1]);
      const put = await fetch(batch.parts[0].url, {
        method: 'PUT',
        body: new Uint8Array(randomBytes(PART_SIZE)),
      });
      const etag = put.headers.get('etag');
      const parts = await service.listUploadedParts(user.id, publicId);

      expect(put.status).toBe(200);
      expect(etag).toBeTruthy();
      expect(parts).toEqual({
        publicId,
        partSizeBytes: PART_SIZE,
        partCount: 2,
        uploadedParts: [{ partNumber: 1, etag, sizeBytes: PART_SIZE }],
      });
    });

    it('should mark the draft failed when the storage no longer knows the upload', async () => {
      const publicId = await startDraft();
      const row = await videoRepository.findOneByOrFail({
        public_id: publicId,
      });
      await storage.abortMultipartUpload(row.source_key, row.upload_id!);

      await expect(
        service.listUploadedParts(user.id, publicId),
      ).rejects.toBeInstanceOf(UploadExpiredException);

      const after = await videoRepository.findOneByOrFail({ id: row.id });
      expect(after.status).toBe(VideoStatus.FAILED);
      expect(after.failure_reason).toBe('UPLOAD_EXPIRED');
      expect(after.upload_id).toBeNull();
    });

    describe('complete', () => {
      /** Signs the given parts and PUTs `sizes[i]` random bytes into part i+1. */
      const uploadParts = async (
        publicId: string,
        sizes: number[],
      ): Promise<{ partNumber: number; etag: string }[]> => {
        const numbers = sizes.map((_, i) => i + 1);
        const batch = await service.issuePartUrls(user.id, publicId, numbers);
        return Promise.all(
          batch.parts.map(async ({ partNumber, url }) => {
            const put = await fetch(url, {
              method: 'PUT',
              body: new Uint8Array(randomBytes(sizes[partNumber - 1])),
            });
            expect(put.status).toBe(200);
            return { partNumber, etag: put.headers.get('etag')! };
          }),
        );
      };

      it('should move a two-part upload to processing and enqueue its process job', async () => {
        const publicId = await startDraft();
        const parts = await uploadParts(publicId, [PART_SIZE, PART_SIZE]);

        const result = await service.complete(user.id, publicId, parts);

        expect(result).toEqual({ publicId, status: VideoStatus.PROCESSING });
        const row = await videoRepository.findOneByOrFail({
          public_id: publicId,
        });
        expect(row.status).toBe(VideoStatus.PROCESSING);
        expect(row.size_bytes).toBe(SIZE);
        expect(row.upload_id).toBeNull();
        await expect(storage.headObject(row.source_key)).resolves.toBe(SIZE);
        const job = await queue.getJob(row.id);
        expect(job?.name).toBe(VIDEO_JOBS.PROCESS);
        expect(job?.data).toEqual({ videoId: row.id });
      });

      it('should delete the object and mark the video failed when fewer bytes arrived', async () => {
        const publicId = await startDraft();
        const parts = await uploadParts(publicId, [PART_SIZE, 1048576]);

        await expect(
          service.complete(user.id, publicId, parts),
        ).rejects.toBeInstanceOf(UploadSizeMismatchException);

        const row = await videoRepository.findOneByOrFail({
          public_id: publicId,
        });
        expect(row.status).toBe(VideoStatus.FAILED);
        expect(row.failure_reason).toBe('UPLOAD_SIZE_MISMATCH');
        expect(row.upload_id).toBeNull();
        await expect(storage.headObject(row.source_key)).rejects.toThrow();
        expect(await queue.getJob(row.id)).toBeUndefined();
      });
    });

    describe('abort', () => {
      it('should discard the multipart in the storage and keep the row as failed', async () => {
        const publicId = await startDraft();
        const batch = await service.issuePartUrls(user.id, publicId, [1]);
        const put = await fetch(batch.parts[0].url, {
          method: 'PUT',
          body: new Uint8Array(randomBytes(PART_SIZE)),
        });
        expect(put.status).toBe(200);
        const before = await videoRepository.findOneByOrFail({
          public_id: publicId,
        });

        await service.abort(user.id, publicId);

        await expect(
          storage.listParts(before.source_key, before.upload_id!),
        ).rejects.toBeInstanceOf(StorageUploadNotFoundError);
        const after = await videoRepository.findOneByOrFail({ id: before.id });
        expect(after.status).toBe(VideoStatus.FAILED);
        expect(after.failure_reason).toBe('UPLOAD_ABORTED');
        expect(after.upload_id).toBeNull();
      });

      it('should still mark the draft failed when the storage already lost the upload', async () => {
        const publicId = await startDraft();
        const row = await videoRepository.findOneByOrFail({
          public_id: publicId,
        });
        await storage.abortMultipartUpload(row.source_key, row.upload_id!);

        await service.abort(user.id, publicId);

        const after = await videoRepository.findOneByOrFail({ id: row.id });
        expect(after.status).toBe(VideoStatus.FAILED);
        expect(after.failure_reason).toBe('UPLOAD_ABORTED');
      });
    });
  });
});
