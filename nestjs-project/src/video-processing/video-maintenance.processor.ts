import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { VIDEO_MAINTENANCE_QUEUE } from '../queue/queue.constants';
import { VideoMaintenanceService } from './video-maintenance.service';

/** Runs the hourly `sweep` job added by `VideoMaintenanceScheduler`. */
@Processor(VIDEO_MAINTENANCE_QUEUE)
export class VideoMaintenanceProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoMaintenanceProcessor.name);

  constructor(private readonly maintenance: VideoMaintenanceService) {
    super();
  }

  async process(job: Job): Promise<void> {
    const now = new Date();
    const expired = await this.maintenance.expireStaleDrafts(now);
    const { requeued, failed } =
      await this.maintenance.reconcileProcessing(now);
    this.logger.log(
      `Sweep ${job.id}: ${expired} drafts expired, ${requeued} videos re-enqueued, ${failed} marked failed`,
    );
  }
}
