import { Test } from '@nestjs/testing';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import type { PresignGetObjectOptions } from '../storage/storage.types';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoDeliveryService } from './video-delivery.service';
import { VideoNotFoundException } from './video.exceptions';
import { VideosService } from './videos.service';

const STREAM_TTL = 21600;
const NOW = new Date('2026-12-08T12:00:00.000Z');

const readyVideo = (overrides: Partial<Video> = {}): Video =>
  ({
    id: 'video-1',
    public_id: 'AbCdEfGhIjK',
    channel_id: 'channel-1',
    title: 'Trip to the coast',
    status: VideoStatus.READY,
    source_key: 'videos/video-1/source',
    thumbnail_key: 'videos/video-1/thumbnail.jpg',
    upload_id: null,
    declared_size_bytes: 99535,
    size_bytes: 99535,
    duration_seconds: 3.02,
    width: 640,
    height: 360,
    video_codec: 'h264',
    audio_codec: 'aac',
    container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
    failure_reason: null,
    ...overrides,
  }) as Video;

describe('VideoDeliveryService', () => {
  let service: VideoDeliveryService;
  const videosService = {
    findByPublicId: jest.fn<Promise<Video | null>, [string]>(),
  };
  const storageService = {
    presignGetObject: jest.fn<
      Promise<string>,
      [string, PresignGetObjectOptions]
    >(),
  };

  /** The presign options passed for each key, in call order. */
  const presignCalls = (): [string, PresignGetObjectOptions][] =>
    storageService.presignGetObject.mock.calls;

  beforeEach(async () => {
    jest.resetAllMocks();
    jest.useFakeTimers({ now: NOW });
    storageService.presignGetObject.mockImplementation((key, options) =>
      Promise.resolve(
        `http://public.example/${key}?disposition=${options.responseContentDisposition ?? ''}`,
      ),
    );

    const module = await Test.createTestingModule({
      providers: [
        VideoDeliveryService,
        { provide: VideosService, useValue: videosService },
        { provide: StorageService, useValue: storageService },
        {
          provide: videoConfig.KEY,
          useValue: { streamUrlTtlSeconds: STREAM_TTL },
        },
      ],
    }).compile();
    service = module.get(VideoDeliveryService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.FAILED])(
    'should throw VideoNotFoundException for a %s video without signing URLs',
    async (status) => {
      videosService.findByPublicId.mockResolvedValue(readyVideo({ status }));

      await expect(service.getPlayable('AbCdEfGhIjK')).rejects.toBeInstanceOf(
        VideoNotFoundException,
      );
      expect(storageService.presignGetObject).not.toHaveBeenCalled();
    },
  );

  it('should throw VideoNotFoundException for an unknown public id', async () => {
    videosService.findByPublicId.mockResolvedValue(null);

    await expect(service.getPlayable('AbCdEfGhIjK')).rejects.toBeInstanceOf(
      VideoNotFoundException,
    );
  });

  it('should sign every URL with the public client and the stream TTL', async () => {
    videosService.findByPublicId.mockResolvedValue(readyVideo());

    await service.getPlayable('AbCdEfGhIjK');

    expect(presignCalls()).toHaveLength(3);
    for (const [, options] of presignCalls()) {
      expect(options).toMatchObject({
        signer: 'public',
        expiresIn: STREAM_TTL,
      });
    }
  });

  it('should sign the stream URL of the source with the mapped Content-Type and no disposition', async () => {
    videosService.findByPublicId.mockResolvedValue(readyVideo());

    await service.getPlayable('AbCdEfGhIjK');

    expect(storageService.presignGetObject).toHaveBeenCalledWith(
      'videos/video-1/source',
      {
        signer: 'public',
        expiresIn: STREAM_TTL,
        responseContentType: 'video/mp4',
        responseContentDisposition: undefined,
      },
    );
  });

  it.each([
    ['mov,mp4,m4a,3gp,3g2,mj2', 'video/mp4', 'mp4'],
    ['matroska,webm', 'video/webm', 'webm'],
  ])(
    'should sign the download URL of a %s source as an attachment named {publicId}.%s',
    async (containerFormat, contentType, extension) => {
      videosService.findByPublicId.mockResolvedValue(
        readyVideo({ container_format: containerFormat }),
      );

      const result = await service.getPlayable('AbCdEfGhIjK');

      expect(storageService.presignGetObject).toHaveBeenCalledWith(
        'videos/video-1/source',
        {
          signer: 'public',
          expiresIn: STREAM_TTL,
          responseContentType: contentType,
          responseContentDisposition: `attachment; filename="AbCdEfGhIjK.${extension}"`,
        },
      );
      expect(result.downloadUrl).toContain(
        `filename="AbCdEfGhIjK.${extension}"`,
      );
    },
  );

  it('should sign the thumbnail URL of thumbnail_key without overriding its headers', async () => {
    videosService.findByPublicId.mockResolvedValue(readyVideo());

    const result = await service.getPlayable('AbCdEfGhIjK');

    expect(storageService.presignGetObject).toHaveBeenCalledWith(
      'videos/video-1/thumbnail.jpg',
      {
        signer: 'public',
        expiresIn: STREAM_TTL,
        responseContentType: undefined,
        responseContentDisposition: undefined,
      },
    );
    expect(result.thumbnailUrl).toContain('videos/video-1/thumbnail.jpg');
  });

  it('should set urlsExpireAt to now plus the stream TTL', async () => {
    videosService.findByPublicId.mockResolvedValue(readyVideo());

    const result = await service.getPlayable('AbCdEfGhIjK');

    expect(result.urlsExpireAt).toBe(
      new Date(NOW.getTime() + STREAM_TTL * 1000).toISOString(),
    );
  });

  it('should map the row to the playback response', async () => {
    videosService.findByPublicId.mockResolvedValue(
      readyVideo({ audio_codec: null }),
    );

    const result = await service.getPlayable('AbCdEfGhIjK');

    expect(result).toMatchObject({
      publicId: 'AbCdEfGhIjK',
      title: 'Trip to the coast',
      status: VideoStatus.READY,
      durationSeconds: 3.02,
      width: 640,
      height: 360,
      videoCodec: 'h264',
      audioCodec: null,
      containerFormat: 'mov,mp4,m4a,3gp,3g2,mj2',
      sizeBytes: 99535,
    });
  });

  it('should fail loudly for a ready video with an unmapped container format', async () => {
    videosService.findByPublicId.mockResolvedValue(
      readyVideo({ container_format: 'avi' }),
    );

    await expect(service.getPlayable('AbCdEfGhIjK')).rejects.toThrow(
      /No playback Content-Type/,
    );
    expect(storageService.presignGetObject).not.toHaveBeenCalled();
  });

  it('should fail loudly for a ready video without a thumbnail_key', async () => {
    videosService.findByPublicId.mockResolvedValue(
      readyVideo({ thumbnail_key: null }),
    );

    await expect(service.getPlayable('AbCdEfGhIjK')).rejects.toThrow(
      /has no thumbnail_key/,
    );
    expect(storageService.presignGetObject).not.toHaveBeenCalled();
  });
});
