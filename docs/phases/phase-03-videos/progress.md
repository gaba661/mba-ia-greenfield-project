# phase-03-videos — Progress

**Status:** completed
**SIs:** 16/16 completed

### SI-03.1 — Infra: dependências, namespaces de configuração e validação de env
- **Status:** completed
- **Tests:** 20 passing (`src/config/env.validation.integration-spec.ts`); full `npm run test:e2e` 52 passing (3 suites) after the setupFiles fix
- **Observations:**
  - Installed `@nestjs/bullmq@^12.0.2`, `bullmq@^6.7.13`, `@aws-sdk/client-s3@^3.1186.0`, `@aws-sdk/s3-request-presigner@^3.1186.0`.
  - Local `.env` (gitignored) uses `S3_PUBLIC_ENDPOINT=http://localhost:23090` to match the machine's port range (23000–23099) from `compose.override.yaml`; `.env.example` keeps `http://localhost:9000`. The `storage` host-port override itself lands in SI-03.2.
  - Storage credentials in the env files (`S3_ACCESS_KEY_ID=streamtube`, `S3_SECRET_ACCESS_KEY=streamtube-secret`, buckets `streamtube-videos` / `streamtube-videos-test`) are dev values that SI-03.2 reuses as the storage root credentials.
  - Fix after review: `test/jest-e2e.json` has `rootDir: "."` resolved to `test/`, so the first `setupFiles` entry `<rootDir>/src/test/test-env.ts` did not exist and broke every e2e run. Corrected to `<rootDir>/../src/test/test-env.ts`; `jest --config test/jest-e2e.json --showConfig` resolves it to `/home/node/app/src/test/test-env.ts`, and the full `npm run test:e2e` loads and passes (52 tests, 3 suites). The unit config (`rootDir: src`, `<rootDir>/test/test-env.ts`) was already correct.

### SI-03.2 — Infra: serviços Compose `redis`, `storage` e `storage-init` e ffmpeg na imagem
- **Status:** completed
- **Tests:** no tests (Infra) — ACs verified manually: `redis`/`storage` healthy, `storage-init` exit 0 and re-run exit 0 with an existing object kept, `CONFIG GET` = `noeviction`/`yes`, preflight `OPTIONS` (Origin `http://localhost:3001`, PUT) → `Access-Control-Allow-Origin` of that origin, presigned PUT exposes `ETag`, anonymous GET → 403, `ffprobe`/`ffmpeg -version` exit 0; sanity `npm run test:e2e` 52 passing
- **Observations:**
  - `compose.yaml` keeps the project's default ports (`redis` 6379, `storage` 9000/9001); this machine's host ports live only in the local, git-excluded `compose.override.yaml` with `!override` (`redis` 23079, `storage` 23090/23091).
  - `storage-init` reuses the SILO image (it bundles `mcli` and `sh`, but no `grep`/`sed`), with the entrypoint overridden to the mounted `docker/storage-init.sh`; the CORS XML is generated with `printf` and supports a comma-separated `STORAGE_CORS_ALLOWED_ORIGINS`.
  - Storage healthcheck uses `curl -fsS http://localhost:9000/minio/health/live` (HTTP liveness, per the plan); the image also offers `silo healthcheck live`.
  - Added `STORAGE_CORS_ALLOWED_ORIGINS=http://localhost:3001` to `.env` and `.env.example` (Compose interpolates it; default also set in `compose.yaml`).
  - The subproject `README.md` was still the Nest starter text; added a "Development environment" section with the service table and readiness checks, leaving the rest as is.

### SI-03.3 — StorageModule: clientes S3 interno e público e StorageService
- **Status:** completed
- **Tests:** 16 passing (`storage.module.spec.ts` 1, `storage.service.spec.ts` 7, `storage.service.integration-spec.ts` 8)
- **Observations:**
  - Added `src/storage/storage.types.ts` (`CompletedPart`, `StoredPart`, `PresignGetObjectOptions`) to keep the service signatures typed; not listed in the plan's technical actions.
  - `listParts` follows `IsTruncated`/`NextPartNumberMarker` pagination (S3 returns up to 1000 parts per page), and translates `NoSuchUpload` into `StorageUploadNotFoundError`; the extra integration test covers that path because SI-03.7 maps it to `UPLOAD_EXPIRED`.
  - The presign unit test overrides `storageConfig.KEY` with distinct internal/public hosts, because the test env makes `S3_PUBLIC_ENDPOINT` equal to `S3_ENDPOINT` (TD-18).
  - Integration tests write under a random `storage-it/<uuid>/` prefix in the test bucket and abort/delete everything in `afterAll`; verified the bucket has no leftover objects or incomplete uploads after the run.

