---
libs:
  "@nestjs/bullmq":
    version: "11.0.5"
    context7_id: "/nestjs/bull"
    fetched_at: "2026-12-07T19:11:51-03:00"
  "bullmq":
    version: "^6"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-07T19:11:51-03:00"
  "ioredis":
    version: "^5"
    context7_id: null
    fetched_at: null
  "@aws-sdk/client-s3":
    version: "^3.1186.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-07T19:11:51-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1186.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-07T19:11:51-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-07T22:29:13-03:00"
---

# Library References — cache

Distilled from Context7 for the surfaces the decided TDs use. Version notes: the project runs NestJS 11.1.16 (CommonJS). `@nestjs/bullmq` was researched at `^12.0.2` (peer `@nestjs/core ^10 || ^11 || ^12`) and is installed at `11.0.5` per the TD-01 revision of 2026-12-08 (see the Revision note under `@nestjs/bullmq`); `ioredis@^5` is installed as the optional peer `bullmq` 6 needs (no Context7 excerpt: only its connection options are used, through `bullmq`). The BullMQ excerpts below come from the v6.5.3 docs tree.

### @nestjs/bullmq

Used by: TD-01 (queue), TD-09 (sweeper scheduler), TD-11 (failure handling), TD-12 (worker context).

> **Revision 2026-12-08 (SI-03.5):** installed `@nestjs/bullmq` pinned to exactly **`11.0.5`** (CommonJS; peers `@nestjs/core`/`@nestjs/common` `^10 || ^11`, `bullmq` `^3 … ^6`) instead of `^12.0.2`, plus **`ioredis@^5`** as an explicit dependency; `bullmq` stays `^6.7.13`. Reasons: `@nestjs/bullmq` 12.x (and its `@nestjs/bull-shared` 12.x) is pure ESM (`"type": "module"`) and fails to load under the project's CommonJS Jest/ts-jest setup (`SyntaxError: Unexpected token 'export'`); `ioredis` is an *optional* peer of `bullmq` 6, so without it every queue fails to connect (`BullMQ could not load the optional 'ioredis' package`). The surfaces used in this phase — `BullModule.forRootAsync`/`registerQueue`, `@Processor` (same four overloads), `WorkerHost` (`process(job, token?)`, `worker`), `@OnWorkerEvent`, `@InjectQueue`, `getQueueToken` — exist with the same signatures in 11.0.5 (checked against its `.d.ts`; Context7 has only the README for that tag), and a `WorkerHost` + `@OnWorkerEvent('failed')` probe ran against `bullmq` 6.7.13. Not changed: the Jest config (no `transformIgnorePatterns`/`allowJs`). BullMQ 6 note: the raw Redis client is `queue.backend.client` (no `queue.client` in the types), and its `runCommand(name, args)` takes the lowercase ioredis method name. The TD-01 revision is pending via `/decide`.

- **Root registration (async, from ConfigService):**

  ```ts
  BullModule.forRootAsync({
    inject: [ConfigService],
    useFactory: (config: ConfigService) => ({
      connection: config.get('bullmq.connection'),
      // prefix: config.get('bullmq.prefix'),  // TD-18: test prefix isolates test jobs
    }),
  })
  ```

  `forRootAsync(configKey, asyncConfig)` overload exists for named shared configs. Queues are registered with `BullModule.registerQueue({ name })` and injected with `@InjectQueue(name) queue: Queue`.

- **Processor:** class decorated with `@Processor(...)` that **extends `WorkerHost`** and implements `process(job, token?)`. Overloads: `@Processor('name')`, `@Processor('name', workerOptions)`, `@Processor({ name, scope, configKey })`, `@Processor(options, workerOptions)`. Worker options carry `concurrency`, `limiter`, etc. (TD-12: concurrency from env, default 1).

  ```ts
  @Processor({ name: 'video-processing' }, { concurrency: 1 })
  export class VideoProcessor extends WorkerHost {
    async process(job: Job<{ videoId: string }>): Promise<void> { /* ... */ }

    @OnWorkerEvent('failed')
    onFailed(job: Job, err: Error) { /* TD-11: mark video failed after final attempt */ }
  }
  ```

- **`@OnWorkerEvent(event)`:** binds a method to the Worker instance (`'active' | 'completed' | 'failed' | 'error' | 'progress' | 'stalled' | ...`). Listeners on **request-scoped** processors are skipped with a warning, so keep processors singleton.
- Sandboxed processors (`registerQueue({ processors: [path] })`) have no DI; not used (TD-12 Option A).

### bullmq

Used by: TD-01, TD-09, TD-11, TD-18.

