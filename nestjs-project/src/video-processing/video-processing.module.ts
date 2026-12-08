import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { StorageModule } from '../storage/storage.module';
import { VideosModule } from '../videos/videos.module';
import { VideoProcessor } from './video.processor';

/**
 * Consumer side of the `video-processing` queue. Loaded only by the video
 * worker, never by `AppModule`: the API only produces jobs.
 */
@Module({
  imports: [
    VideosModule,
    StorageModule,
    MediaModule,
    BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
  ],
  providers: [VideoProcessor],
})
export class VideoProcessingModule {}
