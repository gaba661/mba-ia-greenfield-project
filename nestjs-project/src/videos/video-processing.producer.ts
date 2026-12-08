import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import {
  PROCESS_JOB_OPTIONS,
  VIDEO_JOBS,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../queue/queue.constants';

@Injectable()
export class VideoProcessingProducer {
  constructor(
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue<ProcessVideoJobData>,
  ) {}

  /**
   * Enqueues processing of a video. Idempotent while the previous job exists:
   * `jobId = videoId` makes BullMQ ignore the duplicate.
   */
  async enqueue(videoId: string): Promise<void> {
    await this.queue.add(
      VIDEO_JOBS.PROCESS,
      { videoId },
      { ...PROCESS_JOB_OPTIONS, jobId: videoId },
    );
  }
}
