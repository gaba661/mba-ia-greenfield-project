import { Logger } from '@nestjs/common';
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
  InvalidUploadPartsException,
  UnsupportedFormatException,
  UploadExpiredException,
  UploadSizeMismatchException,
  UploadTooLargeException,
  VideoNotFoundException,
  VideoNotInDraftException,
} from './video.exceptions';
import { VideosService } from './videos.service';
import type { CompletedPart, StoredPart } from '../storage/storage.types';
import {
  StorageInvalidPartsError,
  StorageUploadNotFoundError,
} from '../storage/storage.errors';
import { VideoProcessingProducer } from './video-processing.producer';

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
    presignUploadPart: jest.fn<
      Promise<string>,
      [string, string, number, number]
    >(),
    listParts: jest.fn<Promise<StoredPart[]>, [string, string]>(),
    completeMultipartUpload: jest.fn<
      Promise<void>,
      [string, string, CompletedPart[]]
    >(),
    headObject: jest.fn<Promise<number>, [string]>(),
    deleteObject: jest.fn<Promise<void>, [string]>(),
  };
  const videoProcessingProducer = {
    enqueue: jest.fn<Promise<void>, [string]>(),
  };
  const videosService = {
    findByPublicId: jest.fn<Promise<Video | null>, [string, unknown]>(),
    transition: jest.fn<
      Promise<boolean>,
      [string, VideoStatus, VideoStatus, unknown]
    >(),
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
        { provide: VideosService, useValue: videosService },
        {
          provide: VideoProcessingProducer,
          useValue: videoProcessingProducer,
        },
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

  describe('owned draft access (part URLs, parts, complete and abort)', () => {
    const OWNER = 'owner-1';
    const DECLARED_SIZE = PART_SIZE * 2 + 10;
    // DECLARED_SIZE needs 3 parts of PART_SIZE.
    const allParts = (): CompletedPart[] => [
      { partNumber: 1, etag: '"a"' },
      { partNumber: 2, etag: '"b"' },
      { partNumber: 3, etag: '"c"' },
    ];
    const draft = (overrides: Partial<Video> = {}): Video =>
      ({
        id: 'video-1',
        public_id: 'AbCdEfGhIjK',
        status: VideoStatus.DRAFT,
        source_key: 'videos/video-1/source',
        upload_id: 'upload-1',
        declared_size_bytes: DECLARED_SIZE,
        channel: { user_id: OWNER },
        ...overrides,
      }) as Video;

    beforeEach(() => {
      videosService.findByPublicId.mockResolvedValue(draft());
      storageService.presignUploadPart.mockImplementation(
        (_key, _uploadId, partNumber) =>
          Promise.resolve(`http://storage/part-${partNumber}`),
      );
      videosService.transition.mockResolvedValue(true);
      storageService.completeMultipartUpload.mockResolvedValue(undefined);
      storageService.headObject.mockResolvedValue(DECLARED_SIZE);
      storageService.deleteObject.mockResolvedValue(undefined);
      videoProcessingProducer.enqueue.mockResolvedValue(undefined);
    });

    describe.each([
      [
        'issuePartUrls',
        (svc: VideoUploadService, user: string) =>
          svc.issuePartUrls(user, 'AbCdEfGhIjK', [1]),
      ],
      [
        'listUploadedParts',
        (svc: VideoUploadService, user: string) =>
          svc.listUploadedParts(user, 'AbCdEfGhIjK'),
      ],
      [
        'complete',
        (svc: VideoUploadService, user: string) =>
          svc.complete(user, 'AbCdEfGhIjK', allParts()),
      ],
      [
        'abort',
        (svc: VideoUploadService, user: string) =>
          svc.abort(user, 'AbCdEfGhIjK'),
      ],
    ])('%s', (_name, call) => {
      it('should load the video by public id with its channel', async () => {
        storageService.listParts.mockResolvedValue([]);

        await call(service, OWNER);

        expect(videosService.findByPublicId).toHaveBeenCalledWith(
          'AbCdEfGhIjK',
          { withChannel: true },
        );
      });

      it('should answer not found for an unknown video', async () => {
        videosService.findByPublicId.mockResolvedValue(null);

        await expect(call(service, OWNER)).rejects.toBeInstanceOf(
          VideoNotFoundException,
        );
      });

      it("should answer not found for another user's video", async () => {
        await expect(call(service, 'someone-else')).rejects.toBeInstanceOf(
          VideoNotFoundException,
        );
        expect(storageService.presignUploadPart).not.toHaveBeenCalled();
        expect(storageService.listParts).not.toHaveBeenCalled();
        expect(storageService.completeMultipartUpload).not.toHaveBeenCalled();
        expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
        expect(videosService.transition).not.toHaveBeenCalled();
      });

      it('should reject a video that is no longer a draft', async () => {
        videosService.findByPublicId.mockResolvedValue(
          draft({ status: VideoStatus.PROCESSING }),
        );

        await expect(call(service, OWNER)).rejects.toBeInstanceOf(
          VideoNotInDraftException,
        );
        expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
        expect(videosService.transition).not.toHaveBeenCalled();
      });
    });

    describe('issuePartUrls', () => {
      it('should sign each part of the row key and upload id with the part TTL', async () => {
        const before = Date.now();

        const batch = await service.issuePartUrls(OWNER, 'AbCdEfGhIjK', [1, 3]);

        expect(batch.parts).toEqual([
          { partNumber: 1, url: 'http://storage/part-1' },
          { partNumber: 3, url: 'http://storage/part-3' },
        ]);
        expect(storageService.presignUploadPart).toHaveBeenCalledWith(
          'videos/video-1/source',
          'upload-1',
          1,
          3600,
        );
        const expiresIn = Date.parse(batch.expiresAt) - before;
        expect(expiresIn).toBeGreaterThanOrEqual(3600 * 1000 - 1000);
        expect(expiresIn).toBeLessThanOrEqual(3600 * 1000 + 1000);
      });

      it.each([[[0]], [[4]], [[1, 4]]])(
        'should reject part numbers %p outside 1..partCount (3)',
        async (partNumbers) => {
          await expect(
            service.issuePartUrls(OWNER, 'AbCdEfGhIjK', partNumbers),
          ).rejects.toBeInstanceOf(InvalidUploadPartsException);
          expect(storageService.presignUploadPart).not.toHaveBeenCalled();
        },
      );
    });

    describe('listUploadedParts', () => {
      it('should return the stored parts ascending with the part contract', async () => {
        storageService.listParts.mockResolvedValue([
          { partNumber: 2, etag: '"b"', size: PART_SIZE },
          { partNumber: 1, etag: '"a"', size: PART_SIZE },
        ]);

        const result = await service.listUploadedParts(OWNER, 'AbCdEfGhIjK');

        expect(storageService.listParts).toHaveBeenCalledWith(
          'videos/video-1/source',
          'upload-1',
        );
        expect(result).toEqual({
          publicId: 'AbCdEfGhIjK',
          partSizeBytes: PART_SIZE,
          partCount: 3,
          uploadedParts: [
            { partNumber: 1, etag: '"a"', sizeBytes: PART_SIZE },
            { partNumber: 2, etag: '"b"', sizeBytes: PART_SIZE },
          ],
        });
      });

      it('should mark the draft failed and report expiry when the storage lost the upload', async () => {
        storageService.listParts.mockRejectedValue(
          new StorageUploadNotFoundError('videos/video-1/source', 'upload-1'),
        );

        await expect(
          service.listUploadedParts(OWNER, 'AbCdEfGhIjK'),
        ).rejects.toBeInstanceOf(UploadExpiredException);
        expect(videosService.transition).toHaveBeenCalledWith(
          'video-1',
          VideoStatus.DRAFT,
          VideoStatus.FAILED,
          { failure_reason: 'UPLOAD_EXPIRED', upload_id: null },
        );
      });

      it('should propagate other storage errors without changing the video', async () => {
        const failure = new Error('storage down');
        storageService.listParts.mockRejectedValue(failure);

        await expect(
          service.listUploadedParts(OWNER, 'AbCdEfGhIjK'),
        ).rejects.toBe(failure);
        expect(videosService.transition).not.toHaveBeenCalled();
      });
    });

    describe('complete', () => {
      it('should complete the row upload, confirm the size, move to processing and enqueue', async () => {
        const result = await service.complete(OWNER, 'AbCdEfGhIjK', allParts());

        expect(storageService.completeMultipartUpload).toHaveBeenCalledWith(
          'videos/video-1/source',
          'upload-1',
          allParts(),
        );
        expect(storageService.headObject).toHaveBeenCalledWith(
          'videos/video-1/source',
        );
        expect(videosService.transition).toHaveBeenCalledWith(
          'video-1',
          VideoStatus.DRAFT,
          VideoStatus.PROCESSING,
          { size_bytes: DECLARED_SIZE, upload_id: null },
        );
        expect(videoProcessingProducer.enqueue).toHaveBeenCalledWith('video-1');
        expect(result).toEqual({
          publicId: 'AbCdEfGhIjK',
          status: VideoStatus.PROCESSING,
        });
      });

      it('should enqueue only after the transition committed', async () => {
        const order: string[] = [];
        videosService.transition.mockImplementation(() => {
          order.push('transition');
          return Promise.resolve(true);
        });
        videoProcessingProducer.enqueue.mockImplementation(() => {
          order.push('enqueue');
          return Promise.resolve();
        });

        await service.complete(OWNER, 'AbCdEfGhIjK', allParts());

        expect(order).toEqual(['transition', 'enqueue']);
      });

      it.each([
        ['a missing part', [1, 2]],
        ['a repeated part', [1, 1, 2]],
        ['a part above partCount', [1, 2, 4]],
        ['an extra part', [1, 2, 3, 4]],
      ])(
        'should reject a list with %s before touching the storage',
        async (_label, numbers) => {
          const parts = numbers.map((partNumber) => ({
            partNumber,
            etag: `"${partNumber}"`,
          }));

          await expect(
            service.complete(OWNER, 'AbCdEfGhIjK', parts),
          ).rejects.toBeInstanceOf(InvalidUploadPartsException);
          expect(storageService.completeMultipartUpload).not.toHaveBeenCalled();
          expect(videosService.transition).not.toHaveBeenCalled();
        },
      );

      it('should keep the draft when the storage rejects the parts', async () => {
        storageService.completeMultipartUpload.mockRejectedValue(
          new StorageInvalidPartsError(
            'videos/video-1/source',
            'upload-1',
            'InvalidPart',
          ),
        );

        await expect(
          service.complete(OWNER, 'AbCdEfGhIjK', allParts()),
        ).rejects.toBeInstanceOf(InvalidUploadPartsException);
        expect(storageService.headObject).not.toHaveBeenCalled();
        expect(videosService.transition).not.toHaveBeenCalled();
      });

      it('should mark the draft failed and report expiry when the storage lost the upload', async () => {
        storageService.completeMultipartUpload.mockRejectedValue(
          new StorageUploadNotFoundError('videos/video-1/source', 'upload-1'),
        );

        await expect(
          service.complete(OWNER, 'AbCdEfGhIjK', allParts()),
        ).rejects.toBeInstanceOf(UploadExpiredException);
        expect(videosService.transition).toHaveBeenCalledWith(
          'video-1',
          VideoStatus.DRAFT,
          VideoStatus.FAILED,
          { failure_reason: 'UPLOAD_EXPIRED', upload_id: null },
        );
        expect(videoProcessingProducer.enqueue).not.toHaveBeenCalled();
      });

      it('should propagate other storage errors without changing the video', async () => {
        const failure = new Error('storage down');
        storageService.completeMultipartUpload.mockRejectedValue(failure);

        await expect(
          service.complete(OWNER, 'AbCdEfGhIjK', allParts()),
        ).rejects.toBe(failure);
        expect(videosService.transition).not.toHaveBeenCalled();
      });

      it('should delete the object and mark the draft failed when the size differs', async () => {
        storageService.headObject.mockResolvedValue(DECLARED_SIZE - 1);

        await expect(
          service.complete(OWNER, 'AbCdEfGhIjK', allParts()),
        ).rejects.toBeInstanceOf(UploadSizeMismatchException);
        expect(storageService.deleteObject).toHaveBeenCalledWith(
          'videos/video-1/source',
        );
        expect(videosService.transition).toHaveBeenCalledTimes(1);
        expect(videosService.transition).toHaveBeenCalledWith(
          'video-1',
          VideoStatus.DRAFT,
          VideoStatus.FAILED,
          { failure_reason: 'UPLOAD_SIZE_MISMATCH', upload_id: null },
        );
        expect(videoProcessingProducer.enqueue).not.toHaveBeenCalled();
      });

      it('should answer not in draft when another call already moved the video', async () => {
        videosService.transition.mockResolvedValue(false);

        await expect(
          service.complete(OWNER, 'AbCdEfGhIjK', allParts()),
        ).rejects.toBeInstanceOf(VideoNotInDraftException);
        expect(videoProcessingProducer.enqueue).not.toHaveBeenCalled();
      });

      it('should still answer processing when the enqueue fails', async () => {
        videoProcessingProducer.enqueue.mockRejectedValue(
          new Error('redis down'),
        );
        const logError = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);

        await expect(
          service.complete(OWNER, 'AbCdEfGhIjK', allParts()),
        ).resolves.toEqual({
          publicId: 'AbCdEfGhIjK',
          status: VideoStatus.PROCESSING,
        });
        expect(logError).toHaveBeenCalledTimes(1);
        logError.mockRestore();
      });
    });

    describe('abort', () => {
      it('should abort the row upload, then mark the draft failed as aborted', async () => {
        const order: string[] = [];
        storageService.abortMultipartUpload.mockImplementation(() => {
          order.push('abort');
          return Promise.resolve();
        });
        videosService.transition.mockImplementation(() => {
          order.push('transition');
          return Promise.resolve(true);
        });

        await expect(
          service.abort(OWNER, 'AbCdEfGhIjK'),
        ).resolves.toBeUndefined();

        expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
          'videos/video-1/source',
          'upload-1',
        );
        expect(videosService.transition).toHaveBeenCalledWith(
          'video-1',
          VideoStatus.DRAFT,
          VideoStatus.FAILED,
          { failure_reason: 'UPLOAD_ABORTED', upload_id: null },
        );
        expect(order).toEqual(['abort', 'transition']);
      });

      it('should answer not in draft when another call already moved the video', async () => {
        videosService.transition.mockResolvedValue(false);

        await expect(
          service.abort(OWNER, 'AbCdEfGhIjK'),
        ).rejects.toBeInstanceOf(VideoNotInDraftException);
      });

      it('should propagate a storage failure without changing the video', async () => {
        const failure = new Error('storage down');
        storageService.abortMultipartUpload.mockRejectedValue(failure);

        await expect(service.abort(OWNER, 'AbCdEfGhIjK')).rejects.toBe(failure);
        expect(videosService.transition).not.toHaveBeenCalled();
      });
    });
  });
});
