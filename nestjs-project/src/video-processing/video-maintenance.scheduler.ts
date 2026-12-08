import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import type { Queue } from 'bullmq';
import {
  VIDEO_JOBS,
  VIDEO_MAINTENANCE_QUEUE,
  VIDEO_MAINTENANCE_SCHEDULER_ID,
  VIDEO_MAINTENANCE_SWEEP_EVERY_MS,
} from '../queue/queue.constants';

/** Registers the hourly sweep when the worker boots. */
@Injectable()
export class VideoMaintenanceScheduler implements OnApplicationBootstrap {
  constructor(
    @InjectQueue(VIDEO_MAINTENANCE_QUEUE)
    private readonly maintenanceQueue: Queue,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.schedule();
  }

  /** Idempotent: upserting keeps a single scheduler however often it runs. */
  async schedule(): Promise<void> {
    await this.maintenanceQueue.upsertJobScheduler(
      VIDEO_MAINTENANCE_SCHEDULER_ID,
      { every: VIDEO_MAINTENANCE_SWEEP_EVERY_MS },
      { name: VIDEO_JOBS.SWEEP },
    );
  }
}