### SI-03.4 — Entidade Video, migration e VideosService
- **Status:** completed
- **Tests:** 26 passing (`video.entity.integration-spec.ts` 12, `videos.service.integration-spec.ts` 10, `videos.module.spec.ts` 1, `migrations.integration-spec.ts` 3); full `npm test` 200 passing (29 suites, run twice) and `npm run test:e2e` passing
- **Observations:**
  - Migration `1796726631537-CreateVideos.ts` generated with the TypeORM CLI from the entity (named checks `CHK_videos_*` and indexes `IDX_videos_*` declared on the entity via `@Check`/`@Index`); a second `migration:generate` after running it reports no schema changes, so the `synchronize: true` test data sources do not drift from the migration.
  - CLI check: `migration:revert` removed `videos` and `video_status`, `migration:run` re-applied it.
  - Fix after review (`.claude/rules/nestjs-entities.md` — "Always define both sides of a relationship"): added `@OneToMany(() => Video, (video) => video.channel) videos` on `Channel` and linked `Video.channel` back to it. Added `Video` to the `ALL_ENTITIES` test setup lists of the 10 existing specs that build the DB with `Channel` (`auth.module.spec`, `auth.service.integration-spec`, `refresh-token`/`verification-token`/`channel`/`user` entity integration specs, `channels.module.spec`, `channels.service.integration-spec`, `users.module.spec`, `users.service.integration-spec`), setup only — no assertion or count changed. E2E specs use `AppModule` (which registers `VideosModule`) and needed no change. `migration:generate` still reports no schema changes. Verified afterwards: full `npm test` 200 passing (29 suites), `npm run test:e2e` 52 passing (3 suites), `tsc --noEmit` clean, `npm run lint` 0 errors and 1 warning (`no-unsafe-argument` in `auth.service.integration-spec.ts`, present before this change at line 474; out of scope).
  - Added `src/videos/videos.constants.ts` (`VIDEO_FAILURE_REASONS`) for the failure codes; used by the tests now and by the upload/worker SIs later.
  - Fix in `src/database/migrations.integration-spec.ts`: its `beforeAll` dropped the tables in parallel (`Promise.all` of `DROP ... CASCADE`); with the new `videos → channels` FK this deadlocked in the full suite and left the `migrations` table empty. Drops are now sequential; the full suite passed twice afterwards and the DB ended with all three migrations recorded.
  - `VideosService.transition` uses an `UPDATE … WHERE id AND status` query builder; tests confirm it refreshes `updated_at` (needed by the hourly sweep) and that only one of two concurrent transitions wins.

### SI-03.5 — QueueModule: BullMQ, filas de vídeo e produtor de processamento
- **Status:** completed
- **Tests:** 7 passing (`queue.module.spec.ts` 1, `video-processing.producer.integration-spec.ts` 6); full `npm test` 207 passing (31 suites), `npm run test:e2e` 52 passing (3 suites), `tsc --noEmit` clean, `npm run lint` 0 errors (1 pre-existing warning in `auth.service.integration-spec.ts`)
- **Observations:**
  - **Deviation (user decision, option c):** `@nestjs/bullmq` pinned to exactly `11.0.5` instead of the plan's `^12.0.2`, and `ioredis@^5` (5.11.1) added as an explicit dependency; `bullmq` stays `^6.7.13`. `@nestjs/bullmq` 12.x and `@nestjs/bull-shared` 12.x are pure ESM and broke the CommonJS Jest setup (`Unexpected token 'export'`); `ioredis` is an optional peer of `bullmq` 6 and without it no queue can connect, at runtime as well as in tests. Jest config left untouched (no `transformIgnorePatterns`/`allowJs`). API parity checked against the 11.0.5 typings (Context7 only has the README for that tag) and with a throwaway `WorkerHost` + `@OnWorkerEvent('failed')` probe on `bullmq` 6.7.13 (deleted afterwards). Revision note added to `library-refs.md` → `@nestjs/bullmq`; TD-01 revision pending via `/decide` (decisions doc and plan not edited).
  - `VideosModule` now registers the `video-processing` queue, so its test modules (`videos.module.spec.ts`, `videos.service.integration-spec.ts`) import a global `ConfigModule` with `queueConfig` plus `QueueModule` in their setup.
  - `PROCESS_JOB_OPTIONS` and the `ProcessVideoJobData` payload type live in `src/queue/queue.constants.ts` next to the queue and job names.
  - BullMQ 6 typings have no `queue.client`; the prefix test reads Redis keys through `queue.backend.client.runCommand('keys', …)` and checks the job key is `test:video-processing:<videoId>`.

