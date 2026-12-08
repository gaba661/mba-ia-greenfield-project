import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { type Job, type Queue, UnrecoverableError } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import uploadConfig from '../config/upload.config';
import videoConfig from '../config/video.config';
import {
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../queue/queue.constants';
import { QueueModule } from '../queue/queue.module';
import { INTERNAL_S3_CLIENT } from '../storage/storage.constants';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import {
  createMediaFixtures,
  FIXTURE_HEIGHT,
  FIXTURE_WIDTH,
  removeMediaFixtures,
  type MediaFixtures,
} from '../test/media-fixtures';
import { failJobByStalling } from '../test/stalled-job';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { generatePublicId } from '../videos/public-id.util';
import { sourceKey } from '../videos/video-object-keys';
import { VideoProcessingProducer } from '../videos/video-processing.producer';
import { VideoProcessingModule } from './video-processing.module';
import { VideoProcessor } from './video.processor';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

jest.setTimeout(60000);

describe('VideoProcessor (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let s3: S3Client;
  let processor: VideoProcessor;
  let fixtures: MediaFixtures;
  let channel: Channel;
  let processingQueue: Queue<ProcessVideoJobData>;
  let queueSettings: ConfigType<typeof queueConfig>;
  let producer: VideoProcessingProducer;

  const jobFor = (
    videoId: string,
    attemptsMade = 1,
  ): Job<ProcessVideoJobData> =>
    ({
      data: { videoId },
      attemptsMade,
      opts: { attempts: 3 },
    }) as unknown as Job<ProcessVideoJobData>;

  /** A video already in `processing`; uploads `file` as its source when given. */
  const processingVideo = async (file?: string): Promise<Video> => {
    const id = randomUUID();
    const body = file ? await readFile(file) : undefined;
    if (body) {
      await storage.putObject(sourceKey(id), body, 'video/mp4');
    }
    return videoRepository.save({
      id,
      public_id: generatePublicId(),
      channel_id: channel.id,
      title: 'Processing test',
      status: VideoStatus.PROCESSING,
      source_key: sourceKey(id),
      declared_size_bytes: body?.length ?? 1000,
      size_bytes: body?.length ?? 1000,
    });
  };

  beforeAll(async () => {
    fixtures = await createMediaFixtures();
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
    processor = module.get(VideoProcessor);
    storage = module.get(StorageService);
    s3 = module.get(INTERNAL_S3_CLIENT);
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    processingQueue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    queueSettings = module.get(queueConfig.KEY);
    producer = module.get(VideoProcessingProducer);
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await processingQueue.obliterate({ force: true });
    const suffix = randomUUID().slice(0, 8);
    const user = await dataSource.getRepository(User).save({
      email: `processor-${suffix}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'Processor',
      nickname: `processor-${suffix}`,
      user_id: user.id,
    });
  });

  afterEach(async () => {
    for (const video of await videoRepository.find()) {
      await storage.deleteObject(video.source_key);
      if (video.thumbnail_key) {
        await storage.deleteObject(video.thumbnail_key);
      }
    }
  });

  afterAll(async () => {
    await processingQueue.obliterate({ force: true });
    await cleanAllTables(dataSource);
    await removeMediaFixtures(fixtures);
    await module?.close();
  });

  it('should move an MP4 to ready with its metadata and a stored JPEG thumbnail', async () => {
    const video = await processingVideo(fixtures.mp4);

    await processor.process(jobFor(video.id));

    const row = await videoRepository.findOneByOrFail({ id: video.id });
    expect(row).toMatchObject({
      status: VideoStatus.READY,
      width: FIXTURE_WIDTH,
      height: FIXTURE_HEIGHT,
      video_codec: 'h264',
      audio_codec: 'aac',
      container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
      thumbnail_key: `videos/${video.id}/thumbnail.jpg`,
    });
    expect(row.duration_seconds).toBeCloseTo(2, 0);
    const head = await s3.send(
      new HeadObjectCommand({
        Bucket: process.env.S3_BUCKET,
        Key: row.thumbnail_key!,
      }),
    );
    expect(head.ContentType).toBe('image/jpeg');
    expect(head.ContentLength).toBeGreaterThan(0);
  });

  it('should leave a ready video untouched when the job runs again', async () => {
    const video = await processingVideo(fixtures.mp4);
    await processor.process(jobFor(video.id));
    const ready = await videoRepository.findOneByOrFail({ id: video.id });

    await expect(processor.process(jobFor(video.id))).resolves.toBeUndefined();

    expect(await videoRepository.findOneByOrFail({ id: video.id })).toEqual(
      ready,
    );
  });

  it('should refuse a file outside the allowlist and mark it failed without a thumbnail', async () => {
    const video = await processingVideo(fixtures.unsupported);

    const error = await processor
      .process(jobFor(video.id))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnrecoverableError);
    await processor.onFailed(jobFor(video.id), error as Error);

    const row = await videoRepository.findOneByOrFail({ id: video.id });
    expect(row.status).toBe(VideoStatus.FAILED);
    expect(row.failure_reason).toBe('UNSUPPORTED_FORMAT');
    expect(row.thumbnail_key).toBeNull();
  });

  it('should retry a missing source and mark it PROCESSING_FAILED after the last attempt', async () => {
    const video = await processingVideo();

    const error = await processor
      .process(jobFor(video.id))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(UnrecoverableError);

    await processor.onFailed(jobFor(video.id, 1), error as Error);
    expect(
      (await videoRepository.findOneByOrFail({ id: video.id })).status,
    ).toBe(VideoStatus.PROCESSING);

    await processor.onFailed(jobFor(video.id, 3), error as Error);
    const row = await videoRepository.findOneByOrFail({ id: video.id });
    expect(row.status).toBe(VideoStatus.FAILED);
    expect(row.failure_reason).toBe('PROCESSING_FAILED');
  });

  it('should mark PROCESSING_FAILED as soon as BullMQ fails the job for stalling', async () => {
    const video = await processingVideo(fixtures.mp4);
    await producer.enqueue(video.id);

    const { job, error, processorRan } = await failJobByStalling(
      processingQueue,
      video.id,
      queueSettings,
    );
    expect(processorRan).toBe(false);
    expect(error.name).toBe('UnrecoverableError');
    expect(error.message).toBe('job stalled more than allowable limit');
    expect(job.attemptsMade).toBeLessThan(job.opts.attempts!);

    await processor.onFailed(job, error);

    const row = await videoRepository.findOneByOrFail({ id: video.id });
    expect(row.status).toBe(VideoStatus.FAILED);
    expect(row.failure_reason).toBe('PROCESSING_FAILED');
    expect(row.thumbnail_key).toBeNull();
  });
});
