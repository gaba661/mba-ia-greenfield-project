import { Module } from '@nestjs/common';
import { rootConfigModule, rootTypeOrmModule } from './config/root-modules';
import { QueueModule } from './queue/queue.module';
import { UsersModule } from './users/users.module';
import { VideoProcessingModule } from './video-processing/video-processing.module';

/**
 * Root module of the video worker process: the queue consumers and the hourly
 * sweep, with the API's configuration and database but no HTTP layer.
 */
@Module({
  imports: [
    rootConfigModule(),
    rootTypeOrmModule(),
    QueueModule,
    // Video → Channel ↔ User: with autoLoadEntities, User's metadata comes from
    // the module that owns it (the API gets it through AuthModule).
    UsersModule,
    VideoProcessingModule,
  ],
})
export class WorkerModule {}
