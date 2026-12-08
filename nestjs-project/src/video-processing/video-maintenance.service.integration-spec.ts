import { randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { type Job, type Queue, Worker } from 'bullmq';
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
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { generatePublicId } from '../videos/public-id.util';
import { sourceKey } from '../videos/video-object-keys';
import { VideoProcessingProducer } from '../videos/video-processing.producer';
import { VideoMaintenanceScheduler } from './video-maintenance.scheduler';
import { VideoMaintenanceService } from './video-maintenance.service';
import { VideoProcessingModule } from './video-processing.module';
import { VideoProcessor } from './video.processor';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

jest.setTimeout(30000);

/** Polls `check` until it returns true or the timeout passes. */
const waitFor = async (
  check: () => Promise<boolean>,
  timeoutMs = 10000,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

describe('VideoMaintenanceService (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let service: VideoMaintenanceService;
  let scheduler: VideoMaintenanceScheduler;
  let videoProcessor: VideoProcessor;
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
    videoProcessor = module.get(VideoProcessor);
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

    it('should mark PROCESSING_FAILED a video whose job BullMQ failed for stalling', async () => {
      const video = await videoIn(VideoStatus.PROCESSING, '20 minutes');
      await producer.enqueue(video.id);
      const connection = {
        host: queueSettings.redisHost,
        port: queueSettings.redisPort,
      };

      // 1. A worker takes the job and never renews its lock, like a process
      // that died mid-job. With maxStalledCount 0 the stalled checker puts the
      // job back in `wait` with a deferred failure (BullMQ 6.7).
      const deadWorker = new Worker(VIDEO_PROCESSING_QUEUE, null, {
        connection,
        prefix: queueSettings.prefix,
        autorun: false,
        lockDuration: 1000,
        stalledInterval: 300,
        maxStalledCount: 0,
      });
      try {
        const taken = await deadWorker.getNextJob(randomUUID());
        expect(taken?.id).toBe(video.id);
        await deadWorker.startStalledCheckTimer();
        await waitFor(
          async () =>
            !!(await processingQueue.getJob(video.id))?.deferredFailure,
        );
      } finally {
        await deadWorker.close(true);
      }

      // 2. The next worker fails it without running the processor: an
      // unrecoverable error on the first attempt.
      let processorRan = false;
      const nextWorker = new Worker(
        VIDEO_PROCESSING_QUEUE,
        () => {
          processorRan = true;
          return Promise.resolve();
        },
        { connection, prefix: queueSettings.prefix },
      );
      let failedJob: Job<ProcessVideoJobData> | undefined;
      let failure: Error | undefined;
      try {
        const failed = new Promise<void>((resolve) =>
          nextWorker.on('failed', (job, error) => {
            failedJob = job as Job<ProcessVideoJobData>;
            failure = error;
            resolve();
          }),
        );
        await failed;
      } finally {
        await nextWorker.close();
      }
      expect(processorRan).toBe(false);
      expect(await processingQueue.getJobState(video.id)).toBe('failed');
      expect(failure?.name).toBe('UnrecoverableError');
      expect(failure?.message).toMatch(/stalled/);
      expect(failedJob!.attemptsMade).toBeLessThan(3);

      // 3. The processor's listener does not cover it: no attempts left to
      // run, but attemptsMade is below attempts and the error is not
      // UNSUPPORTED_FORMAT, so the video stays in processing.
      await videoProcessor.onFailed(failedJob, failure!);
      expect((await rowOf(video)).status).toBe(VideoStatus.PROCESSING);

      // 4. The sweep does.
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
