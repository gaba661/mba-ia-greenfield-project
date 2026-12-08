import { randomUUID } from 'node:crypto';
import { type Job, type Queue, Worker } from 'bullmq';

export interface RedisSettings {
  redisHost: string;
  redisPort: number;
  prefix: string;
}

export interface StalledFailure<T> {
  job: Job<T>;
  error: Error;
  /** True if BullMQ ran the processor (it should not for a stalled job). */
  processorRan: boolean;
}

/** Polls `check` until it returns true or the timeout passes. */
const waitFor = async (
  check: () => Promise<boolean>,
  timeoutMs = 10000,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

/**
 * Makes BullMQ fail the waiting job `jobId` for stalling, the way it happens
 * in production (BullMQ 6.7):
 * 1. a worker takes the job and never renews its lock, like a process that
 *    died mid-job; with `maxStalledCount` 0 the stalled checker moves the job
 *    back to `wait` with a deferred failure;
 * 2. the next worker fails it without running the processor, with an
 *    `UnrecoverableError` on an early attempt, and emits `failed`.
 * Returns the job and error that `failed` event carried. No application
 * listener is attached to these workers.
 */
export const failJobByStalling = async <T>(
  queue: Queue<T>,
  jobId: string,
  settings: RedisSettings,
): Promise<StalledFailure<T>> => {
  const connection = { host: settings.redisHost, port: settings.redisPort };

  const deadWorker = new Worker(queue.name, null, {
    connection,
    prefix: settings.prefix,
    autorun: false,
    lockDuration: 1000,
    stalledInterval: 300,
    maxStalledCount: 0,
  });
  try {
    const taken = await deadWorker.getNextJob(randomUUID());
    if (taken?.id !== jobId) {
      throw new Error(`Expected to take job ${jobId}, got ${taken?.id}`);
    }
    await deadWorker.startStalledCheckTimer();
    await waitFor(async () => !!(await queue.getJob(jobId))?.deferredFailure);
  } finally {
    await deadWorker.close(true);
  }

  let processorRan = false;
  const nextWorker = new Worker(
    queue.name,
    () => {
      processorRan = true;
      return Promise.resolve();
    },
    { connection, prefix: settings.prefix },
  );
  try {
    const { job, error } = await new Promise<{ job: Job<T>; error: Error }>(
      (resolve) =>
        nextWorker.on('failed', (failedJob, failure) =>
          resolve({ job: failedJob as Job<T>, error: failure }),
        ),
    );
    return { job, error, processorRan };
  } finally {
    await nextWorker.close();
  }
};
