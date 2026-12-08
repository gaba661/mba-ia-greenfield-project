import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import {
  VIDEO_MAINTENANCE_QUEUE,
  VIDEO_PROCESSING_QUEUE,
} from '../queue/queue.constants';
import { StorageModule } from '../storage/storage.module';
import { VideosModule } from '../videos/videos.module';
import { VideoMaintenanceProcessor } from './video-maintenance.processor';
import { VideoMaintenanceScheduler } from './video-maintenance.scheduler';
import { VideoMaintenanceService } from './video-maintenance.service';
import { VideoProcessor } from './video.processor';

/**
 * Consumers of the `video-processing` and `video-maintenance` queues, plus the
 * hourly sweep scheduler. Loaded only by the video worker, never by
 * `AppModule`: the API only produces jobs.
 */
@Module({
  imports: [
    VideosModule,
    StorageModule,
    MediaModule,
    BullModule.registerQueue(
      { name: VIDEO_PROCESSING_QUEUE },
      { name: VIDEO_MAINTENANCE_QUEUE },
    ),
  ],
  providers: [
    VideoProcessor,
    VideoMaintenanceService,
    VideoMaintenanceProcessor,
    VideoMaintenanceScheduler,
  ],
})
export class VideoProcessingModule {}
