import { Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import queueConfig from './config/queue.config';
import videoConfig from './config/video.config';
import {
  VIDEO_MAINTENANCE_QUEUE,
  VIDEO_PROCESSING_QUEUE,
} from './queue/queue.constants';
import { VideoMaintenanceProcessor } from './video-processing/video-maintenance.processor';
import { VideoProcessor } from './video-processing/video.processor';
import { WorkerModule } from './worker.module';

/** Video worker: Nest application context without an HTTP server. */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  // Closes the BullMQ workers (and the DB connection) on SIGTERM/SIGINT.
  app.enableShutdownHooks();

  await Promise.all([
    app.get(VideoProcessor).worker.waitUntilReady(),
    app.get(VideoMaintenanceProcessor).worker.waitUntilReady(),
  ]);

  const queue = app.get<ConfigType<typeof queueConfig>>(queueConfig.KEY);
  const video = app.get<ConfigType<typeof videoConfig>>(videoConfig.KEY);
  new Logger('VideoWorker').log(
    `Connected to Redis ${queue.redisHost}:${queue.redisPort} (prefix "${queue.prefix}"); ` +
      `consuming "${VIDEO_PROCESSING_QUEUE}" (concurrency ${video.workerConcurrency}) and "${VIDEO_MAINTENANCE_QUEUE}"`,
  );
}
void bootstrap();
