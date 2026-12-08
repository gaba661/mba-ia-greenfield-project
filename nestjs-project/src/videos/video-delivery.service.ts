import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import videoConfig from '../config/video.config';
import { STORAGE_SIGNERS } from '../storage/storage.constants';
import { StorageService } from '../storage/storage.service';
import type { VideoPlaybackResponseDto } from './dto/video-playback-response.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { contentTypeFor, extensionFor } from './video-content-type';
import { VideoNotFoundException } from './video.exceptions';
import { VideosService } from './videos.service';

/**
 * Public read side of a video: its metadata and presigned URLs to stream,
 * download and show its thumbnail. Only `ready` videos are exposed
 * (phase-03-videos/TD-17).
 */
@Injectable()
export class VideoDeliveryService {
  constructor(
    private readonly videosService: VideosService,
    private readonly storageService: StorageService,
    @Inject(videoConfig.KEY)
    private readonly video: ConfigType<typeof videoConfig>,
  ) {}

  async getPlayable(publicId: string): Promise<VideoPlaybackResponseDto> {
    const video = await this.videosService.findByPublicId(publicId);
    if (!video || video.status !== VideoStatus.READY) {
      throw new VideoNotFoundException();
    }

    const expiresIn = this.video.streamUrlTtlSeconds;
    const urlsExpireAt = new Date(Date.now() + expiresIn * 1000);
    const contentType = contentTypeFor(video.container_format);
    const fileName = `${video.public_id}.${extensionFor(contentType)}`;
    const thumbnailKey = this.requireThumbnailKey(video);
    const presign = (
      key: string,
      response: { contentType?: string; contentDisposition?: string } = {},
    ): Promise<string> =>
      this.storageService.presignGetObject(key, {
        signer: STORAGE_SIGNERS.PUBLIC,
        expiresIn,
        responseContentType: response.contentType,
        responseContentDisposition: response.contentDisposition,
      });

    const [streamUrl, downloadUrl, thumbnailUrl] = await Promise.all([
      presign(video.source_key, { contentType }),
      presign(video.source_key, {
        contentType,
        contentDisposition: `attachment; filename="${fileName}"`,
      }),
      presign(thumbnailKey),
    ]);

    return {
      publicId: video.public_id,
      title: video.title,
      status: video.status,
      durationSeconds: video.duration_seconds!,
      width: video.width!,
      height: video.height!,
      videoCodec: video.video_codec!,
      audioCodec: video.audio_codec,
      containerFormat: video.container_format!,
      sizeBytes: video.size_bytes!,
      streamUrl,
      downloadUrl,
      thumbnailUrl,
      urlsExpireAt: urlsExpireAt.toISOString(),
    };
  }

  /** A `ready` video always has a thumbnail; a missing key is a bug. */
  private requireThumbnailKey(video: Video): string {
    if (!video.thumbnail_key) {
      throw new Error(`Ready video ${video.id} has no thumbnail_key`);
    }
    return video.thumbnail_key;
  }
}
