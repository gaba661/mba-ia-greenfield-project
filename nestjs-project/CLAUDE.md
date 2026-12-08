# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **Redis:** `docker compose exec redis redis-cli ping` — expect `PONG`
- **Storage (SILO, S3-compatible):** `docker compose exec storage curl -fsS http://localhost:9000/minio/health/live` — expect exit code 0 (the `storage` service also reports `healthy` in `docker compose ps`)
- **Storage provisioning:** `docker compose ps -a storage-init` — expect `Exited (0)`; it is a one-shot service that creates the buckets (`S3_BUCKET`, `S3_TEST_BUCKET`) and their CORS on every `up`, idempotently

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

### Video worker

Video processing and the hourly sweep run **only** in the `video-worker` service — the API only enqueues jobs. Without it, uploaded videos stay in `processing` and abandoned drafts are never expired.

```bash
docker compose up -d video-worker      # starts it (and its dependencies)
docker compose logs -f video-worker    # expect: [VideoWorker] Connected to Redis ... consuming "video-processing" ... and "video-maintenance"
docker compose stop video-worker       # SIGTERM; closes the BullMQ workers (not restarted: `unless-stopped`)
```

The service has `restart: unless-stopped`: on a fresh clone it keeps restarting until `npm install` has created `node_modules`, then boots and consumes on its own (or immediately with `docker compose restart video-worker`).

On boot it registers the `video-maintenance-sweep` job scheduler (every hour, idempotent) under the `BULLMQ_PREFIX` of `.env`. Tests use their own prefix (`test`, set in `src/test/test-env.ts`), so a running `video-worker` never consumes test jobs.

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install
# video-worker exits until node_modules exists; it has `restart: unless-stopped`,
# so it starts consuming on its own after the install (Docker retries with a
# growing delay, up to ~1 min). To start it right away:
docker compose restart video-worker

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000` (image ships `ffmpeg`/`ffprobe` for video processing)
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `mailpit` — SMTP capture, ports `1025` (SMTP) and `8025` (web UI)
- `redis` — Redis 8 for the BullMQ queues, port `6379` (`noeviction`, AOF on)
- `storage` — SILO (MinIO fork, S3-compatible) object storage, ports `9000` (S3 API) and `9001` (console); root credentials are `S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY`; buckets are private (presigned URLs only)
- `storage-init` — one-shot `mcli` job (`docker/storage-init.sh`) that creates `S3_BUCKET` and `S3_TEST_BUCKET` and sets their CORS (`STORAGE_CORS_ALLOWED_ORIGINS`, default `http://localhost:3001`); `nestjs-api` waits for it to finish
- `video-worker` — the queue consumers: video processing (`video-processing`) and the hourly sweep (`video-maintenance`: expires abandoned drafts, reconciles videos stuck in `processing`). Same image and source volume as `nestjs-api`, own entrypoint (`src/worker.ts`, a Nest application context with **no HTTP server and no published port**), started with `npm run start:worker:dev` (watch mode, compiles to `dist-worker/` so it does not race `start:dev` over `dist/`). Waits for `db`, `redis` and `storage-init`

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Verify Redis and storage are ready, and that storage provisioning succeeded
docker compose exec redis redis-cli ping
docker compose exec storage curl -fsS http://localhost:9000/minio/health/live
docker compose ps -a storage-init

# Check container logs
docker compose logs nestjs-api
docker compose logs db
docker compose logs video-worker

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/ (dist/main.js = API, dist/worker.js = video worker)
npm run start:prod                       # Run compiled build
npm run start:worker                     # Run the compiled video worker (dist/worker.js)
npm run start:worker:dev                 # Video worker in watch mode (what the video-worker service runs)

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
docker compose exec redis redis-cli ping
docker compose ps -a storage-init
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database. They **must** be run with `--runInBand`:

