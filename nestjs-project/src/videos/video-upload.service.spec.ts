import { getRepositoryToken } from '@nestjs/typeorm';
import { Test } from '@nestjs/testing';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import uploadConfig from '../config/upload.config';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from './entities/video.entity';
import { PUBLIC_ID_PATTERN } from './public-id.util';
import { VideoUploadService } from './video-upload.service';
import {
  UnsupportedFormatException,
  UploadTooLargeException,
} from './video.exceptions';

const PART_SIZE = 67108864;
const MAX_SIZE = 10737418240;

const uniqueViolation = (constraint: string): QueryFailedError =>
  new QueryFailedError('INSERT INTO "videos"', [], {
    code: '23505',
    constraint,
  } as unknown as Error);

describe('VideoUploadService', () => {
  let service: VideoUploadService;
  const videoRepository = {
    insert: jest.fn<Promise<unknown>, [Partial<Video>]>(),
  };
  const storageService = {
    createMultipartUpload: jest.fn<Promise<string>, [string]>(),
    abortMultipartUpload: jest.fn<Promise<void>, [string, string]>(),
  };
  const channelsService = {
    findByUserId: jest.fn<Promise<{ id: string } | null>, [string]>(),
  };

  const validInput = {
    title: 'Meu vídeo',
    sizeBytes: 200000000,
    contentType: 'video/mp4',
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    channelsService.findByUserId.mockResolvedValue({ id: 'channel-1' });
    storageService.createMultipartUpload.mockResolvedValue('upload-1');
    storageService.abortMultipartUpload.mockResolvedValue(undefined);
    videoRepository.insert.mockResolvedValue({ identifiers: [] });

    const module = await Test.createTestingModule({
      providers: [
        VideoUploadService,
        { provide: getRepositoryToken(Video), useValue: videoRepository },
        { provide: StorageService, useValue: storageService },
        { provide: ChannelsService, useValue: channelsService },
        {
          provide: uploadConfig.KEY,
          useValue: {
            partSizeBytes: PART_SIZE,
            maxSizeBytes: MAX_SIZE,
            partUrlTtlSeconds: 3600,
            draftTtlHours: 24,
          },
        },
      ],
    }).compile();
    service = module.get(VideoUploadService);
  });

  const expectNoSideEffects = (): void => {
    expect(channelsService.findByUserId).not.toHaveBeenCalled();
    expect(storageService.createMultipartUpload).not.toHaveBeenCalled();
    expect(videoRepository.insert).not.toHaveBeenCalled();
  };

  describe('contentType allowlist', () => {
    it.each(['video/mp4', 'video/quicktime', 'video/webm'])(
      'should accept %s',
      async (contentType) => {
        await expect(
          service.initiate('user-1', { ...validInput, contentType }),
        ).resolves.toBeDefined();
      },
    );

    it.each([
      'video/x-msvideo',
      'video/MP4',
      ' video/mp4',
      'video/mp4; codecs=avc1',
    ])(
      'should reject %p without touching storage or database',
      async (contentType) => {
        await expect(
          service.initiate('user-1', { ...validInput, contentType }),
        ).rejects.toBeInstanceOf(UnsupportedFormatException);
        expectNoSideEffects();
      },
    );
  });

  describe('size limit', () => {
    it('should accept exactly the maximum size', async () => {
      await expect(
        service.initiate('user-1', { ...validInput, sizeBytes: MAX_SIZE }),
      ).resolves.toBeDefined();
    });

    it('should reject one byte above the maximum without side effects', async () => {
      await expect(
        service.initiate('user-1', { ...validInput, sizeBytes: MAX_SIZE + 1 }),
      ).rejects.toBeInstanceOf(UploadTooLargeException);
      expectNoSideEffects();
    });
  });

  describe('draft creation', () => {
    it('should open the multipart at the source key and insert the draft with it', async () => {
      const result = await service.initiate('user-1', validInput);

      const key = storageService.createMultipartUpload.mock.calls[0][0];
      expect(key).toMatch(/^videos\/[0-9a-f-]{36}\/source$/);
      const inserted = videoRepository.insert.mock.calls[0][0];
      expect(inserted).toMatchObject({
        channel_id: 'channel-1',
        title: 'Meu vídeo',
        source_key: key,
        upload_id: 'upload-1',
        declared_size_bytes: 200000000,
      });
      expect(key).toBe(`videos/${inserted.id}/source`);
      expect(inserted).not.toHaveProperty('contentType');
      expect(result).toEqual({
        publicId: inserted.public_id,
        title: 'Meu vídeo',
        status: VideoStatus.DRAFT,
        sizeBytes: 200000000,
        partSizeBytes: PART_SIZE,
        partCount: 3,
      });
      expect(result.publicId).toMatch(PUBLIC_ID_PATTERN);
    });

    it('should count a partial last part', async () => {
      const result = await service.initiate('user-1', {
        ...validInput,
        sizeBytes: PART_SIZE + 1,
      });

      expect(result.partCount).toBe(2);
    });

    it('should count exact multiples without an extra part', async () => {
      const result = await service.initiate('user-1', {
        ...validInput,
        sizeBytes: PART_SIZE * 2,
      });

      expect(result.partCount).toBe(2);
    });
  });

  describe('public id collision', () => {
    it('should retry with a new public id when the unique index collides', async () => {
      videoRepository.insert
        .mockRejectedValueOnce(uniqueViolation('IDX_videos_public_id'))
        .mockResolvedValueOnce({ identifiers: [] });

      const result = await service.initiate('user-1', validInput);

      expect(videoRepository.insert).toHaveBeenCalledTimes(2);
      const [first, second] = videoRepository.insert.mock.calls.map(
        ([draft]) => draft.public_id,
      );
      expect(first).not.toBe(second);
      expect(result.publicId).toBe(second);
      expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
    });

    it('should give up after 3 collisions and abort the multipart', async () => {
      videoRepository.insert.mockRejectedValue(
        uniqueViolation('IDX_videos_public_id'),
      );

      await expect(
        service.initiate('user-1', validInput),
      ).rejects.toBeInstanceOf(QueryFailedError);

      expect(videoRepository.insert).toHaveBeenCalledTimes(3);
      const key = storageService.createMultipartUpload.mock.calls[0][0];
      expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
        key,
        'upload-1',
      );
    });

    it('should not retry other insert errors and abort the multipart', async () => {
      const otherError = uniqueViolation('PK_videos');
      videoRepository.insert.mockRejectedValue(otherError);

      await expect(service.initiate('user-1', validInput)).rejects.toBe(
        otherError,
      );

      expect(videoRepository.insert).toHaveBeenCalledTimes(1);
      expect(storageService.abortMultipartUpload).toHaveBeenCalledTimes(1);
    });
  });

  it('should fail without opening a multipart when the user has no channel', async () => {
    channelsService.findByUserId.mockResolvedValue(null);

    await expect(service.initiate('user-1', validInput)).rejects.toThrow(
      'has no channel',
    );
    expect(storageService.createMultipartUpload).not.toHaveBeenCalled();
  });
});
