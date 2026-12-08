import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import uploadConfig from '../config/upload.config';
import {
  StorageInvalidPartsError,
  StorageUploadNotFoundError,
} from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import type { CompletedPart } from '../storage/storage.types';
import { Video, VideoStatus } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import { ACCEPTED_UPLOAD_CONTENT_TYPES } from './upload-content-types';
import { sourceKey } from './video-object-keys';
import { VideoProcessingProducer } from './video-processing.producer';
import {
  InvalidUploadPartsException,
  UnsupportedFormatException,
  UploadExpiredException,
  UploadSizeMismatchException,
  UploadTooLargeException,
  VideoNotFoundException,
  VideoNotInDraftException,
} from './video.exceptions';
import {
  VIDEO_FAILURE_REASONS,
  type VideoFailureReason,
} from './videos.constants';
import { VideosService } from './videos.service';

const PG_UNIQUE_VIOLATION = '23505';
const PUBLIC_ID_UNIQUE_INDEX = 'IDX_videos_public_id';
const MAX_PUBLIC_ID_ATTEMPTS = 3;

const isPublicIdCollision = (error: unknown): boolean => {
  if (!(error instanceof QueryFailedError)) return false;
  const driverError = error as { code?: unknown; constraint?: unknown };
  return (
    driverError.code === PG_UNIQUE_VIOLATION &&
    driverError.constraint === PUBLIC_ID_UNIQUE_INDEX
  );
};

export interface InitiateUploadInput {
  title: string;
  sizeBytes: number;
  contentType: string;
}

export interface PartUrlsBatch {
  parts: { partNumber: number; url: string }[];
  expiresAt: string;
}

export interface UploadedParts {
  publicId: string;
  partSizeBytes: number;
  partCount: number;
  uploadedParts: { partNumber: number; etag: string; sizeBytes: number }[];
}

export interface CompletedUpload {
  publicId: string;
  status: VideoStatus;
}

export interface InitiatedUpload {
  publicId: string;
  title: string;
  status: VideoStatus;
  sizeBytes: number;
  partSizeBytes: number;
  partCount: number;
}

/** True when the list holds each part number of `1..partCount` exactly once. */
const coversEveryPart = (
  parts: CompletedPart[],
  partCount: number,
): boolean => {
  const numbers = new Set(parts.map((part) => part.partNumber));
  return (
    parts.length === partCount &&
    numbers.size === partCount &&
    [...numbers].every((n) => n >= 1 && n <= partCount)
  );
};

/** Owns the multipart upload lifecycle of a video draft. */
@Injectable()
export class VideoUploadService {
  private readonly logger = new Logger(VideoUploadService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    private readonly channelsService: ChannelsService,
    private readonly videosService: VideosService,
    private readonly videoProcessingProducer: VideoProcessingProducer,
    @Inject(uploadConfig.KEY)
    private readonly upload: ConfigType<typeof uploadConfig>,
  ) {}

  /**
   * Creates the draft and opens the storage multipart upload. Format and size
   * are checked before any storage or database call.
   */
  async initiate(
    userId: string,
    input: InitiateUploadInput,
  ): Promise<InitiatedUpload> {
    if (!ACCEPTED_UPLOAD_CONTENT_TYPES.has(input.contentType)) {
      throw new UnsupportedFormatException();
    }
    if (input.sizeBytes > this.upload.maxSizeBytes) {
      throw new UploadTooLargeException();
    }

    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      // Every user gets a channel at registration; a missing one is a bug.
      throw new Error(`User ${userId} has no channel`);
    }

    const id = randomUUID();
    const key = sourceKey(id);
    const uploadId = await this.storageService.createMultipartUpload(key);

    let publicId: string;
    try {
      publicId = await this.insertDraft({
        id,
        channel_id: channel.id,
        title: input.title,
        source_key: key,
        upload_id: uploadId,
        declared_size_bytes: input.sizeBytes,
      });
    } catch (error) {
      await this.storageService.abortMultipartUpload(key, uploadId);
      throw error;
    }

