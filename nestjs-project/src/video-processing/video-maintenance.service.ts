import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { Queue } from 'bullmq';
import uploadConfig from '../config/upload.config';
import videoConfig from '../config/video.config';
import {
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { VideoStatus, type Video } from '../videos/entities/video.entity';
import { VideoProcessingProducer } from '../videos/video-processing.producer';
import { VIDEO_FAILURE_REASONS } from '../videos/videos.constants';
import { VideosService } from '../videos/videos.service';

const HOUR_MS = 3600000;
const MINUTE_MS = 60000;

export interface ReconcileResult {
  requeued: number;
  failed: number;
}

/**
 * The hourly sweep: expires abandoned drafts and reconciles videos stuck in
 * `processing` with their queue job. Every step is a conditional update or an
 * idempotent call, so a repeated sweep has no extra effect.
 */
@Injectable()
export class VideoMaintenanceService {
  private readonly logger = new Logger(VideoMaintenanceService.name);

  constructor(
    private readonly videosService: VideosService,
    private readonly storageService: StorageService,
    private readonly videoProcessingProducer: VideoProcessingProducer,
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly processingQueue: Queue<ProcessVideoJobData>,
    @Inject(uploadConfig.KEY)
    private readonly upload: ConfigType<typeof uploadConfig>,
    @Inject(videoConfig.KEY)
    private readonly video: ConfigType<typeof videoConfig>,
  ) {}

  /**
   * Drafts older than `UPLOAD_DRAFT_TTL_HOURS`: aborts the multipart (an
   * upload the storage no longer knows is a no-op) and marks the draft failed.
   * Returns how many drafts this call expired.
   */
  async expireStaleDrafts(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(
      now.getTime() - this.upload.draftTtlHours * HOUR_MS,
    );
    const drafts = await this.videosService.findStaleDrafts(cutoff);

    let expired = 0;
    for (const draft of drafts) {
      try {
        if (await this.expireDraft(draft)) expired++;
      } catch (error) {
        this.logFailure(`expire draft ${draft.id}`, error);
      }
    }
    return expired;
  }

  /**
   * Videos in `processing` older than `VIDEO_RECONCILE_AFTER_MINUTES`: no job
   * in the queue → enqueue again (closes the commit → enqueue gap); job in
   * `failed` → mark the video failed. The processor's `failed` listener
   * normally does that already; this is the safety net for an event that was
   * never handled (e.g. the worker died before the listener ran).
   */
  async reconcileProcessing(now: Date = new Date()): Promise<ReconcileResult> {
    const cutoff = new Date(
      now.getTime() - this.video.reconcileAfterMinutes * MINUTE_MS,
    );
    const stuck = await this.videosService.findStuckProcessing(cutoff);

    const result: ReconcileResult = { requeued: 0, failed: 0 };
    for (const video of stuck) {
      try {
        const outcome = await this.reconcile(video);
        if (outcome) result[outcome]++;
      } catch (error) {
        this.logFailure(`reconcile video ${video.id}`, error);
      }
    }
    return result;
  }

  private async expireDraft(draft: Video): Promise<boolean> {
    if (draft.upload_id) {
      await this.storageService.abortMultipartUpload(
        draft.source_key,
        draft.upload_id,
      );
    }
    return this.videosService.transition(
      draft.id,
      VideoStatus.DRAFT,
      VideoStatus.FAILED,
      { failure_reason: VIDEO_FAILURE_REASONS.UPLOAD_EXPIRED, upload_id: null },
    );
  }

  private async reconcile(
    video: Video,
  ): Promise<keyof ReconcileResult | undefined> {
    const job = await this.processingQueue.getJob(video.id);
    if (!job) {
      await this.videoProcessingProducer.enqueue(video.id);
      return 'requeued';
    }
    if ((await job.getState()) === 'failed') {
      const moved = await this.videosService.transition(
        video.id,
        VideoStatus.PROCESSING,
        VideoStatus.FAILED,
        { failure_reason: VIDEO_FAILURE_REASONS.PROCESSING_FAILED },
      );
      return moved ? 'failed' : undefined;
    }
    return undefined;
  }

  private logFailure(action: string, error: unknown): void {
    this.logger.error(
      `Sweep could not ${action}`,
      error instanceof Error ? error.stack : String(error),
    );
  }
}
