import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import uploadConfig from '../config/upload.config';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import { ACCEPTED_UPLOAD_CONTENT_TYPES } from './upload-content-types';
import { sourceKey } from './video-object-keys';
import {
  UnsupportedFormatException,
  UploadTooLargeException,
} from './video.exceptions';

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

export interface InitiatedUpload {
  publicId: string;
  title: string;
  status: VideoStatus;
  sizeBytes: number;
  partSizeBytes: number;
  partCount: number;
}

/** Owns the multipart upload lifecycle of a video draft. */
@Injectable()
export class VideoUploadService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    private readonly channelsService: ChannelsService,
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
      partCount: Math.ceil(input.sizeBytes / this.upload.partSizeBytes),
    };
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
