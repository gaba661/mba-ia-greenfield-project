import { registerAs } from '@nestjs/config';

export default registerAs('video', () => ({
  streamUrlTtlSeconds: parseInt(
    process.env.STREAM_URL_TTL_SECONDS || '21600',
    10,
  ),
  workerSourceUrlTtlSeconds: parseInt(
    process.env.WORKER_SOURCE_URL_TTL_SECONDS || '900',
    10,
  ),
  mediaProcessTimeoutSeconds: parseInt(
    process.env.MEDIA_PROCESS_TIMEOUT_SECONDS || '600',
    10,
  ),
  workerConcurrency: parseInt(process.env.VIDEO_WORKER_CONCURRENCY || '1', 10),
  reconcileAfterMinutes: parseInt(
    process.env.VIDEO_RECONCILE_AFTER_MINUTES || '15',
    10,
  ),
}));