```bash
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e   # already configured
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles: ["dotenv/config"]` — without this, `.env` is not loaded inside the Jest process. `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS.
- `src/test/test-env.ts` right after `dotenv/config` in `setupFiles` (both configs) — isolates tests from the dev stack: `S3_BUCKET` becomes `S3_TEST_BUCKET`, `BULLMQ_PREFIX` becomes `test`, `S3_PUBLIC_ENDPOINT` points at the internal `S3_ENDPOINT` (presigned URLs must be reachable from inside the container) and the upload part size drops to 5 MiB (the S3 minimum).
- `test/jest-e2e.json` runs the `@nestjs/swagger` CLI plugin as a ts-jest `astTransformers.before` (`test/swagger-plugin.transformer.js`, same options as `nest-cli.json`), so `/api/docs-json` in e2e has the real DTO schemas. Keep both option sets in sync.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.
- `maxWorkers: 1` (in both configs) — integration and e2e suites share one database, so plain `npm test` and `npm run test:e2e` must run suites one at a time (same effect as `--runInBand`).

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module

## Videos (Phase 03)

Upload, processing, unique URL, streaming and download. Decisions: `docs/decisions/technical-decisions-phase-03-videos.md`; plan and evidence: `docs/phases/phase-03-videos/`.

**Modules**
- `videos/` — `Video` entity (`videos` table, FK `channel_id` → `channels`, `ON DELETE CASCADE`), `VideosService` (reads and the conditional `transition(id, from, to, patch)`), `VideoUploadService` (multipart handshake), `VideoDeliveryService` (presigned playback URLs), `VideoProcessingProducer`, `VideosController`.
- `storage/` — `StorageService` over AWS SDK v3 with **two S3 clients**: the internal one (`S3_ENDPOINT`, e.g. `http://storage:9000`) does every call; the public one (`S3_PUBLIC_ENDPOINT`, the host the browser reaches) only signs URLs. `forcePathStyle`, checksums `WHEN_REQUIRED`.
- `queue/` — `BullModule.forRootAsync` (Redis `REDIS_HOST`/`REDIS_PORT`, key prefix `BULLMQ_PREFIX`); queue/job names and job options in `queue.constants.ts`. Versions: `@nestjs/bullmq` pinned to `11.0.5` (12.x is ESM-only and breaks the CommonJS Jest), `bullmq` `^6`, `ioredis` `^5` (optional peer of `bullmq` 6 that must be installed).
- `media/` — `ffprobe`/`ffmpeg` adapters (`MediaProbe`, `ThumbnailRenderer`, timeout `MEDIA_PROCESS_TIMEOUT_SECONDS`) and the playable-format allowlist (`playback-allowlist.ts`).
- `video-processing/` — consumers, loaded only by the worker (`WorkerModule`, `src/worker.ts`): `VideoProcessor` (`video-processing` queue, job `process`) and the hourly sweep (`video-maintenance` queue, job scheduler `video-maintenance-sweep`).

**Routes** (`/videos`; `:publicId` is the 11-char base64url id of the unique URL)
| Route | Auth | Result |
|---|---|---|
| `POST /videos` `{title, sizeBytes, contentType}` | owner (JWT) | 201 draft + `partSizeBytes`/`partCount`; opens the S3 multipart upload. `title` trimmed, 1–100; `contentType` exactly `video/mp4`, `video/quicktime` or `video/webm` (else 422 `UNSUPPORTED_FORMAT`); `sizeBytes` ≤ `UPLOAD_MAX_SIZE_BYTES` (10 GiB, else 422 `UPLOAD_TOO_LARGE`) |
| `POST /videos/:publicId/upload/part-urls` `{partNumbers}` | owner | 200 presigned PUT URLs (≤ 100 per call, TTL `UPLOAD_PART_URL_TTL_SECONDS`) |
| `GET /videos/:publicId/upload/parts` | owner | 200 parts already in storage (resume) |
| `POST /videos/:publicId/upload/complete` `{parts}` | owner | 202 `processing`; checks parts and real size, enqueues `process` |
| `DELETE /videos/:publicId/upload` | owner | 204; aborts the multipart, video → `failed` (`UPLOAD_ABORTED`) |
| `GET /videos/:publicId` | public | 200 only when `ready`: metadata + presigned `streamUrl`, `downloadUrl` (`attachment`), `thumbnailUrl` (TTL `STREAM_URL_TTL_SECONDS`); otherwise 404 |

Upload routes answer 404 `VIDEO_NOT_FOUND` to a non-owner (never 403) and 409 `VIDEO_NOT_IN_DRAFT` outside `draft`. Video bytes never pass through the API: the browser PUTs parts straight to the storage, and streaming/download are presigned GETs served by the storage (Range → 206).

**Lifecycle:** `draft` → `processing` → `ready` | `failed`, always through `VideosService.transition` (conditional update, so concurrent moves cannot both win). `failure_reason` (required when `failed`, DB check constraint): `UPLOAD_SIZE_MISMATCH`, `UPLOAD_EXPIRED`, `UPLOAD_ABORTED`, `UNSUPPORTED_FORMAT`, `PROCESSING_FAILED`. The worker reads the source through a presigned GET (`WORKER_SOURCE_URL_TTL_SECONDS`), runs `ffprobe`, checks the allowlist, renders a JPEG thumbnail (1280 px wide, frame at 10%) and stores duration, size, dimensions, codecs and container. Job: 3 attempts with backoff; an `UnrecoverableError` (format refused, stalled job) is final at once. The sweep (`UPLOAD_DRAFT_TTL_HOURS`, `VIDEO_RECONCILE_AFTER_MINUTES`) expires abandoned drafts and re-enqueues or fails videos stuck in `processing`.

**Storage keys:** `videos/{id}/source` (`source_key`, set at initiate) and `videos/{id}/thumbnail.jpg` (`thumbnail_key`, set by the worker).

**OpenAPI:** `npm run openapi:export` runs `nest build && node dist/openapi-export.js`, so the CLI plugin fills the DTO schemas, and writes `openapi.json`. The copy in `next-frontend/` is refreshed separately (`scripts/sync-openapi.sh`).

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