    return {
      publicId,
      title: input.title,
      status: VideoStatus.DRAFT,
      sizeBytes: input.sizeBytes,
      partSizeBytes: this.upload.partSizeBytes,
      partCount: this.partCount(input.sizeBytes),
    };
  }

  /**
   * Signs one batch of part URLs for the owner's draft. The upload id and the
   * object key come from the row, never from the client.
   */
  async issuePartUrls(
    userId: string,
    publicId: string,
    partNumbers: number[],
  ): Promise<PartUrlsBatch> {
    const video = await this.findOwnedDraft(userId, publicId);
    const partCount = this.partCount(video.declared_size_bytes);
    if (partNumbers.some((n) => n < 1 || n > partCount)) {
      throw new InvalidUploadPartsException();
    }

    const ttl = this.upload.partUrlTtlSeconds;
    const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
    const parts = await Promise.all(
      partNumbers.map(async (partNumber) => ({
        partNumber,
        url: await this.storageService.presignUploadPart(
          video.source_key,
          video.upload_id!,
          partNumber,
          ttl,
        ),
      })),
    );
    return { parts, expiresAt };
  }

  /**
   * Lists the parts the storage already holds, to resume an upload. When the
   * storage no longer knows the upload, the draft is marked failed.
   */
  async listUploadedParts(
    userId: string,
    publicId: string,
  ): Promise<UploadedParts> {
    const video = await this.findOwnedDraft(userId, publicId);
    let stored: Awaited<ReturnType<StorageService['listParts']>>;
    try {
      stored = await this.storageService.listParts(
        video.source_key,
        video.upload_id!,
      );
    } catch (error) {
      if (error instanceof StorageUploadNotFoundError) {
        await this.failDraft(video, VIDEO_FAILURE_REASONS.UPLOAD_EXPIRED);
        throw new UploadExpiredException();
      }
      throw error;
    }

    return {
      publicId: video.public_id,
      partSizeBytes: this.upload.partSizeBytes,
      partCount: this.partCount(video.declared_size_bytes),
      uploadedParts: stored
        .map((part) => ({
          partNumber: part.partNumber,
          etag: part.etag,
          sizeBytes: part.size,
        }))
        .sort((a, b) => a.partNumber - b.partNumber),
    };
  }

  /**
   * Finishes the upload: completes the multipart, checks the real size against
   * the declared one and hands the video to processing. An enqueue failure
   * after the commit is only logged; the reconciliation sweep re-enqueues.
   */
  async complete(
    userId: string,
    publicId: string,
    parts: CompletedPart[],
  ): Promise<CompletedUpload> {
    const video = await this.findOwnedDraft(userId, publicId);
    if (!coversEveryPart(parts, this.partCount(video.declared_size_bytes))) {
      throw new InvalidUploadPartsException();
    }

    try {
      await this.storageService.completeMultipartUpload(
        video.source_key,
        video.upload_id!,
        parts,
      );
    } catch (error) {
      if (error instanceof StorageInvalidPartsError) {
        throw new InvalidUploadPartsException();
      }
      if (error instanceof StorageUploadNotFoundError) {
        await this.failDraft(video, VIDEO_FAILURE_REASONS.UPLOAD_EXPIRED);
        throw new UploadExpiredException();
      }
      throw error;
    }

    const sizeBytes = await this.storageService.headObject(video.source_key);
    if (sizeBytes !== video.declared_size_bytes) {
      await this.storageService.deleteObject(video.source_key);
      await this.failDraft(video, VIDEO_FAILURE_REASONS.UPLOAD_SIZE_MISMATCH);
      throw new UploadSizeMismatchException();
    }

    const moved = await this.videosService.transition(
      video.id,
      VideoStatus.DRAFT,
      VideoStatus.PROCESSING,
      { size_bytes: sizeBytes, upload_id: null },
    );
    if (!moved) {
      throw new VideoNotInDraftException();
    }

    try {
      await this.videoProcessingProducer.enqueue(video.id);
    } catch (error) {
      this.logger.error(
        `Could not enqueue processing of video ${video.id}; the reconciliation sweep will retry`,
        error instanceof Error ? error.stack : String(error),
      );
    }

    return { publicId: video.public_id, status: VideoStatus.PROCESSING };
  }

  /**
   * Aborts the owner's in-progress upload: the storage multipart is discarded
   * and the draft becomes `failed`. The row is kept as an audit trail.
   */
  async abort(userId: string, publicId: string): Promise<void> {
    const video = await this.findOwnedDraft(userId, publicId);
    // Idempotent toward the storage: an upload it no longer knows is a no-op.
    await this.storageService.abortMultipartUpload(
      video.source_key,
      video.upload_id!,
    );
    const moved = await this.failDraft(
      video,
      VIDEO_FAILURE_REASONS.UPLOAD_ABORTED,
    );
    if (!moved) {
      throw new VideoNotInDraftException();
    }
  }

  /**
   * Moves a draft to `failed` with the reason, releasing its upload id.
   * Returns `false` when the video had already left `draft`.
   */
  private async failDraft(
    video: Video,
    reason: VideoFailureReason,
  ): Promise<boolean> {
    return this.videosService.transition(
      video.id,
      VideoStatus.DRAFT,
      VideoStatus.FAILED,
      { failure_reason: reason, upload_id: null },
    );
  }

  /**
   * Loads a draft owned by the user. Someone else's video is reported as not
   * found, so its existence is not revealed.
   */
  private async findOwnedDraft(
    userId: string,
    publicId: string,
  ): Promise<Video> {
    const video = await this.videosService.findByPublicId(publicId, {
      withChannel: true,
    });
    if (!video || video.channel.user_id !== userId) {
      throw new VideoNotFoundException();
    }
    if (video.status !== VideoStatus.DRAFT) {
      throw new VideoNotInDraftException();
    }
    return video;
  }

  private partCount(sizeBytes: number): number {
    return Math.ceil(sizeBytes / this.upload.partSizeBytes);
  }

  /** Inserts the draft, retrying with a new public id on a collision. */
  private async insertDraft(
    draft: Omit<Partial<Video>, 'public_id'>,
  ): Promise<string> {
    for (let attempt = 1; ; attempt++) {
      const publicId = generatePublicId();
      try {
        await this.videoRepository.insert({ ...draft, public_id: publicId });
        return publicId;
      } catch (error) {
        if (!isPublicIdCollision(error) || attempt >= MAX_PUBLIC_ID_ATTEMPTS) {
          throw error;
        }
      }
    }
  }
}
