import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { type Job, UnrecoverableError } from 'bullmq';
import videoConfig from '../config/video.config';
import {
  MediaNoVideoStreamError,
  MediaProcessError,
} from '../media/media.errors';
import type { MediaMetadata } from '../media/media.types';
import { MediaProbe } from '../media/media-probe';
import { ThumbnailRenderer } from '../media/thumbnail-renderer';
import type { ProcessVideoJobData } from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import type { PresignGetObjectOptions } from '../storage/storage.types';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { VideosService } from '../videos/videos.service';
import { VideoProcessor } from './video.processor';

const VIDEO_ID = '6f1c2a54-7a5e-4f43-9f3e-2b8d1b0c9a11';
const SOURCE_URL = 'http://storage:9000/bucket/videos/source?signed';
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

const playableMetadata = (
  overrides: Partial<MediaMetadata> = {},
): MediaMetadata => ({
  durationSeconds: 2.04,
  width: 640,
  height: 360,
  videoCodec: 'h264',
  audioCodec: 'aac',
  containerFormat: 'mov,mp4,m4a,3gp,3g2,mj2',
  ...overrides,
});

const jobFor = (
  overrides: { attemptsMade?: number; attempts?: number } = {},
): Job<ProcessVideoJobData> =>
  ({
    data: { videoId: VIDEO_ID },
    attemptsMade: overrides.attemptsMade ?? 1,
    opts: { attempts: overrides.attempts ?? 3 },
  }) as unknown as Job<ProcessVideoJobData>;

