import { randomUUID } from 'node:crypto';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { Queue } from 'bullmq';
import queueConfig from '../config/queue.config';
import {
  VIDEO_JOBS,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../queue/queue.constants';
import { QueueModule } from '../queue/queue.module';
import { VideoProcessingProducer } from './video-processing.producer';

describe('VideoProcessingProducer (integration)', () => {
  let module: TestingModule;
  let producer: VideoProcessingProducer;
  let queue: Queue<ProcessVideoJobData>;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [queueConfig] }),
        QueueModule,
        BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
      ],
      providers: [VideoProcessingProducer],
    }).compile();
    producer = module.get(VideoProcessingProducer);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  it('should run against the test prefix', () => {
    expect(process.env.BULLMQ_PREFIX).toBe('test');
    expect(queue.opts.prefix).toBe('test');
  });

  it('should add a process job whose id is the video id and payload carries it', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);

    const job = await queue.getJob(videoId);
    expect(job).toBeDefined();
    expect(job!.id).toBe(videoId);
    expect(job!.name).toBe(VIDEO_JOBS.PROCESS);
    expect(job!.data).toEqual({ videoId });
  });

  it('should keep a single job when the same video is enqueued twice', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);
    await producer.enqueue(videoId);

    const counts = await queue.getJobCounts();
    const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
    expect(total).toBe(1);
  });

  it('should keep one job per video for different videos', async () => {
    await producer.enqueue(randomUUID());
    await producer.enqueue(randomUUID());

    expect(await queue.getWaitingCount()).toBe(2);
  });

  it('should store the retry, backoff and retention options', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);

    const job = await queue.getJob(videoId);
    expect(job!.opts.attempts).toBe(3);
    expect(job!.opts.backoff).toEqual({ type: 'exponential', delay: 10000 });
    expect(job!.opts.removeOnComplete).toBe(true);
    expect(job!.opts.removeOnFail).toEqual({ age: 604800 });
  });

  it('should write the job keys under the test prefix in Redis', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);

    // BullMQ 6 exposes the raw Redis client on the Redis backend.
    const client = await queue.backend.client;
    const jobKeys = (await client.runCommand('keys', [
      `*:${VIDEO_PROCESSING_QUEUE}:${videoId}`,
    ])) as string[];
    expect(jobKeys).toEqual([`test:${VIDEO_PROCESSING_QUEUE}:${videoId}`]);
  });
});