### SI-03.6 — Endpoint POST /videos (pré-cadastro do rascunho e início do upload)
- **Status:** completed
- **Tests:** 37 passing — `public-id.util.spec.ts` 2, `video-upload.service.spec.ts` 15, `video-upload.service.integration-spec.ts` 3, `channels.service.integration-spec.ts` +2 (`findByUserId`), spec-derived `test/videos-upload-initiate.e2e-spec.ts` 8 (from `specs/videos-upload-initiate.plan.md`), plus the updated `videos.module.spec.ts`; full `npm test` 230 passing (34 suites), `npm run test:e2e` 60 passing (4 suites), lint 0 errors (1 pre-existing warning)
- **Observations:**
  - A user without a channel makes `initiate` throw a plain `Error` (→ 500), before any storage call: every user gets a channel at registration, and the Error Catalog has no code for it.
  - `VideosModule` now imports `ChannelsModule` and `StorageModule`, so `videos.module.spec.ts` and `videos.service.integration-spec.ts` also load `storageConfig` and `uploadConfig` in their global `ConfigModule` (setup only).
  - The public-id collision retry matches the unique index by name (`IDX_videos_public_id`, set on the entity in SI-03.4) on a `23505`; other insert errors are not retried, and any final insert failure aborts the multipart before rethrowing.
  - The e2e logs in through the real `/auth/register` + `/auth/login` (confirmation e-mail mocked, `is_confirmed` set in the DB) and aborts the drafts' multipart uploads in `afterEach`; the test bucket had no leftover objects or incomplete uploads after the run.
  - Out of scope: the committed `nestjs-project/openapi.json` does not include `POST /videos` yet; regenerate it with `npm run openapi:export` (one task for the phase's new endpoints).

### SI-03.7 — Endpoints de URLs de parte e retomada do upload
- **Status:** completed
- **Tests:** 36 passing — `parse-public-id.pipe.spec.ts` 12, `video-upload.service.spec.ts` +15 (ownership/status for both methods, part range, TTL, `NoSuchUpload` → failed), `video-upload.service.integration-spec.ts` +2, spec-derived `test/videos-upload-parts.e2e-spec.ts` 7 (from `specs/videos-upload-parts.plan.md`); full `npm test` 259 passing (35 suites), `npm run test:e2e` 67 passing (5 suites), `tsc --noEmit` clean, lint 0 errors (1 pre-existing warning)
- **Observations:**
  - `VideoUploadService` now reads and transitions videos through `VideosService` (`findByPublicId`, `transition`) instead of the repository, so its unit test provides a `VideosService` mock; the draft insert in `initiate` still uses the `Video` repository.
  - `findOwnedDraft` is a private helper of `VideoUploadService` (SI-03.8 and SI-03.9 add their methods to the same service). It reports someone else's video as `VIDEO_NOT_FOUND` and checks ownership before status, so a non-owner never learns the status.
  - `partCount` for an existing draft is derived from `declared_size_bytes` and the current `UPLOAD_PART_SIZE_BYTES`; changing that env value while uploads are in flight would change their part contract.
  - `issuePartUrls` and `listUploadedParts` use `video.upload_id!`: a `draft` row always holds an upload id (set at initiate, cleared only when leaving `draft`).
  - The e2e drives the real multipart: the part `PUT` goes straight to the storage URL (test env signs public URLs with the internal host); the test bucket had no leftover objects or incomplete uploads after the run.

### SI-03.8 — Endpoint POST /videos/:publicId/upload/complete
- **Status:** completed
- **Tests:** 60 passing — `video-upload.service.spec.ts` + `video-upload.service.integration-spec.ts` + `videos.module.spec.ts` 55 (new: 14 unit cases for `complete`, incl. `complete` in the shared ownership/status block, and 2 integration cases), spec-derived `test/videos-upload-complete.e2e-spec.ts` 5 (from `specs/videos-upload-complete.plan.md`); `tsc --noEmit` clean, eslint clean on the changed files
- **Observations:**
  - `VideoUploadService` now injects `VideoProcessingProducer` (same module), so the unit spec provides a producer mock.
  - The draft → failed transition (with `upload_id: null`) moved to a private `failDraft(video, reason)` helper, used by `listUploadedParts` (`UPLOAD_EXPIRED`) and by `complete` (`UPLOAD_EXPIRED`, `UPLOAD_SIZE_MISMATCH`); SI-03.9 can reuse it for `UPLOAD_ABORTED`.
  - The part list check (`coversEveryPart`) requires exactly `partCount` items with each of `1..partCount` once; sorting before `CompleteMultipartUpload` stays in `StorageService.completeMultipartUpload` (SI-03.3).
  - An enqueue failure is logged with Nest's `Logger` (first `Logger` use in `src/`) and the `202` is still returned; the hourly reconciliation (SI-03.12) re-enqueues.
  - The integration and e2e specs now also delete each video's `source_key` in `afterEach` (completed uploads leave an object, not an open multipart) and obliterate the test `video-processing` queue.
  - Out of scope (same as SI-03.6): `openapi.json` still lacks the phase's new endpoints; regenerate with `npm run openapi:export`.

### SI-03.9 — Endpoint DELETE /videos/:publicId/upload (abort explícito)
- **Status:** completed
- **Tests:** 69 passing — `video-upload.service.spec.ts` + `video-upload.service.integration-spec.ts` + `videos.module.spec.ts` 64 (new: `abort` in the shared ownership/status block plus 3 unit cases, and 2 integration cases), spec-derived `test/videos-upload-abort.e2e-spec.ts` 5 (from `specs/videos-upload-abort.plan.md`); full `npm test` 286 passing (35 suites), `npm run test:e2e` 77 passing (7 suites), `tsc --noEmit` clean, eslint clean on the changed files
- **Observations:**
  - `abort` reuses the private `failDraft` helper from SI-03.8, which now returns the transition result (`false` → `VideoNotInDraftException`); its other callers ignore the value.
  - The `NoSuchUpload` case is handled inside `StorageService.abortMultipartUpload` (SI-03.3), so the unit test cannot tell it apart from a normal abort; the integration test covers it by aborting the multipart in the storage first and checking that `abort` still marks the draft `failed`/`UPLOAD_ABORTED`.
  - The shared ownership/status unit tests now also assert that no storage abort and no transition happen for a non-owner or a non-draft video.

### SI-03.10 — Adaptadores de mídia: MediaProbe, ThumbnailRenderer e allowlist de reprodução
- **Status:** completed
- **Tests:** 28 passing — `media-process.spec.ts`, `playback-allowlist.spec.ts`, `media-probe.integration-spec.ts`, `thumbnail-renderer.integration-spec.ts`; full `npm test` 314 passing (39 suites), `npm run test:e2e` 77 passing (7 suites), `tsc --noEmit` clean, eslint clean on the changed files; no fixture directory left in `/tmp` after the run
- **Observations:**
  - `media-process.ts` is an injectable `MediaProcess` class (reads `mediaProcessTimeoutSeconds` from `videoConfig`) instead of a free function, so `MediaProbe` and `ThumbnailRenderer` receive it by DI. On timeout it kills with `SIGKILL` and rejects at once, without waiting for `close`.
  - Added `media.errors.ts` (`MediaProcessError` with exit code and the last 2 KB of stderr, `MediaProcessTimeoutError`, `MediaNoVideoStreamError`), `media.types.ts` (`MediaMetadata`) and `media.constants.ts`; none are listed in the plan's technical actions.
  - `MediaProbe.probe` throws `MediaNoVideoStreamError` when the file has no video stream (the plan says the video stream is required but not how its absence is reported); SI-03.11 maps it, together with `isPlayable` false, to `UnrecoverableError('UNSUPPORTED_FORMAT')`. A file ffprobe cannot read fails with `MediaProcessError`, which SI-03.11 cannot tell apart from a network or storage error by type alone.
  - `isPlayable` uses one flat codec allowlist for both container families, transcribed from the TD-15 Decision (video H.264/VP8/VP9/AV1, audio AAC/MP3/Opus/Vorbis or none); it does not pair codecs with containers (e.g. H.264 in WebM passes), since the Decision does not.
  - `MediaModule` exports `MediaProbe` and `ThumbnailRenderer`; `isPlayable` is a pure function imported from `playback-allowlist.ts`, since a Nest module cannot export a plain function.
  - `src/test/media-fixtures.ts` also generates a plain text file (`notMedia`) for the "not media" probe test. The thumbnail test reads the JPEG size back with `MediaProbe` (ffprobe sees the JPEG as one `mjpeg` video stream).

### SI-03.11 — VideoProcessor: processamento automático e geração de thumbnail
- **Status:** completed
- **Tests:** 22 passing — `video.processor.spec.ts`, `video.processor.integration-spec.ts`, `video-processing.module.spec.ts`; full `npm test` 336 passing (42 suites), `npm run test:e2e` 77 passing (7 suites), `tsc --noEmit` clean, eslint clean on the changed files; no object left under `videos/` in the test bucket
- **Observations:**
  - **Stalled jobs (plan vs BullMQ 6.7.13) — corrected during SI-03.12:** the first version of this note said the Worker emits no `failed` event for a job stalled above `maxStalledCount`; that was wrong. In 6.7.13 `moveStalledJobsToWait` stores a deferred failure (`defa`) and moves the job back to `wait`; the next worker that takes it fails it with `UnrecoverableError('job stalled more than allowable limit')` without running the processor, and that does emit `failed`. `onFailed` then sees an error that is not `UNSUPPORTED_FORMAT` with `attemptsMade` (1) below `attempts` (3), logs "will retry" and leaves the video in `processing`, although the job will not run again. Fixed afterwards (orchestrator decision, before SI-03.13; see the next bullet).
  - **`onFailed` rule after the stalled fix:** the job will not run again, so the video is marked `failed`, when the error is unrecoverable (`instanceof UnrecoverableError` or `name === 'UnrecoverableError'`, which covers BullMQ's own "job stalled more than allowable limit") or the attempts are used up. Reason: `UNSUPPORTED_FORMAT` when the unrecoverable error's message is `UNSUPPORTED_FORMAT`, `PROCESSING_FAILED` otherwise (including the stalled case). Only a recoverable error with attempts left is logged as "will retry". This matches the plan's statement that the `failed` listener covers stalled jobs.
  - Tests for the fix: `video.processor.spec.ts` (stalled message and another unrecoverable error → `PROCESSING_FAILED` with attempts left; an unrecoverable error recognized by `name` only, as BullMQ rebuilds it) and `video.processor.integration-spec.ts` (`should mark PROCESSING_FAILED as soon as BullMQ fails the job for stalling`: real stall through `src/test/stalled-job.ts`, then `onFailed` → `failed`/`PROCESSING_FAILED`, `thumbnail_key` null). Run: `src/video-processing/` 47 passing (5 suites) twice, about 1.25 s for each stall test; full `npm test` 361 passing (44 suites), `npm run test:e2e` 77 passing (7 suites), `tsc --noEmit` clean, `npm run lint` 0 errors (1 pre-existing warning in `auth.service.integration-spec.ts`). A transition error inside the listener is caught and logged, so it never becomes an unhandled rejection.
  - `process` also returns without error when the video row no longer exists. The final `processing → ready` update is conditional; if it does not apply (the video left `processing` meanwhile) the result is ignored and the thumbnail object stays.
  - `MediaNoVideoStreamError` from `MediaProbe` (SI-03.10) is mapped to `UnrecoverableError('UNSUPPORTED_FORMAT')`; a `MediaProcessError` (unreadable file, 404 source, network) is retried and ends as `PROCESSING_FAILED`, which is what the integration test with a missing source object shows.
  - The integration spec calls `process`/`onFailed` directly with a fake job (no running Worker): `Test.createTestingModule(...).compile()` does not run `onModuleInit`, so `@nestjs/bullmq` does not create the Worker. The real Worker path is covered by SI-03.15.
  - The integration spec prints two expected Nest `Logger` ERROR lines (the refused format and the missing source cases).

### SI-03.12 — Varredura horária: rascunhos abandonados e reconciliação de processamento
- **Status:** completed
- **Tests:** 23 passing — `video-maintenance.service.spec.ts`, `video-maintenance.service.integration-spec.ts`, `video-processing.module.spec.ts` (extended), 3 consecutive green runs; full `npm test` 358 passing (44 suites), `npm run test:e2e` 77 passing (7 suites), `tsc --noEmit` clean, eslint clean on the changed files
- **Observations:**
  - **Stalled job (requested by the orchestrator):** the real stall is reproduced by `src/test/stalled-job.ts` (`failJobByStalling`): one worker takes the job and never renews its lock (`lockDuration` 1 s, `maxStalledCount` 0, manual `startStalledCheckTimer`), then a second worker fails it from the deferred failure without running the processor. The first version of this test waited for the job to reach `failed` straight from the stalled checker and timed out (fix attempt 1/3); the cause is the 6.7 deferred-failure behavior, recorded under SI-03.11.
  - After the `onFailed` fix (SI-03.11), the listener marks a stalled job `PROCESSING_FAILED` itself (tested in `video.processor.integration-spec.ts`). The sweep stays as the safety net: `should mark PROCESSING_FAILED a video whose job failed while its failed listener never ran` fails the job by stalling with no `VideoProcessor` listener attached (as if the worker died before handling the event) and checks that `reconcileProcessing` marks the video `PROCESSING_FAILED`. The stall test moved from this spec's inline worker code to the shared helper; the `reconcileProcessing` doc comment was updated to describe the sweep as the safety net.
  - `VIDEO_MAINTENANCE_SCHEDULER_ID` and `VIDEO_MAINTENANCE_SWEEP_EVERY_MS` were added to `queue.constants.ts`.
  - `expireStaleDrafts` returns the number of drafts it expired and `reconcileProcessing` returns `{ requeued, failed }`; the sweep processor logs them. Each video is handled in its own `try/catch`: one storage or Redis error is logged and the sweep goes on with the others.
  - A stale draft without `upload_id` skips the abort and is still marked expired. A job in `failed` is reconciled as `PROCESSING_FAILED` even when its `failedReason` is `UNSUPPORTED_FORMAT` (the plan's rule); this only matters if the processor's listener did not record the reason itself.
  - `VideosService.findStaleDrafts`/`findStuckProcessing` share a private `findInStatusSince(status, olderThan)` (`updated_at < olderThan`, ascending). Their behavior is covered through the maintenance integration spec, not a separate `VideosService` test.
  - The scheduler exposes `schedule()`, called from `onApplicationBootstrap`; the test calls `onApplicationBootstrap` twice and finds one scheduler `video-maintenance-sweep` with `every: 3600000`.

### SI-03.13 — Entrypoint do worker e serviço Compose `video-worker`
- **Status:** completed
- **Tests:** 1 passing (`src/worker.module.spec.ts`); full `npm test` 362 passing (45 suites), `npm run test:e2e` 77 passing (7 suites), `tsc --noEmit` clean, `npm run lint` 0 errors (1 pre-existing warning in `auth.service.integration-spec.ts`), `npm run build` emits `dist/main.js` and `dist/worker.js`
- **Observations:**
  - **Manual ACs — evidence** (2026-12-08, project `desafio03-streamtube` only; host commands from `nestjs-project/`):
    - AC1 (running, both queues, no HTTP port): `docker compose up -d video-worker` → `video-worker Up … ports=[]`; merged config has no `ports` for the service (`docker compose config --format json` → `ports: None`). Log: `[VideoWorker] Connected to Redis redis:6379 (prefix "bull"); consuming "video-processing" (concurrency 1) and "video-maintenance"`. The only LISTEN socket in the container (`/proc/net/tcp*`, state `0A`) is `127.0.0.11:44183`, Docker's embedded DNS (`/etc/resolv.conf` → `nameserver 127.0.0.11`).
    - AC2 (API-completed video reaches `ready` with no manual action): with `video-worker` up and the API started temporarily inside `nestjs-api` from the build (`timeout 300 node dist/main`, then stopped), a scratchpad script drove the flow from the host — `POST /auth/register` (+ `is_confirmed` set via `psql`), `POST /auth/login`, `POST /videos` (3 s H.264/AAC MP4 from `ffmpeg -f lavfi`, 99535 bytes, `partCount: 1`), `POST …/part-urls`, `PUT` to the presigned URL on `localhost:23090` (ETag returned), `POST …/upload/complete` → `202 {"publicId":"w5WTFfWfpqE","status":"processing"}`. Polling the row: `ready` after 2 s, `duration_seconds 3`, `640x360`, `h264`/`aac`, `mov,mp4,m4a,3gp,3g2,mj2`, `thumbnail_key videos/f0460570-…/thumbnail.jpg`. This video stays in the dev database and bucket.
    - AC3 (scheduler in the `.env` prefix): `.env` has `BULLMQ_PREFIX=bull`; `redis-cli HGETALL bull:video-maintenance:repeat:video-maintenance-sweep` → `name sweep`, `every 3600000`; `ZRANGE bull:video-maintenance:repeat 0 -1` → only `video-maintenance-sweep`. The first sweep runs right at boot (`Sweep repeat:video-maintenance-sweep:…: 0 drafts expired, 0 videos re-enqueued, 0 marked failed`).
    - AC4 (stop < 10 s): `docker compose stop video-worker` took 0.71 s. The service then shows `Exited (1)`: npm reports `npm error signal SIGTERM` for the dev script, which is how `npm run` exits on SIGTERM. The production entrypoint, checked separately (`node dist/worker` in `nestjs-api`, SIGTERM after the connected log), exited 16 ms after the signal with 143; Nest's shutdown hook re-raises the signal after closing, so 143 is expected. `video-worker` was started again afterwards and is running.
    - AC5 (build): `npm run build` → `dist/main.js` (API, `nest-cli.json` keeps the default `main` entry) and `dist/worker.js`.
  - **TypeORM entities in the worker:** with `autoLoadEntities`, the worker first failed with `Entity metadata for Channel#user was not found` (Video → Channel ↔ User; the API gets `User` through `AuthModule` → `UsersModule`). `WorkerModule` now imports `UsersModule`, the owner of `User`, instead of registering the entity elsewhere. Found by the live `video-worker` boot, before the compile test was written; with the fix both the boot and `worker.module.spec.ts` pass.
  - **Shared root config:** `ConfigModule.forRoot` (same `load`/validation) and `TypeOrmModule.forRootAsync` moved from `AppModule` to `src/config/root-modules.ts` (`rootConfigModule()`, `rootTypeOrmModule()`), used by both `AppModule` and `WorkerModule`; `AppModule` behavior unchanged (full e2e green).
  - `tsconfig.worker.json` (outDir `dist-worker/`) needs its own `exclude` with `dist-worker`: inheriting `tsconfig.build.json`'s exclude made the watch compiler read its own `.d.ts` output (`TS5055 Cannot write file … because it would overwrite input file`). `/dist-worker` added to `.gitignore`; `tsc --noEmit` stays clean with `dist-worker/` present.
  - `src/worker.ts` waits for both BullMQ workers' `waitUntilReady()` before logging, so the log line means the Redis connection is up.
  - `nestjs-project/CLAUDE.md`: `video-worker` service entry, a "Video worker" section (up/logs/stop, processing and sweep run only there, test prefix isolation), `docker compose logs video-worker`, and the `start:worker`/`start:worker:dev` scripts.
  - **Fresh clone (orchestrator follow-up):** on the first `docker compose up -d` there is no `node_modules` yet (`npm install` runs later inside `nestjs-api`), so `video-worker` exited and stayed down. The service now has `restart: unless-stopped`. Evidence: `docker compose config --format json` → `restart: unless-stopped`, `ports: None`; after recreating the container, `docker inspect` → `policy=unless-stopped`. Failure mode: a throwaway `docker compose run --rm --no-deps -v /home/node/app/node_modules video-worker` (empty anonymous volume over `node_modules`) → `sh: 1: nest: not found`, exit 127; the real `node_modules` was untouched. Restart in action: `docker exec … kill -TERM 1` (process exit, not a manual stop) → `status=running restarts=1`, and `[VideoWorker] Connected to Redis …` logged again about 2 s later. A manual `docker compose stop video-worker` is not restarted (`unless-stopped`). Docker retries with a growing delay (up to about a minute), so after `npm install` the worker starts on its own within that delay, or right away with `docker compose restart video-worker`. Documented in `nestjs-project/README.md` (service row + "First run and the video worker") and `nestjs-project/CLAUDE.md` (install step and the "Video worker" section). `video-worker` left running.

### SI-03.14 — Endpoint GET /videos/:publicId (streaming, download e thumbnail)
- **Status:** completed
- **Tests:** 34 passing — `video-content-type.spec.ts`, `video-delivery.service.spec.ts`, `video-delivery.service.integration-spec.ts` (29) and `test/videos-playback.e2e-spec.ts` (5, spec-derived); full `npm test` 391 passing (48 suites), `npm run test:e2e` 82 passing (8 suites), `tsc --noEmit` clean, `npm run lint` 0 errors (1 pre-existing warning in `auth.service.integration-spec.ts`)
- **Observations:**
  - **Throttling on the public route:** the inherited global `ThrottlerGuard` (`AuthModule`, `ttl 60000`, `limit 10`, phase-02) also applies to `GET /videos/:publicId`, so one IP gets `429` after 10 playback lookups per minute. The first e2e run failed on exactly that (fix attempt 1/3); the spec now clears `ThrottlerStorage` in `beforeEach`, like the other e2e specs. Whether the public playback route should keep the auth-sized limit (a page listing many videos in Phases 04/05 would hit it) is a follow-up decision, not changed here.
  - **Full-suite regression (caught by the orchestrator after the SI was reported done):** the SI first ran only its own test files. Registering `VideoDeliveryService` in `VideosModule` made it inject `videoConfig.KEY`, and three suites that compile `VideosModule` with their own global `ConfigModule` did not load `videoConfig`: `npm test` had 20 failures in 3 suites (`videos.module.spec.ts`, `videos.service.integration-spec.ts`, `video-upload.service.integration-spec.ts`) with `Nest can't resolve dependencies of the VideoDeliveryService (VideosService, StorageService, ?)`. Fixed in the test setup only (added `videoConfig` to `load`, assertions unchanged). From here on, each SI ends with full `npm test`, `npm run test:e2e`, `tsc --noEmit` and `npm run lint`, with the counts reported.
  - `contentTypeFor` uses a `Map` instead of an object literal so keys like `toString` are not found on the prototype; `null` (`container_format` not set) also throws. A `ready` row without `thumbnail_key` throws a plain `Error` (a bug, like an unmapped container), before any URL is signed.
  - Thumbnail URLs are signed with no `ResponseContentType`: the object is stored with `image/jpeg` by the worker (`putObject`), which the storage returns as is.
  - The integration and e2e specs store a placeholder body as the thumbnail (`image/jpeg` content type) instead of rendering a real JPEG; the rendering is covered by `thumbnail-renderer.integration-spec.ts`.
  - `nestjs-project/openapi.json` (committed) still has none of the `/videos` routes (SI-03.6–03.14); regenerating it with `npm run openapi:export` and syncing to `next-frontend` is outside this SI.

### SI-03.15 — Fluxo ponta a ponta: upload multipart, processamento, URL única e streaming
- **Status:** completed
- **Tests:** 10 new passing — `test/videos-flow.e2e-spec.ts` (3) and `test/swagger.e2e-spec.ts` (+7: one per `/videos` operation and its error responses, one for the required `POST /videos` body fields; 13 in the file); full `npm test` 391 passing (48 suites), `npm run test:e2e` 92 passing (9 suites), `tsc --noEmit` clean, `npm run lint` 0 errors (1 pre-existing warning in `auth.service.integration-spec.ts`), `npm run build` emits `dist/main.js`, `dist/worker.js` and `dist/openapi-export.js`
- **Observations:**
  - **Flow spec:** the API (`AppModule`, global `ValidationPipe` and filters of `main.ts`) and the worker (`NestFactory.createApplicationContext(WorkerModule)`, as `src/worker.ts` boots it) run in the same Jest process on the `test` BullMQ prefix. Before the worker starts, the `video-processing` queue is obliterated (other suites leave jobs there); `afterAll` obliterates both queues, including the sweep scheduler the worker registers on boot. Results: a 4-part MP4 (5 MiB parts) reaches `ready`, then Range `206` with 1024 bytes, a full-size download and a JPEG thumbnail; an upload stopped after part 1 resumes through `GET …/upload/parts` and PUTs only parts 2–4; an AVI declared as `video/mp4` ends `failed`/`UNSUPPORTED_FORMAT` with `404` on the GET. The `[VideoProcessor] … failed (UNSUPPORTED_FORMAT)` ERROR line in the output is expected.
  - `createMultiPartMp4` (added to `src/test/media-fixtures.ts`, separate from `createMediaFixtures` so other suites do not pay for it): 4 s 1280x720 H.264/AAC with per-frame noise at a fixed 30 Mbit/s, about 15 MiB, generated in under a second.
  - `test/support/multipart-upload-client.ts` throws with the status and body when an API call or a part PUT fails, so a flow failure names the step.
  - **`openapi:export` (Gabriel's decision, option 1):** the script was `ts-node … src/openapi-export.ts`, and ts-node does not apply the `@nestjs/swagger` CLI plugin, so every request DTO schema came out empty. It is now `nest build && node dist/openapi-export.js`. `nestjs-project/openapi.json` was regenerated: the six `/videos` operations, the video DTOs, and `GET /auth/confirm-email` now documents its `token` query param.
  - **Pre-existing phase-02 bug fixed as a side effect:** at HEAD, the committed `openapi.json` had empty schemas (`{"properties": {}}`) for every request DTO of phase 02 (`RegisterDto`, `LoginDto`, `RefreshTokenDto`, `ForgotPasswordDto`, `ResetPasswordDto`, `ResendConfirmationDto`). They now list their properties, validation limits and `required`.
  - **E2E swagger plugin:** `test/jest-e2e.json` passes `astTransformers.before` in the ts-jest `transform` options (ts-jest 29.4.6 format; `globals.ts-jest` is the legacy form the Nest docs list for Jest < 29). The transformer is `test/swagger-plugin.transformer.js` (`name`/`version`/`factory`, per the Nest docs "Integration with ts-jest (e2e tests)"). Its options match `nest-cli.json` (`classValidatorShim`, `introspectComments`, `dtoFileNameSuffix`). Checked that it matters: with a temporary config without the transformer (`--no-cache`), the required-fields test fails and the other 12 pass.
  - **`next-frontend/openapi.json` is now out of date:** it was left untouched as decided. It stays behind `nestjs-project/openapi.json` (no `/videos` operations, empty auth request schemas) until `scripts/sync-openapi.sh` runs.
  - **Pending for Phases 04/05:** `GET /videos/:publicId` is under the inherited global throttle of 10 req/min per IP (`AuthModule`). A page that lists or plays many videos will get `429`s. Decide on a playback-specific limit or `@SkipThrottle` there (see SI-03.14).
  - The unit-runner `src/openapi-export.integration-spec.ts` still runs `exportSpec` through ts-jest without the plugin (the `jest` config in `package.json` has no `astTransformers`). Its assertions do not depend on DTO schemas, so it passes. Note it for whoever extends that spec.
  - Historical docs of `task-openapi-docs-nestjs` (`library-refs.md`) still show the old ts-node script; they were left as they are.

### SI-03.16 — Fixar `@nestjs/bullmq@11.0.5` e instalar `ioredis@^5` (amendment of SI-03.1)
- **Status:** completed
- **Tests:** no new tests (per plan); regression suites passing: full `npm test` 391 passing (48 suites), `npm run test:e2e` 92 passing (9 suites), no `Unexpected token 'export'` in either log; `tsc --noEmit` clean; `npm run lint` 0 errors (1 pre-existing warning in `auth.service.integration-spec.ts`)
- **Observations:**
  - No code change: the deps already shipped with SI-03.5 (commit `b43cf69`). `package.json` has `"@nestjs/bullmq": "11.0.5"` (exact), `bullmq` `^6.7.13`, `ioredis` `^5.11.1`; `package-lock.json` has `@nestjs/bullmq` and `@nestjs/bull-shared` at 11.0.5 and `ioredis` at 5.11.1. In the container, `npm ls @nestjs/bullmq ioredis` resolves 11.0.5 and 5.11.1 and exits 0.
  - Jest configs checked (`package.json` `jest` key, `test/jest-e2e.json`, `tsconfig*.json`): no `transformIgnorePatterns` or `allowJs`. The `^.+\\.(t|j)s$` → ts-jest transform comes from the initial project scaffold, and the e2e `astTransformers` is the Swagger plugin from SI-03.15. Neither is an ESM workaround.
  - Out of scope, already there before this SI: `npm ls --all` lists `chokidar@4.0.3 invalid: "^3.3.0"` required by `nunjucks` under `@nestjs-modules/mailer`. It has nothing to do with the queue and does not break `npm ls` of the queue packages.

## Final verification (2026-12-08, re-run after SI-03.16)

- `npm test`: 391 passing (48 suites)
- `npm run test:e2e`: 92 passing (9 suites)
- `npx tsc --noEmit`: clean
- `npm run lint`: 0 errors (1 pre-existing warning in `auth.service.integration-spec.ts`)
- `npm run build`: emits `dist/main.js` and `dist/worker.js` (and `dist/openapi-export.js`)
- Migration `CreateVideos1796726631537` applied; Compose `redis`, `storage`, `video-worker` running, `storage-init` exited 0.

## Manual evidence (2026-12-08, real stack)

Run against the local Compose stack (this machine publishes the ports through a local, untracked `compose.override.yaml`: API 23000, storage 23090, Mailpit 23080; inside Compose the services use the default ports). Every call below went over HTTP from the host, the way a browser would; the video bytes went straight to the storage through the presigned part URLs and never through the API.

**Stack from zero.** `docker compose down -v` → `docker compose up -d --build`: `db`, `mailpit`, `redis`, `storage` healthy, `storage-init` `Exited (0)` (buckets `streamtube-videos` and `streamtube-videos-test` created, CORS set), `nestjs-api` and `video-worker` up. `npm run migration:run` applied `CreateUsersAndChannels`, `CreateAuthTokens` and `CreateVideos`. Worker log: `[VideoWorker] Connected to Redis redis:6379 (prefix "bull"); consuming "video-processing" (concurrency 1) and "video-maintenance"`.

**Happy path, real MP4** (`ffmpeg testsrc` + sine, 6 s, 1280x720, H.264/AAC, 145463 bytes):
- register (201) → confirmation link from Mailpit (204) → login.
- `POST /videos` `{title: "  Vídeo manual  ", sizeBytes: 145463, contentType: "video/mp4"}` → 201 `{publicId: "n9OtMwcFRRI", title: "Vídeo manual", status: "draft", partSizeBytes: 67108864, partCount: 1}`.
- `POST …/upload/part-urls` → presigned PUT on the storage → ETag; `GET …/upload/parts` lists the part with its ETag and size.
- `POST …/upload/complete` → 202 `{status: "processing"}`; the worker took it to `ready` in about 1 s.
- `GET /videos/n9OtMwcFRRI` (no token) → 200 with `durationSeconds 6`, `1280x720`, `h264`/`aac`, `containerFormat "mov,mp4,m4a,3gp,3g2,mj2"`.
- `thumbnailUrl` → 200 `image/jpeg`, a 1280x720 JPEG.
- `streamUrl` with `Range: bytes=0-1023` → `206 Partial Content`, `Content-Range: bytes 0-1023/145463`, `Content-Type: video/mp4`.
- `downloadUrl` → 200, `Content-Disposition: attachment; filename="n9OtMwcFRRI.mp4"`, body byte-identical to the original (`cmp`).
- Row: `status ready`, `source_key videos/{id}/source`, `thumbnail_key videos/{id}/thumbnail.jpg`, metadata filled, `failure_reason` null.

**Happy path, real WebM** (VP9, no audio, 4 s, 640x360, 81626 bytes): same flow, `ready` in about 1 s, `audioCodec null`, `containerFormat "matroska,webm"`, stream 206 and download with `Content-Type: video/webm`, download byte-identical.

**Size limit.** `POST /videos` with `sizeBytes: 10737418241` (10 GiB + 1) → `422 UPLOAD_TOO_LARGE`, no row written.

**10 GiB upload, sparse file** (`truncate -s 10G`, 0 KiB on disk; run once, after checking the disk had room for the 10 GiB object (26 GB free)):
- `POST /videos` with `sizeBytes: 10737418240` → 201, `partCount 160` (64 MiB parts).
- Part URLs in two batches (100 + 60); the 160 parts were PUT straight to the storage in 30 s.
- During the upload the API kept answering `GET /` in about 1 ms, and the `nestjs-api` container memory stayed flat (698 → 728 MiB, dev watcher included): the API never holds the bytes.
- `GET …/upload/parts`: 160 parts, 10737418240 bytes. `complete` → 202 `processing`.
- The worker ran `ffprobe` on the presigned GET, failed 3 times (attempts with backoff) and marked the video `failed / PROCESSING_FAILED` (an all-zero file is not a video); `GET /videos/6vseq5rh_YM` → 404.
- Clean-up: the 10 GiB source object was deleted from the bucket (`mcli rm`) and the sparse file removed; the storage volume went back to a few hundred KiB.
