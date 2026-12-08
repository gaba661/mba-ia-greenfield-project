import { randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule, type ConfigType } from '@nestjs/config';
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
  VIDEO_MAINTENANCE_QUEUE,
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
import { failJobByStalling } from '../test/stalled-job';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { generatePublicId } from '../videos/public-id.util';
import { sourceKey } from '../videos/video-object-keys';
import { VideoProcessingProducer } from '../videos/video-processing.producer';
import { VideoMaintenanceScheduler } from './video-maintenance.scheduler';
import { VideoMaintenanceService } from './video-maintenance.service';
import { VideoProcessingModule } from './video-processing.module';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

jest.setTimeout(30000);

describe('VideoMaintenanceService (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let service: VideoMaintenanceService;
  let scheduler: VideoMaintenanceScheduler;
  let producer: VideoProcessingProducer;
  let processingQueue: Queue<ProcessVideoJobData>;
  let maintenanceQueue: Queue;
  let queueSettings: ConfigType<typeof queueConfig>;
  let channel: Channel;

  /** Stores a video in `status`, last touched `ageSql` ago (e.g. '25 hours'). */
  const videoIn = async (
    status: VideoStatus,
    ageSql: string,
    { withUpload = false } = {},
  ): Promise<Video> => {
    const id = randomUUID();
    const key = sourceKey(id);
    const uploadId = withUpload
      ? await storage.createMultipartUpload(key)
      : null;
    await videoRepository.insert({
      id,
      public_id: generatePublicId(),
      channel_id: channel.id,
      title: 'Sweep test',
      status,
      source_key: key,
      upload_id: uploadId,
      declared_size_bytes: 10485760,
    });
    await dataSource.query(
      `UPDATE videos SET updated_at = now() - $2::interval WHERE id = $1`,
      [id, ageSql],
    );
    return videoRepository.findOneByOrFail({ id });
  };

  const rowOf = (video: Video): Promise<Video> =>
    videoRepository.findOneByOrFail({ id: video.id });

  const totalJobs = async (): Promise<number> => {
    const counts = await processingQueue.getJobCounts();
    return Object.values(counts).reduce((sum, n) => sum + n, 0);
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
        VideoProcessingModule,
      ],
    }).compile();
    service = module.get(VideoMaintenanceService);
    scheduler = module.get(VideoMaintenanceScheduler);
    producer = module.get(VideoProcessingProducer);
    storage = module.get(StorageService);
    processingQueue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    maintenanceQueue = module.get(getQueueToken(VIDEO_MAINTENANCE_QUEUE));
    queueSettings = module.get(queueConfig.KEY);
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await processingQueue.obliterate({ force: true });
    await maintenanceQueue.obliterate({ force: true });
    const suffix = randomUUID().slice(0, 8);
    const user = await dataSource.getRepository(User).save({
      email: `sweep-${suffix}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'Sweep',
      nickname: `sweep-${suffix}`,
      user_id: user.id,
    });
  });

  afterEach(async () => {
    for (const video of await videoRepository.find()) {
      if (video.upload_id) {
        await storage.abortMultipartUpload(video.source_key, video.upload_id);
      }
    }
  });

  afterAll(async () => {
    await processingQueue.obliterate({ force: true });
    await maintenanceQueue.obliterate({ force: true });
    await cleanAllTables(dataSource);
    await module.close();
  });

  describe('expireStaleDrafts', () => {
    it('should abort the multipart of a draft untouched for 25 h and mark it expired', async () => {
      const draft = await videoIn(VideoStatus.DRAFT, '25 hours', {
        withUpload: true,
      });

      await expect(service.expireStaleDrafts()).resolves.toBe(1);

      const row = await rowOf(draft);
      expect(row.status).toBe(VideoStatus.FAILED);
      expect(row.failure_reason).toBe('UPLOAD_EXPIRED');
      expect(row.upload_id).toBeNull();
      await expect(
        storage.listParts(draft.source_key, draft.upload_id!),
      ).rejects.toBeInstanceOf(StorageUploadNotFoundError);
    });

    it('should leave a draft touched 1 h ago alone', async () => {
      const draft = await videoIn(VideoStatus.DRAFT, '1 hour', {
        withUpload: true,
      });

      await expect(service.expireStaleDrafts()).resolves.toBe(0);

      const row = await rowOf(draft);
      expect(row.status).toBe(VideoStatus.DRAFT);
      expect(row.upload_id).toBe(draft.upload_id);
    });

    it('should still expire a draft whose multipart the storage already dropped', async () => {
      const draft = await videoIn(VideoStatus.DRAFT, '25 hours', {
        withUpload: true,
      });
      await storage.abortMultipartUpload(draft.source_key, draft.upload_id!);

      await expect(service.expireStaleDrafts()).resolves.toBe(1);

      expect((await rowOf(draft)).failure_reason).toBe('UPLOAD_EXPIRED');
    });
  });

  describe('reconcileProcessing', () => {
    it('should enqueue a process job for a video stuck 20 min without a job', async () => {
      const video = await videoIn(VideoStatus.PROCESSING, '20 minutes');

      await expect(service.reconcileProcessing()).resolves.toEqual({
        requeued: 1,
        failed: 0,
      });

      const job = await processingQueue.getJob(video.id);
      expect(job?.id).toBe(video.id);
      expect(job?.name).toBe(VIDEO_JOBS.PROCESS);
      expect((await rowOf(video)).status).toBe(VideoStatus.PROCESSING);
    });

    it('should leave a video that entered processing 5 min ago alone', async () => {
      await videoIn(VideoStatus.PROCESSING, '5 minutes');

      await expect(service.reconcileProcessing()).resolves.toEqual({
        requeued: 0,
        failed: 0,
      });
      expect(await totalJobs()).toBe(0);
    });

    it('should leave a video whose job is still waiting alone', async () => {
      const video = await videoIn(VideoStatus.PROCESSING, '20 minutes');
      await producer.enqueue(video.id);

      await expect(service.reconcileProcessing()).resolves.toEqual({
        requeued: 0,
        failed: 0,
      });
      expect((await rowOf(video)).status).toBe(VideoStatus.PROCESSING);
    });

    it('should mark PROCESSING_FAILED a video whose job failed while its failed listener never ran', async () => {
      // Safety net: BullMQ fails the job for stalling, but no VideoProcessor
      // listener is attached here (as if the worker died before handling the
      // event), so the video is still in processing.
      const video = await videoIn(VideoStatus.PROCESSING, '20 minutes');
      await producer.enqueue(video.id);
      await failJobByStalling(processingQueue, video.id, queueSettings);
      expect(await processingQueue.getJobState(video.id)).toBe('failed');
      expect((await rowOf(video)).status).toBe(VideoStatus.PROCESSING);

      await expect(service.reconcileProcessing()).resolves.toEqual({
        requeued: 0,
        failed: 1,
      });

      const row = await rowOf(video);
      expect(row.status).toBe(VideoStatus.FAILED);
      expect(row.failure_reason).toBe('PROCESSING_FAILED');
    });
  });

  it('should have no further effect when the same sweep runs twice', async () => {
    const draft = await videoIn(VideoStatus.DRAFT, '25 hours', {
      withUpload: true,
    });
    const stuck = await videoIn(VideoStatus.PROCESSING, '20 minutes');
    const now = new Date();
    await service.expireStaleDrafts(now);
    await service.reconcileProcessing(now);
    const afterFirst = [await rowOf(draft), await rowOf(stuck)];

    await expect(service.expireStaleDrafts(now)).resolves.toBe(0);
    await expect(service.reconcileProcessing(now)).resolves.toEqual({
      requeued: 0,
      failed: 0,
    });

    expect([await rowOf(draft), await rowOf(stuck)]).toEqual(afterFirst);
    expect(await totalJobs()).toBe(1);
  });

  describe('scheduler', () => {
    it('should keep a single hourly sweep scheduler when the worker boots twice', async () => {
      await scheduler.onApplicationBootstrap();
      await scheduler.onApplicationBootstrap();

      const schedulers = await maintenanceQueue.getJobSchedulers();
      expect(schedulers).toHaveLength(1);
      expect(schedulers[0]).toMatchObject({
        key: 'video-maintenance-sweep',
        name: VIDEO_JOBS.SWEEP,
        every: 3600000,
      });
    });
  });
});
