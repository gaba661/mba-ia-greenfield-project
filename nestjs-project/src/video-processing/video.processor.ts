import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { type Job, UnrecoverableError } from 'bullmq';
import videoConfig from '../config/video.config';
import { MediaNoVideoStreamError } from '../media/media.errors';
import type { MediaMetadata } from '../media/media.types';
import { MediaProbe } from '../media/media-probe';
import { isPlayable } from '../media/playback-allowlist';
import { ThumbnailRenderer } from '../media/thumbnail-renderer';
import {
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../queue/queue.constants';
import { STORAGE_SIGNERS } from '../storage/storage.constants';
import { StorageService } from '../storage/storage.service';
import { VideoStatus } from '../videos/entities/video.entity';
import { thumbnailKey } from '../videos/video-object-keys';
import {
  VIDEO_FAILURE_REASONS,
  type VideoFailureReason,
} from '../videos/videos.constants';
import { VideosService } from '../videos/videos.service';

const THUMBNAIL_CONTENT_TYPE = 'image/jpeg';

/**
 * BullMQ does not retry these: thrown by the processor, or raised by BullMQ
 * itself (e.g. "job stalled more than allowable limit").
 */
const isUnrecoverable = (error: Error): boolean =>
  error instanceof UnrecoverableError || error.name === UnrecoverableError.name;

const isUnsupportedFormat = (error: Error): boolean =>
  isUnrecoverable(error) &&
  error.message === VIDEO_FAILURE_REASONS.UNSUPPORTED_FORMAT;

/**
 * Consumes `process` jobs: extracts the metadata, renders the thumbnail and
 * moves the video `processing → ready`. Singleton on purpose: worker event
 * listeners are skipped on request-scoped processors.
 */
@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(
    private readonly videosService: VideosService,
    private readonly storageService: StorageService,
    private readonly mediaProbe: MediaProbe,
    private readonly thumbnailRenderer: ThumbnailRenderer,
    @Inject(videoConfig.KEY)
    private readonly video: ConfigType<typeof videoConfig>,
  ) {
    super();
  }

  onApplicationBootstrap(): void {
    this.worker.concurrency = this.video.workerConcurrency;
  }

  /**
   * Idempotent: a video that is no longer `processing` (repeated job) is left
   * alone, the thumbnail key is deterministic and the final update is
   * conditional.
   */
  async process(job: Job<ProcessVideoJobData>): Promise<void> {
    const { videoId } = job.data;
    const video = await this.videosService.findById(videoId);
    if (!video || video.status !== VideoStatus.PROCESSING) {
      return;
    }

    // Signed on every attempt, so a retry never reuses an expired URL.
    const sourceUrl = await this.storageService.presignGetObject(
      video.source_key,
      {
        signer: STORAGE_SIGNERS.INTERNAL,
        expiresIn: this.video.workerSourceUrlTtlSeconds,
      },
    );
    const metadata = await this.probePlayable(sourceUrl);

    const jpeg = await this.thumbnailRenderer.render(
      sourceUrl,
      metadata.durationSeconds,
    );
    const key = thumbnailKey(video.id);
    await this.storageService.putObject(key, jpeg, THUMBNAIL_CONTENT_TYPE);

    await this.videosService.transition(
      video.id,
      VideoStatus.PROCESSING,
      VideoStatus.READY,
      {
        duration_seconds: metadata.durationSeconds,
        width: metadata.width,
        height: metadata.height,
        video_codec: metadata.videoCodec,
        audio_codec: metadata.audioCodec,
        container_format: metadata.containerFormat,
        thumbnail_key: key,
      },
    );
  }

  /**
   * Marks the video failed when the job will not run again: any unrecoverable
   * error (a refused format, or a job BullMQ failed for stalling) or the last
   * attempt. The reason is UNSUPPORTED_FORMAT for a refused format and
   * PROCESSING_FAILED otherwise. Intermediate failures are only logged;
   * BullMQ retries them with backoff.
   */
  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<ProcessVideoJobData> | undefined,
    error: Error,
  ): Promise<void> {
    if (!job) return;
    const { videoId } = job.data;

    let reason: VideoFailureReason;
    if (isUnsupportedFormat(error)) {
      reason = VIDEO_FAILURE_REASONS.UNSUPPORTED_FORMAT;
    } else if (
      isUnrecoverable(error) ||
      job.attemptsMade >= (job.opts.attempts ?? 1)
    ) {
      reason = VIDEO_FAILURE_REASONS.PROCESSING_FAILED;
    } else {
      this.logger.warn(
        `Processing of video ${videoId} failed (attempt ${job.attemptsMade}), will retry: ${error.message}`,
      );
      return;
    }

    try {
      await this.videosService.transition(
        videoId,
        VideoStatus.PROCESSING,
        VideoStatus.FAILED,
        { failure_reason: reason },
      );
      this.logger.error(
        `Processing of video ${videoId} failed (${reason}): ${error.message}`,
      );
    } catch (transitionError) {
      this.logger.error(
        `Could not mark video ${videoId} as failed (${reason})`,
        transitionError instanceof Error
          ? transitionError.stack
          : String(transitionError),
      );
    }
  }

  /** Probes the source; a file with no video stream or not playable is final. */
  private async probePlayable(sourceUrl: string): Promise<MediaMetadata> {
    let metadata: MediaMetadata;
    try {
      metadata = await this.mediaProbe.probe(sourceUrl);
    } catch (error) {
      if (error instanceof MediaNoVideoStreamError) {
        throw new UnrecoverableError(VIDEO_FAILURE_REASONS.UNSUPPORTED_FORMAT);
      }
      throw error;
    }
    if (!isPlayable(metadata)) {
      throw new UnrecoverableError(VIDEO_FAILURE_REASONS.UNSUPPORTED_FORMAT);
    }
    return metadata;
  }
}