describe('VideoProcessor', () => {
  let processor: VideoProcessor;
  let logError: jest.SpyInstance;
  const videosService = {
    findById: jest.fn<Promise<Video | null>, [string]>(),
    transition: jest.fn<
      Promise<boolean>,
      [string, VideoStatus, VideoStatus, unknown]
    >(),
  };
  const storageService = {
    presignGetObject: jest.fn<
      Promise<string>,
      [string, PresignGetObjectOptions]
    >(),
    putObject: jest.fn<Promise<void>, [string, Buffer, string]>(),
  };
  const mediaProbe = { probe: jest.fn<Promise<MediaMetadata>, [string]>() };
  const thumbnailRenderer = {
    render: jest.fn<Promise<Buffer>, [string, number]>(),
  };

  const video = (status: VideoStatus): Video =>
    ({
      id: VIDEO_ID,
      status,
      source_key: `videos/${VIDEO_ID}/source`,
    }) as Video;

  beforeEach(async () => {
    jest.resetAllMocks();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    logError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    videosService.findById.mockResolvedValue(video(VideoStatus.PROCESSING));
    videosService.transition.mockResolvedValue(true);
    storageService.presignGetObject.mockResolvedValue(SOURCE_URL);
    storageService.putObject.mockResolvedValue(undefined);
    mediaProbe.probe.mockResolvedValue(playableMetadata());
    thumbnailRenderer.render.mockResolvedValue(JPEG);

    const module = await Test.createTestingModule({
      providers: [
        VideoProcessor,
        { provide: VideosService, useValue: videosService },
        { provide: StorageService, useValue: storageService },
        { provide: MediaProbe, useValue: mediaProbe },
        { provide: ThumbnailRenderer, useValue: thumbnailRenderer },
        {
          provide: videoConfig.KEY,
          useValue: { workerSourceUrlTtlSeconds: 900, workerConcurrency: 4 },
        },
      ],
    }).compile();
    processor = module.get(VideoProcessor);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should apply the configured concurrency to its worker at bootstrap', () => {
    const worker = { concurrency: 1 };
    Object.defineProperty(processor, 'worker', { get: () => worker });

    processor.onApplicationBootstrap();

    expect(worker.concurrency).toBe(4);
  });

  describe('process', () => {
    it.each([VideoStatus.DRAFT, VideoStatus.READY, VideoStatus.FAILED])(
      'should do nothing for a video in %s',
      async (status) => {
        videosService.findById.mockResolvedValue(video(status));

        await expect(processor.process(jobFor())).resolves.toBeUndefined();

        expect(storageService.presignGetObject).not.toHaveBeenCalled();
        expect(videosService.transition).not.toHaveBeenCalled();
      },
    );

    it('should do nothing for a video that no longer exists', async () => {
      videosService.findById.mockResolvedValue(null);

      await expect(processor.process(jobFor())).resolves.toBeUndefined();

      expect(storageService.presignGetObject).not.toHaveBeenCalled();
    });

    it('should probe a source URL signed by the internal client with the worker TTL', async () => {
      await processor.process(jobFor());

      expect(videosService.findById).toHaveBeenCalledWith(VIDEO_ID);
      expect(storageService.presignGetObject).toHaveBeenCalledWith(
        `videos/${VIDEO_ID}/source`,
        { signer: 'internal', expiresIn: 900 },
      );
      expect(mediaProbe.probe).toHaveBeenCalledWith(SOURCE_URL);
    });

    it('should store the thumbnail, then move the video to ready with its metadata', async () => {
      const order: string[] = [];
      storageService.putObject.mockImplementation(() => {
        order.push('put');
        return Promise.resolve();
      });
      videosService.transition.mockImplementation(() => {
        order.push('transition');
        return Promise.resolve(true);
      });

      await processor.process(jobFor());

      expect(thumbnailRenderer.render).toHaveBeenCalledWith(SOURCE_URL, 2.04);
      expect(storageService.putObject).toHaveBeenCalledWith(
        `videos/${VIDEO_ID}/thumbnail.jpg`,
        JPEG,
        'image/jpeg',
      );
      expect(videosService.transition).toHaveBeenCalledWith(
        VIDEO_ID,
        VideoStatus.PROCESSING,
        VideoStatus.READY,
        {
          duration_seconds: 2.04,
          width: 640,
          height: 360,
          video_codec: 'h264',
          audio_codec: 'aac',
          container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
          thumbnail_key: `videos/${VIDEO_ID}/thumbnail.jpg`,
        },
      );
      expect(order).toEqual(['put', 'transition']);
    });

    it.each([
      ['a container outside the allowlist', { containerFormat: 'avi' }],
      ['a video codec outside the allowlist', { videoCodec: 'hevc' }],
    ])(
      'should fail without retry for %s',
      async (_label, overrides: Partial<MediaMetadata>) => {
        mediaProbe.probe.mockResolvedValue(playableMetadata(overrides));

        const error = await processor
          .process(jobFor())
          .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(UnrecoverableError);
        expect((error as Error).message).toBe('UNSUPPORTED_FORMAT');
        expect(thumbnailRenderer.render).not.toHaveBeenCalled();
        expect(storageService.putObject).not.toHaveBeenCalled();
        expect(videosService.transition).not.toHaveBeenCalled();
      },
    );

    it('should fail without retry when the file has no video stream', async () => {
      mediaProbe.probe.mockRejectedValue(new MediaNoVideoStreamError());

      const error = await processor.process(jobFor()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(UnrecoverableError);
      expect((error as Error).message).toBe('UNSUPPORTED_FORMAT');
    });

    it('should let other probe errors through so the job is retried', async () => {
      const failure = new MediaProcessError('ffprobe', 1, 'Connection refused');
      mediaProbe.probe.mockRejectedValue(failure);

      await expect(processor.process(jobFor())).rejects.toBe(failure);
      expect(videosService.transition).not.toHaveBeenCalled();
    });
  });

  describe('onFailed', () => {
    it('should mark a refused format failed even with attempts left', async () => {
      await processor.onFailed(
        jobFor({ attemptsMade: 1, attempts: 3 }),
        new UnrecoverableError('UNSUPPORTED_FORMAT'),
      );

      expect(videosService.transition).toHaveBeenCalledWith(
        VIDEO_ID,
        VideoStatus.PROCESSING,
        VideoStatus.FAILED,
        { failure_reason: 'UNSUPPORTED_FORMAT' },
      );
    });

    it('should mark the video failed as PROCESSING_FAILED once the attempts are used up', async () => {
      await processor.onFailed(
        jobFor({ attemptsMade: 3, attempts: 3 }),
        new Error('ffmpeg exited with code 1'),
      );

      expect(videosService.transition).toHaveBeenCalledWith(
        VIDEO_ID,
        VideoStatus.PROCESSING,
        VideoStatus.FAILED,
        { failure_reason: 'PROCESSING_FAILED' },
      );
    });

    it('should leave the video alone while attempts remain', async () => {
      await processor.onFailed(
        jobFor({ attemptsMade: 1, attempts: 3 }),
        new Error('ffmpeg exited with code 1'),
      );

      expect(videosService.transition).not.toHaveBeenCalled();
    });

    it.each([
      ['a stalled job BullMQ failed', 'job stalled more than allowable limit'],
      ['another unrecoverable error', 'something else'],
    ])(
      'should mark %s as PROCESSING_FAILED even with attempts left',
      async (_label, message) => {
        await processor.onFailed(
          jobFor({ attemptsMade: 1, attempts: 3 }),
          new UnrecoverableError(message),
        );

        expect(videosService.transition).toHaveBeenCalledWith(
          VIDEO_ID,
          VideoStatus.PROCESSING,
          VideoStatus.FAILED,
          { failure_reason: 'PROCESSING_FAILED' },
        );
      },
    );

    it('should recognize an unrecoverable error by name, as BullMQ rebuilds it', async () => {
      const rebuilt = new Error('job stalled more than allowable limit');
      rebuilt.name = 'UnrecoverableError';

      await processor.onFailed(
        jobFor({ attemptsMade: 0, attempts: 3 }),
        rebuilt,
      );

      expect(videosService.transition).toHaveBeenCalledWith(
        VIDEO_ID,
        VideoStatus.PROCESSING,
        VideoStatus.FAILED,
        { failure_reason: 'PROCESSING_FAILED' },
      );
    });

    it('should ignore an event without a job', async () => {
      await processor.onFailed(undefined, new Error('worker error'));

      expect(videosService.transition).not.toHaveBeenCalled();
    });

    it('should log instead of throwing when the failed transition errors', async () => {
      videosService.transition.mockRejectedValue(new Error('db down'));

      await expect(
        processor.onFailed(
          jobFor({ attemptsMade: 3, attempts: 3 }),
          new Error('boom'),
        ),
      ).resolves.toBeUndefined();
      expect(logError).toHaveBeenCalled();
    });
  });
});