- **Dedup by `jobId`** (TD-11 `jobId = videoId`): jobs with the same `jobId` are added only once. Caveat: with `removeOnComplete` / `removeOnFail`, a removed job no longer counts as existing and a new job with the same ID can be added. This is what lets the reconciliation sweep re-enqueue a video whose previous job is gone.

  ```ts
  await queue.add('process', { videoId }, { jobId: videoId, attempts: 3, backoff: { type: 'exponential', delay: 1000 } });
  ```

- **Exponential backoff:** retries after `2^(attempts-1) * delay` ms. Optional `jitter` (0–1) randomizes the delay.
- **`UnrecoverableError`** (thrown from the processor): fails the job without further attempts (TD-11/TD-15 `UNSUPPORTED_FORMAT`).
- **Stalled jobs:** a job that stalls more than `maxStalledCount` times (Worker option, **default 1**) fails permanently with "job stalled more than allowable limit". Stalls come from a blocked event loop; spawn ffmpeg asynchronously (TD-13).
- **Job schedulers** (TD-09/TD-11 shared hourly sweep): `queue.upsertJobScheduler(schedulerId, { every: ms }, { name, data, opts })` creates or updates an interval scheduler idempotently (safe to call at every boot). `every` is in milliseconds.
- **Prefix:** Queue/Worker `prefix` option sets the Redis key prefix (TD-18 test isolation).
- **Redis requirements** (production guide): `maxmemory-policy noeviction`, AOF enabled (TD-01 Redis flags).

### @aws-sdk/client-s3

Used by: TD-03 (client), TD-04 (internal + public clients), TD-05/TD-07/TD-08 (multipart), TD-09 (abort), TD-13/TD-14 (worker I/O).

- **Client against SILO (S3-compatible):**

  ```ts
  new S3Client({
    endpoint: config.s3.endpoint,          // internal: http://storage:9000 | public client: S3_PUBLIC_ENDPOINT
    region: config.s3.region,
    forcePathStyle: true,                   // bucket in the path, not the host
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  ```

  `requestChecksumCalculation` / `responseChecksumValidation` accept `WHEN_REQUIRED | WHEN_SUPPORTED`; **default is `WHEN_SUPPORTED`** (aws-sdk-js-v3 #6810). Under `WHEN_SUPPORTED`, a command with no checksum algorithm set (e.g. presigned `UploadPart`) gets a default CRC algorithm auto-selected; under `WHEN_REQUIRED` none is selected, so no checksum param is signed into the URL that a browser could not satisfy.

- **Commands used:** `CreateMultipartUploadCommand`, `UploadPartCommand` (presigned only), `CompleteMultipartUploadCommand` (`MultipartUpload.Parts: [{ PartNumber, ETag }]`), `AbortMultipartUploadCommand` (ignore `NoSuchUpload` in the sweeper), `ListPartsCommand` (resume), `HeadObjectCommand` (`ContentLength` check at Complete, TD-08), `DeleteObjectCommand` (size mismatch), `PutObjectCommand` (thumbnail), `GetObjectCommand` (presigned for ffmpeg/stream/download).
- `UploadPartRequest` accepts `ContentLength`, `ContentMD5`, `ChecksumAlgorithm`, `Checksum*`. With SigV4, S3 uses `x-amz-content-sha256` as the checksum instead of `Content-MD5`.

### @aws-sdk/s3-request-presigner

Used by: TD-04 (browser-facing presigns via the public client), TD-08 (part URLs), TD-14 (worker GET via the internal client), TD-17 (stream/download/thumbnail URLs).

- **`getSignedUrl(client, command, { expiresIn })`** presigns any command; the host comes from the client's `endpoint`, so sign browser URLs with the **public** client and never rewrite the host afterwards (TD-04).

  ```ts
  const url = await getSignedUrl(publicS3, new UploadPartCommand({ Bucket, Key, UploadId, PartNumber }), { expiresIn: 3600 });
  const downloadUrl = await getSignedUrl(publicS3, new GetObjectCommand({
    Bucket, Key, ResponseContentDisposition: `attachment; filename="${safeName}"`,
  }), { expiresIn: streamTtl });
  ```

- The presigner adds `content-type` to the unsignable headers and sets `X-Amz-Content-Sha256: UNSIGNED-PAYLOAD`: the part body is not hashed, so part content is not bound by the signature. That is why TD-08 enforces the total size at Complete with `HeadObject`.
- To force an `x-amz-*` header (e.g. `x-amz-checksum-sha256`) to be present in the upload request, pass it in `unhoistableHeaders`. Not used in this phase.
- SigV4 presigned URL max lifetime is 7 days.
