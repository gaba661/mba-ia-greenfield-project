import { getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import uploadConfig from '../config/upload.config';
import videoConfig from '../config/video.config';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { VideoProcessingProducer } from '../videos/video-processing.producer';
import { VideosService } from '../videos/videos.service';
import { VideoMaintenanceService } from './video-maintenance.service';

const NOW = new Date('2026-12-08T12:00:00.000Z');

type FakeJob = { getState: jest.Mock<Promise<string>, []> };

const jobIn = (state: string): FakeJob => ({
  getState: jest.fn<Promise<string>, []>().mockResolvedValue(state),
});

const videoRow = (id: string, overrides: Partial<Video> = {}): Video =>
  ({
    id,
    source_key: `videos/${id}/source`,
    upload_id: `upload-${id}`,
    ...overrides,
  }) as Video;

describe('VideoMaintenanceService', () => {
  let service: VideoMaintenanceService;
  let logError: jest.SpyInstance;
  const videosService = {
    findStaleDrafts: jest.fn<Promise<Video[]>, [Date]>(),
    findStuckProcessing: jest.fn<Promise<Video[]>, [Date]>(),
    transition: jest.fn<
      Promise<boolean>,
      [string, VideoStatus, VideoStatus, unknown]
    >(),
  };
  const storageService = {
    abortMultipartUpload: jest.fn<Promise<void>, [string, string]>(),
  };
  const producer = { enqueue: jest.fn<Promise<void>, [string]>() };
  const processingQueue = {
    getJob: jest.fn<Promise<FakeJob | undefined>, [string]>(),
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    logError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    videosService.findStaleDrafts.mockResolvedValue([]);
    videosService.findStuckProcessing.mockResolvedValue([]);
    videosService.transition.mockResolvedValue(true);
    storageService.abortMultipartUpload.mockResolvedValue(undefined);
    producer.enqueue.mockResolvedValue(undefined);

    const module = await Test.createTestingModule({
      providers: [
        VideoMaintenanceService,
        { provide: VideosService, useValue: videosService },
        { provide: StorageService, useValue: storageService },
        { provide: VideoProcessingProducer, useValue: producer },
        {
          provide: getQueueToken(VIDEO_PROCESSING_QUEUE),
          useValue: processingQueue,
        },
        { provide: uploadConfig.KEY, useValue: { draftTtlHours: 24 } },
        { provide: videoConfig.KEY, useValue: { reconcileAfterMinutes: 15 } },
      ],
    }).compile();
    service = module.get(VideoMaintenanceService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('expireStaleDrafts', () => {
    it('should look up drafts untouched for UPLOAD_DRAFT_TTL_HOURS', async () => {
      await service.expireStaleDrafts(NOW);

      expect(videosService.findStaleDrafts).toHaveBeenCalledWith(
        new Date('2026-12-07T12:00:00.000Z'),
      );
    });

    it('should abort each multipart, then mark the draft failed as expired', async () => {
      videosService.findStaleDrafts.mockResolvedValue([
        videoRow('a'),
        videoRow('b'),
      ]);

      const expired = await service.expireStaleDrafts(NOW);

      expect(expired).toBe(2);
      expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
        'videos/a/source',
        'upload-a',
      );
      expect(videosService.transition).toHaveBeenCalledWith(
        'a',
        VideoStatus.DRAFT,
        VideoStatus.FAILED,
        { failure_reason: 'UPLOAD_EXPIRED', upload_id: null },
      );
      expect(videosService.transition).toHaveBeenCalledTimes(2);
    });

    it('should still mark the draft failed when the abort is a no-op for an unknown upload', async () => {
      // StorageService.abortMultipartUpload swallows NoSuchUpload and resolves.
      videosService.findStaleDrafts.mockResolvedValue([videoRow('a')]);
      storageService.abortMultipartUpload.mockResolvedValue(undefined);

      await expect(service.expireStaleDrafts(NOW)).resolves.toBe(1);
      expect(videosService.transition).toHaveBeenCalledWith(
        'a',
        VideoStatus.DRAFT,
        VideoStatus.FAILED,
        { failure_reason: 'UPLOAD_EXPIRED', upload_id: null },
      );
    });

    it('should not count a draft another caller moved first', async () => {
      videosService.findStaleDrafts.mockResolvedValue([videoRow('a')]);
      videosService.transition.mockResolvedValue(false);

      await expect(service.expireStaleDrafts(NOW)).resolves.toBe(0);
    });

    it('should log a failing draft and go on with the others', async () => {
      videosService.findStaleDrafts.mockResolvedValue([
        videoRow('a'),
        videoRow('b'),
      ]);
      storageService.abortMultipartUpload.mockImplementation((key) =>
        key === 'videos/a/source'
          ? Promise.reject(new Error('storage down'))
          : Promise.resolve(),
      );

      await expect(service.expireStaleDrafts(NOW)).resolves.toBe(1);
      expect(videosService.transition).toHaveBeenCalledTimes(1);
      expect(videosService.transition.mock.calls[0][0]).toBe('b');
      expect(logError).toHaveBeenCalledTimes(1);
    });
  });

  describe('reconcileProcessing', () => {
    it('should look up videos in processing untouched for VIDEO_RECONCILE_AFTER_MINUTES', async () => {
      await service.reconcileProcessing(NOW);

      expect(videosService.findStuckProcessing).toHaveBeenCalledWith(
        new Date('2026-12-08T11:45:00.000Z'),
      );
    });

    it('should enqueue again a video whose job is gone', async () => {
      videosService.findStuckProcessing.mockResolvedValue([videoRow('a')]);
      processingQueue.getJob.mockResolvedValue(undefined);

      const result = await service.reconcileProcessing(NOW);

      expect(processingQueue.getJob).toHaveBeenCalledWith('a');
      expect(producer.enqueue).toHaveBeenCalledWith('a');
      expect(videosService.transition).not.toHaveBeenCalled();
      expect(result).toEqual({ requeued: 1, failed: 0 });
    });

    it('should mark the video PROCESSING_FAILED when its job is failed', async () => {
      videosService.findStuckProcessing.mockResolvedValue([videoRow('a')]);
      processingQueue.getJob.mockResolvedValue(jobIn('failed'));

      const result = await service.reconcileProcessing(NOW);

      expect(videosService.transition).toHaveBeenCalledWith(
        'a',
        VideoStatus.PROCESSING,
        VideoStatus.FAILED,
        { failure_reason: 'PROCESSING_FAILED' },
      );
      expect(producer.enqueue).not.toHaveBeenCalled();
      expect(result).toEqual({ requeued: 0, failed: 1 });
    });

    it.each(['active', 'waiting', 'delayed', 'prioritized'])(
      'should leave the video alone while its job is %s',
      async (state) => {
        videosService.findStuckProcessing.mockResolvedValue([videoRow('a')]);
        processingQueue.getJob.mockResolvedValue(jobIn(state));

        const result = await service.reconcileProcessing(NOW);

        expect(producer.enqueue).not.toHaveBeenCalled();
        expect(videosService.transition).not.toHaveBeenCalled();
        expect(result).toEqual({ requeued: 0, failed: 0 });
      },
    );

    it('should log a failing video and go on with the others', async () => {
      videosService.findStuckProcessing.mockResolvedValue([
        videoRow('a'),
        videoRow('b'),
      ]);
      processingQueue.getJob.mockResolvedValue(undefined);
      producer.enqueue.mockImplementation((id) =>
        id === 'a'
          ? Promise.reject(new Error('redis down'))
          : Promise.resolve(),
      );

      const result = await service.reconcileProcessing(NOW);

      expect(result).toEqual({ requeued: 1, failed: 0 });
      expect(logError).toHaveBeenCalledTimes(1);
    });
  });
});
