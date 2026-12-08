import { randomUUID } from 'node:crypto';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import uploadConfig from '../config/upload.config';
import videoConfig from '../config/video.config';
import { QueueModule } from '../queue/queue.module';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VIDEO_FAILURE_REASONS } from './videos.constants';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosService (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let service: VideosService;
  let videoRepository: Repository<Video>;
  let channel: Channel;

  const createVideo = async (
    overrides: Partial<Video> = {},
  ): Promise<Video> => {
    const id = randomUUID();
    return videoRepository.save(
      videoRepository.create({
        id,
        public_id: randomUUID().replace(/-/g, '').slice(0, 11),
        channel_id: channel.id,
        title: 'Weekend trip',
        source_key: `videos/${id}/source`,
        upload_id: 'upload-1',
        declared_size_bytes: 2048,
        ...overrides,
      }),
    );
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
    service = module.get(VideosService);
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const suffix = randomUUID().slice(0, 8);
    const user = await dataSource.getRepository(User).save({
      email: `videos-svc-${suffix}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'Travel',
      nickname: `travel-${suffix}`,
      user_id: user.id,
    });
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await module.close();
  });

  describe('findByPublicId', () => {
    it('should return the video with the given public id', async () => {
      const video = await createVideo();
      await createVideo();

      const found = await service.findByPublicId(video.public_id);

      expect(found?.id).toBe(video.id);
      expect(found?.channel).toBeUndefined();
    });

    it('should load the channel when withChannel is set', async () => {
      const video = await createVideo();

      const found = await service.findByPublicId(video.public_id, {
        withChannel: true,
      });

      expect(found?.channel.user_id).toBe(channel.user_id);
    });

    it('should return null for an unknown public id', async () => {
      await createVideo();

      expect(await service.findByPublicId('unknown0000')).toBeNull();
    });
  });

  describe('findById', () => {
    it('should return the video or null', async () => {
      const video = await createVideo();

      expect((await service.findById(video.id))?.public_id).toBe(
        video.public_id,
      );
      expect(await service.findById(randomUUID())).toBeNull();
    });
  });

  describe('transition', () => {
    it('should move the video and write the patch when it is in the expected status', async () => {
      const video = await createVideo();

      const changed = await service.transition(
        video.id,
        VideoStatus.DRAFT,
        VideoStatus.PROCESSING,
        { upload_id: null, size_bytes: 2048 },
      );

      expect(changed).toBe(true);
      const row = await videoRepository.findOneByOrFail({ id: video.id });
      expect(row.status).toBe(VideoStatus.PROCESSING);
      expect(row.upload_id).toBeNull();
      expect(row.size_bytes).toBe(2048);
    });

    it('should return false and leave the row untouched when the status differs', async () => {
      const video = await createVideo({ status: VideoStatus.PROCESSING });
      const before = await videoRepository.findOneByOrFail({ id: video.id });

      const changed = await service.transition(
        video.id,
        VideoStatus.DRAFT,
        VideoStatus.PROCESSING,
        { upload_id: null, size_bytes: 1 },
      );

      expect(changed).toBe(false);
      const after = await videoRepository.findOneByOrFail({ id: video.id });
      expect(after).toEqual(before);
    });

    it('should return false for an unknown id', async () => {
      const changed = await service.transition(
        randomUUID(),
        VideoStatus.DRAFT,
        VideoStatus.PROCESSING,
      );

      expect(changed).toBe(false);
    });

    it('should let only one of two concurrent transitions from the same status win', async () => {
      const video = await createVideo();

      const results = await Promise.all([
        service.transition(video.id, VideoStatus.DRAFT, VideoStatus.PROCESSING),
        service.transition(video.id, VideoStatus.DRAFT, VideoStatus.FAILED, {
          failure_reason: VIDEO_FAILURE_REASONS.UPLOAD_ABORTED,
        }),
      ]);

      expect(results.filter(Boolean)).toHaveLength(1);
    });

    it('should refresh updated_at', async () => {
      const video = await createVideo();
      await dataSource.query(
        `UPDATE "videos" SET "updated_at" = now() - interval '1 day' WHERE "id" = $1`,
        [video.id],
      );
      const before = await videoRepository.findOneByOrFail({ id: video.id });

      await service.transition(
        video.id,
        VideoStatus.DRAFT,
        VideoStatus.PROCESSING,
      );

      const after = await videoRepository.findOneByOrFail({ id: video.id });
      expect(after.updated_at.getTime()).toBeGreaterThan(
        before.updated_at.getTime(),
      );
    });

    it('should be rejected by the check constraint when moving to failed without a reason', async () => {
      const video = await createVideo();

      await expect(
        service.transition(video.id, VideoStatus.DRAFT, VideoStatus.FAILED),
      ).rejects.toThrow();
    });
  });
});
