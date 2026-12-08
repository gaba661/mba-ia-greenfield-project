import type { JobsOptions } from 'bullmq';

export const VIDEO_PROCESSING_QUEUE = 'video-processing' as const;
export const VIDEO_MAINTENANCE_QUEUE = 'video-maintenance' as const;

export const VIDEO_JOBS = {
  PROCESS: 'process',
  SWEEP: 'sweep',
} as const;

/** Payload of a `process` job on the `video-processing` queue. */
export interface ProcessVideoJobData {
  videoId: string;
}

/**
 * Defaults for `process` jobs. The producer adds `jobId: videoId` so a video
 * has at most one live job (deduplication).
 */
export const PROCESS_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 10000 },
  removeOnComplete: true,
  // Failed jobs stay 7 days for diagnosis.
  removeOnFail: { age: 604800 },
} as const satisfies JobsOptions;

/** Id of the job scheduler that adds the hourly `sweep` job. */
export const VIDEO_MAINTENANCE_SCHEDULER_ID =
  'video-maintenance-sweep' as const;

export const VIDEO_MAINTENANCE_SWEEP_EVERY_MS = 3600000;
