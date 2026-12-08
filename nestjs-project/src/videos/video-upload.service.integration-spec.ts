import { randomBytes, randomUUID } from 'node:crypto';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import uploadConfig from '../config/upload.config';
import { QueueModule } from '../queue/queue.module';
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
} from './video.exceptions';
import { VideosModule } from './videos.module';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoUploadService (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let service: VideoUploadService;
  let storage: StorageService;
  let videoRepository: Repository<Video>;
  let user: User;
  let channel: Channel;

  const abortOpenUploads = async (): Promise<void> => {
    const drafts = await videoRepository.find({
      where: { status: VideoStatus.DRAFT },
    });
    for (const draft of drafts) {
      if (draft.upload_id) {
        await storage.abortMultipartUpload(draft.source_key, draft.upload_id);
      }
    }
  };

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [queueConfig, storageConfig, uploadConfig],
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
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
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
    await abortOpenUploads();
  });

  afterAll(async () => {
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
  });
});
