---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-07T17:10:50-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-08T08:03:17-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-07T18:37:38-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-07T18:37:38-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-07T18:37:38-03:00"
  docs/phases/phase-02-auth-frontend/context.md: "2026-12-07T18:37:38-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-07T17:10:50-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** _Not specified._

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** _No subprojects are named in this phase's section._

**Deferred subprojects:** _None._

**Sequencing notes:** > Depende de: Fase 01, Fase 02

**Neighbors (for boundary detection only):**

- **Phase 02:** Fluxo completo de criação de conta, confirmação por e-mail, login, logout e recuperação de senha.
- **Phase 04:** Edição das informações do vídeo, fluxo de rascunho e publicação, painel de administração do canal e página pública.

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | phase | Backend | Queue Technology for Background Processing | decided | A (BullMQ + Redis via @nestjs/bullmq) | @nestjs/bullmq@11.0.5, bullmq@^6, ioredis@^5 |
|     └─ Last revision: 2026-12-08 — Libraries line revised to `@nestjs/bullmq@11.0.5` (pinned exactly), `bullmq@^6… | | | | | | |
| phase-03-videos/TD-02 | phase | Backend | Object Storage Server Image (local S3-compatible) | decided | A (Pigsty-maintained MinIO fork, fixed tag) | — |
|     └─ Last revision: 2026-12-07 — Image confirmed as `pgsty/silo:RELEASE.2026-12-07T07-00-00Z`, the fork's… | | | | | | |
| phase-03-videos/TD-03 | phase | Backend | S3 Client Library | decided | A (AWS SDK v3 client-s3 + s3-request-presigner) | @aws-sdk/client-s3@^3.1186.0, @aws-sdk/s3-request-presigner@^3.1186.0 |
| phase-03-videos/TD-04 | phase | Backend | Presigning Endpoint — Internal vs Public Storage Host | decided | A (two S3 clients: internal + public) | — |
| phase-03-videos/TD-05 | phase | Backend | Bucket and Object Key Layout | decided | A (one private bucket, `videos/{videoId}/...` keys) | — |
|     └─ Last revision: 2026-12-07 — The `videos` row stores the storage keys: a non-null `source_key`, set at… | | | | | | |
| phase-03-videos/TD-06 | phase | Backend | Bucket Provisioning and CORS Configuration | decided | A (one-shot Compose init service with `mcli`) | — |
| phase-03-videos/TD-07 | phase | Cross-layer | Upload Protocol for Files up to 10 GB | decided | A (presigned multipart, direct to storage) | — |
| phase-03-videos/TD-08 | phase | Cross-layer | Multipart Part Size, Upload Size Limit and Part-URL Presign… | decided | A (fixed 64 MiB parts; batched on-demand part URLs) | — |
| phase-03-videos/TD-09 | phase | Backend | Cleanup of Abandoned Multipart Uploads and Stale Drafts | decided | A (hourly BullMQ sweeper + storage expiry backstop) | — |
| phase-03-videos/TD-10 | phase | Cross-layer | Video Status Lifecycle and Draft Pre-registration | decided | A (`draft → processing → ready \| failed`) | — |
|     └─ Last revision: 2026-12-07 — The draft row gets a required `title`. It is sent in the `POST /videos`… | | | | | | |
| phase-03-videos/TD-11 | phase | Backend | Processing Failure Handling — Retries, Idempotency and Lost… | decided | A (BullMQ-native semantics + periodic reconciliation) | — |
| phase-03-videos/TD-12 | phase | Backend | Video Worker Runtime Topology | decided | A (separate `video-worker` Compose service, same image) | — |
| phase-03-videos/TD-13 | phase | Backend | Media Tooling — Metadata Extraction and Thumbnail Generation | decided | A (spawn system `ffprobe`/`ffmpeg`) | — |
| phase-03-videos/TD-14 | phase | Backend | How the Worker Reads the Source Object | decided | A (presigned GET URL as ffprobe/ffmpeg input) | — |
|     └─ Last revision: 2026-12-07 — Worker read-URL TTL made env-configurable as `WORKER_SOURCE_URL_TTL_SECONDS`… | | | | | | |
| phase-03-videos/TD-15 | phase | Cross-layer | Accepted Input Formats and Playback Compatibility | decided | A (browser-playable allowlist, ffprobe-validated) | — |
|     └─ Last revision: 2026-12-07 — Fixed `container_format` → Content-Type mapping, kept as one pure function… | | | | | | |
| phase-03-videos/TD-16 | phase | Cross-layer | Unique Public Video Identifier (URL Strategy) | decided | B (11-char base64url `public_id`, unique index) | — |
| phase-03-videos/TD-17 | phase | Cross-layer | Streaming and Download Delivery | decided | A (presigned GET URLs; storage serves Range/206) | — |
|     └─ Last revision: 2026-12-07 — `streamUrl` and `downloadUrl` are presigned with `ResponseContentType` set… | | | | | | |
| phase-03-videos/TD-18 | phase | Backend | Test Infrastructure for Storage, Queue and Media Processing | decided | A (real Compose infra, isolated bucket + BullMQ prefix) | — |
|     └─ Last revision: 2026-12-07 — e2e and integration tests run inside the `nestjs-api` container, so the test… | | | | | | |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase, related_phases: [3])

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-02, phase-03-videos/TD-03, phase-03-videos/TD-05, phase-03-videos/TD-06, phase-03-videos/TD-18 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-12, phase-03-videos/TD-18 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-04, phase-03-videos/TD-06, phase-03-videos/TD-07, phase-03-videos/TD-08, phase-03-videos/TD-09 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-09, phase-03-videos/TD-10 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-10, phase-03-videos/TD-11, phase-03-videos/TD-12, phase-03-videos/TD-13, phase-03-videos/TD-14, phase-03-videos/TD-15, phase-03-videos/TD-18 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-12, phase-03-videos/TD-13, phase-03-videos/TD-14, phase-03-videos/TD-18 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-16 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-04, phase-03-videos/TD-15, phase-03-videos/TD-17 |
| Download do vídeo pelo usuário | phase-03-videos/TD-04, phase-03-videos/TD-17 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** It has the richest built-in support for what TD-09/TD-11 need (deterministic `jobId`, attempts/backoff, stalled recovery, job schedulers) behind an official Nest module that is confirmed compatible with Nest 11. Redis is a small, well-understood addition to Compose. Pin `@nestjs/bullmq@^12.0.2` + `bullmq@^6`. Pin Redis to a **fixed tag**, e.g. `redis:8.12.1` (GA on Docker Hub, 2026-12-05; no `latest`), started with `--maxmemory-policy noeviction --appendonly yes`. B is the credible "no new service" alternative, but it is too new to bet the phase on.
**Libraries:** @nestjs/bullmq@11.0.5, bullmq@^6, ioredis@^5

**Revisions:**
- 2026-12-07 — Libraries line filled with `@nestjs/bullmq@^12.0.2, bullmq@^6`, the versions pinned in the Recommendation; the Redis image tag stays in the prose as infrastructure (IC-1). Rationale: Libraries line omitted when the decision was recorded.
- 2026-12-08 — Libraries line revised to `@nestjs/bullmq@11.0.5` (pinned exactly), `bullmq@^6`, `ioredis@^5`; Option A (BullMQ + Redis) unchanged. Rationale: `@nestjs/bullmq` 12.x and `@nestjs/bull-shared` 12.x are pure ESM and break the project's CommonJS Jest setup; 11.0.5 is the last CommonJS line (peers `@nestjs/core` ^10 || ^11, `bullmq` ^3 … ^6) and the version Context7 documents. `ioredis` is an optional peer of `bullmq` 6 and must be installed, or no queue connects (found while implementing SI-03.5).

### phase-03-videos/TD-02

**Recommendation:** Pinned to `pgsty/silo:RELEASE.2026-12-07T07-00-00Z`. It is the same Pigsty fork the user chose, under its current name. Pinning `pgsty/minio:RELEASE.2026-08-04T00-00-00Z` (the last tag under the old name) would **lack per-bucket CORS**, which TD-06 depends on, and miss the Aug–Dec 2026 security releases.
**Libraries:** —

**Revisions:**
- 2026-12-07 — Image confirmed as `pgsty/silo:RELEASE.2026-12-07T07-00-00Z`, the fork's current name (`pgsty/minio` stopped at `RELEASE.2026-08-04T00-00-00Z` and lacks per-bucket CORS). Rationale: confirmed by the user when deciding TD-06 Option A, which needs per-bucket CORS (SILO ≥ `RELEASE.2026-09-03T13-18-01Z`).

### phase-03-videos/TD-03

**Recommendation:** It is the reference client for the production target, presigns every multipart command, and its two MinIO-specific settings are well documented. B's only advantage (a terser API) is outweighed by its uncertain maintenance.
**Libraries:** @aws-sdk/client-s3@^3.1186.0, @aws-sdk/s3-request-presigner@^3.1186.0

### phase-03-videos/TD-04

**Recommendation:** It is the only option that keeps the Compose service-name rule, survives port overrides, and keeps bytes off the API. Canonical env keys (Joi schema + `compose.yaml` + `.env.example` must agree): `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`.
**Libraries:** —

### phase-03-videos/TD-05

**Recommendation:** Keying by the internal video UUID makes collisions impossible by construction and keeps each video self-contained. Fully private access avoids pre-empting Phase 04's visibility rules. A public thumbnail prefix can be added later if listing performance demands it. Only the original file is stored (no renditions, see TD-15), which keeps storage at ~1× the uploaded size.
**Libraries:** —

**Revisions:**
- 2026-12-07 — The `videos` row stores the storage keys: a non-null `source_key`, set at initiate (TD-10) to `videos/{videoId}/source`, and a nullable `thumbnail_key`, set by the worker to `videos/{videoId}/thumbnail.jpg` when it writes the thumbnail (TD-13). The key layout is unchanged. Rationale: the challenge's persistence section requires the file's and the thumbnail's storage keys on the table. `thumbnail_key` is nullable because the thumbnail doesn't exist until processing finishes.

### phase-03-videos/TD-06

**Recommendation:** It keeps admin operations out of the app and expresses CORS in the same per-bucket form AWS S3 uses. It runs idempotently with every `docker compose up`, which satisfies the acceptance criterion that new infra comes up with the backend. Fall back to C only if TD-02's image stays on `pgsty/minio`. The init service also creates the test bucket used by TD-18.
**Libraries:** —

### phase-03-videos/TD-07

**Recommendation:** It is the only option that keeps the API out of the data path *and* supports resume, both explicit requirements. The extra endpoints are thin, and the architecture diagram already draws Frontend → Object Storage. The `uploadId` is never trusted from the client: it is looked up from the video row owned by the authenticated user (existing JWT guard, phase-02-auth/TD-02).
**Libraries:** —

### phase-03-videos/TD-08

**Recommendation:** Fixed 64 MiB parts with batched ~1 h URLs keep the contract trivial for both sides and keep resume cheap. **Size limit:** max **10 GiB = 10,737,418,240 bytes**, declared at initiate (reject above). Enforced at Complete via `HeadObject.ContentLength == declared size ≤ limit`. On mismatch: delete the object and fail the upload, because presigned part URLs cannot bound bytes on their own. Part size, max size and URL TTL are env-configurable (`UPLOAD_PART_SIZE_BYTES`, `UPLOAD_MAX_SIZE_BYTES`, `UPLOAD_PART_URL_TTL_SECONDS`).
**Libraries:** —

### phase-03-videos/TD-09

**Recommendation:** With storage-side expiry kept as a backstop. Set SILO's `MINIO_API_STALE_UPLOADS_EXPIRY` **longer** than the app TTL (e.g. 48 h vs 24 h) so the sweeper always runs first and records the DB state. Marking `failed` rather than deleting keeps an auditable trail; deleting failed drafts is a Phase 04 management feature.
**Libraries:** —

### phase-03-videos/TD-10

**Recommendation:** It follows the capability and the challenge vocabulary with the least schema. The naming overlap is contained by one rule recorded here: **Phase 04 publication is a separate column, not new enum values.** Transitions are performed with conditional updates (`… WHERE status = <expected>`) so concurrent or repeated events are idempotent (TD-11). The draft row (with its public ID, TD-16) is created in the initiate request, before any byte is uploaded.
**Libraries:** —

**Revisions:**
- 2026-12-07 — The draft row gets a required `title`. It is sent in the `POST /videos` (initiate) body, trimmed, then validated to 1–100 characters (class-validator, phase-02-auth/TD-06; empty after trim → 400), and stored in a non-null `title` column (`varchar(100)`) on `videos`. Rationale: the challenge's persistence section requires a title column, and the draft is created at initiate, so the title has to arrive in that request.

### phase-03-videos/TD-11

**Recommendation:** BullMQ already provides dedup, retries, unrecoverable errors and stall recovery. Combined with deterministic output keys and conditional transitions it makes processing idempotent, and a single reconciliation sweep closes the commit → enqueue gap without an outbox. Spawning ffmpeg as a child process (TD-13) keeps the worker's event loop free, so lock renewal does not stall during long jobs (BullMQ docs: stalls come from a blocked event loop).
**Libraries:** —

### phase-03-videos/TD-12

**Recommendation:** It is the diagram's topology at the lowest cost: the same codebase and image, a different entrypoint, a Nest application context (available in v11) instead of an HTTP server. Installing ffmpeg in the shared dev image resolves "where must ffprobe/ffmpeg exist" for both the worker and the integration tests. Worker concurrency is env-configurable (default 1).
**Libraries:** —

### phase-03-videos/TD-13

**Recommendation:** Two well-defined commands do not justify a wrapper, especially the archived one. A small typed adapter (`MediaProbe`/`ThumbnailRenderer`) over `spawn` keeps the worker testable and the event loop free. **Thumbnail frame policy:** frame at 10 % of the duration (falling back to the first frame for very short videos), scaled to 1280 px wide, aspect preserved, JPEG.
**Libraries:** —

### phase-03-videos/TD-14

**Recommendation:** It is the only option whose cost does not grow with the 10 GB worst case, and Range support covers the `moov`-at-end layout. B is the fallback if a codec/container proves unreliable over HTTP during implementation.
**Libraries:** —

**Revisions:**
- 2026-12-07 — Worker read-URL TTL made env-configurable as `WORKER_SOURCE_URL_TTL_SECONDS` (default 900 = 15 min), separate from the stream/download TTL. The URL is signed again on every attempt (TD-11), and the ffprobe/ffmpeg process timeout must stay below the TTL, because ffmpeg makes several Range requests during the run and each must start before expiry (AMB-4). Rationale: Own env, 15 min/attempt.

### phase-03-videos/TD-15

**Recommendation:** It keeps the promise that `ready` means playable without adding transcoding to a phase that does not ask for it. Transcoding/adaptive streaming (C, or HLS in TD-17) is recorded as a **future enhancement**, not part of Phase 03.
**Libraries:** —

**Revisions:**
- 2026-12-07 — The `POST /videos` (initiate) body carries a required `contentType` string next to `sizeBytes`. Missing or not a string → 400 `VALIDATION_ERROR` (class-validator, phase-02-auth/TD-06). Any value other than exactly `video/mp4`, `video/quicktime` or `video/webm` → 422 `UNSUPPORTED_FORMAT`, checked in the service before `CreateMultipartUpload`, and no row is created. The value is not stored: the worker's ffprobe check stays the source of truth, and delivery derives the Content-Type from `container_format`. Rationale: the Decision already says initiate accepts only these three types, but the phase plan sent only `sizeBytes`, so nothing actually ran the initiate check.
- 2026-12-07 — Fixed `container_format` → Content-Type mapping, kept as one pure function in the videos module: a `format_name` in the `mov,mp4,…` family (`mov,mp4,m4a,3gp,3g2,mj2`) → `video/mp4`; `matroska,webm` → `video/webm`. ffprobe reports the same `format_name` for MP4 and QuickTime files, so both are served as `video/mp4`, which browsers play for both. Only these two families can reach `ready` (worker allowlist above), so any other value is a bug and the function throws. `container_format` keeps the raw ffprobe `format_name`; no new column. Delivery applies the result as `ResponseContentType` on the presigned `streamUrl`/`downloadUrl` (TD-17). Rationale: ffprobe cannot tell MP4 from MOV, and `video/mp4` plays for both (AMB-6).

### phase-03-videos/TD-16

**Recommendation:** It delivers the short, non-guessable URL the plan asks for. The unique index provides the "sem conflito" guarantee at the database level rather than relying on probability. No new dependency is needed.
**Libraries:** —

### phase-03-videos/TD-17

**Recommendation:** It satisfies "sem necessidade de download completo" with the storage's native Range support, keeps the API out of the byte path in both directions (consistent with TD-07), and follows the diagram. Returning URLs in JSON (rather than `302` redirects) fits the frontend's BFF/RSC model: the server component fetches the video and renders `<video src={streamUrl}>`. HLS (C) is a future enhancement together with transcoding.
**Libraries:** —

**Revisions:**
- 2026-12-07 — One TTL for `streamUrl`, `downloadUrl` and `thumbnailUrl`: `STREAM_URL_TTL_SECONDS`, default 21600 (6 h), env-configurable like TD-08's. On expiry the client fetches `GET /videos/:publicId` again for fresh URLs and resumes playback at `currentTime` (a `<video>` error / 403 on a Range request triggers it). A download already in progress is unaffected, because S3 checks the signature when the GET starts (AMB-4). Rationale: 6 h, client refetches.
- 2026-12-07 — `streamUrl` and `downloadUrl` are presigned with `ResponseContentType` set from TD-15's `container_format` → Content-Type mapping (`video/mp4` or `video/webm`); `downloadUrl` keeps `ResponseContentDisposition: attachment`. Rationale: the storage object carries no reliable Content-Type, so the API sets it per URL (AMB-6).

### phase-03-videos/TD-18

**Recommendation:** It is the only option that tests what actually breaks in this phase, and it extends the policy the team already applies to PostgreSQL. Bucket and queue-prefix isolation keep tests and the dev worker from interfering. Updating the testing guide's object-storage strategy is flagged as a separate follow-up task.
**Libraries:** —

**Revisions:**
- 2026-12-07 — e2e and integration tests run inside the `nestjs-api` container, so the test env sets `S3_PUBLIC_ENDPOINT` to the internal storage host (`http://storage:9000`, same as `S3_ENDPOINT`). The scripted multipart client then reaches every presigned PUT/GET URL from inside Compose. Both TD-04 clients are still wired and used in tests. A unit test checks that browser-facing presigned URLs carry the configured `S3_PUBLIC_ENDPOINT` host. The worker's source-read URL is already signed with the internal client (TD-04, TD-14), so nothing changes there (AMB-5). Rationale: Test env public=internal, keeps tests in the container.

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** Option A (@nestjs/config) — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem: the factory function can be imported as a plain function by `data-source.ts` while also serving as a DI injection token inside NestJS. Building a custom module recreates solved functionality; third-party packages carry maintenance risk.

**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Option A (Joi) — First-class integration with `@nestjs/config` via `validationSchema`, requiring zero custom wiring. Handles string-to-number coercion natively. Using a different tool for env validation vs. request validation is reasonable — env config is validated once at startup, DTOs are validated per-request. Zod is elegant but adds a third validation paradigm to the project.

**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Option B (Namespaced/grouped with registerAs) — The project roadmap explicitly calls for auth, email, and storage in upcoming phases. Namespaced configs provide clear file boundaries per domain, typed injection via `ConfigType<typeof databaseConfig>`, and natural scalability. The `registerAs()` factory is dual-purpose: DI token inside NestJS and plain importable function for `data-source.ts`. Initial files for Phase 01: `src/config/database.config.ts`, `src/config/app.config.ts`.

**Libraries:** —

### phase-01-configuracao-base/TD-04

**Recommendation:** Option A (Shared registerAs factory) — Natural outcome of choosing `@nestjs/config` with `registerAs`. The factory is already callable by design. `data-source.ts` imports it, calls `dotenv.config()`, then calls the factory. Zero duplication, minimal code, no extra abstraction.

**Libraries:** `dotenv` (transitive via `@nestjs/config`)

### phase-02-auth/TD-01

**Recommendation:** Argon2id — For a greenfield project in 2026, Argon2id is the OWASP-recommended choice. The native build dependency is a one-time Docker setup cost. The project has no legacy constraints favoring bcrypt. OWASP minimum: 19MiB memory, 2 iterations.

**Libraries:** `argon2@^0.41.x`

### phase-02-auth/TD-02

**Recommendation:** Option A (@nestjs/passport) — The project plan includes only email/password auth for now, but the plugin architecture costs little and future phases may add social login. Aligns with official NestJS docs, making onboarding and maintenance easier.

**Note:** Decision deliberately diverged from the Recommendation during implementation — custom guards were preferred over `@nestjs/passport` to keep the dependency surface smaller; social login is not on the near-term roadmap, so the plugin-architecture benefit did not justify the extra abstraction layer.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-03

**Recommendation:** Option A (Refresh Token Rotation) — Provides the strongest security model with automatic theft detection. The DB write overhead is acceptable for a video platform (auth refresh is infrequent vs. video operations). PostgreSQL is already in the stack, so no new infrastructure needed. Race conditions can be mitigated with a short grace period for the old token.

**Libraries:** —

### phase-02-auth/TD-04

**Recommendation:** Option B (Random Opaque Tokens in DB) — Revocability is important: when a user requests a new password reset, previous tokens should be invalidated. The DB table is trivial to implement, and the tokens table can also serve future needs (e.g., API keys). Keeps email tokens decoupled from the JWT auth system.

**Libraries:** —

### phase-02-auth/TD-05

**Recommendation:** Option A (@nestjs-modules/mailer) — Best NestJS integration with minimal boilerplate. Supports SMTP (matching the architecture diagram), works with MailHog/Mailpit for local development without external dependencies, and scales to any SMTP provider in production. Template engine support (Handlebars) simplifies email formatting. No vendor lock-in.

**Libraries:** `@nestjs-modules/mailer@^2.x`, `handlebars@^4.x`

### phase-02-auth/TD-06

**Recommendation:** Option A (class-validator + class-transformer) — This is a backend-only project (no shared schemas with frontend), so Zod's single-source-of-truth advantage is less impactful. class-validator is the documented NestJS approach, and the project already uses decorators extensively (TypeORM entities, NestJS DI). Fewer integration surprises with NestJS 11.

**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Option A (Custom Domain Exception Filter) — Provides machine-readable error codes that the Next.js frontend can switch on, without the overhead of RFC 9457's URI-based type system. The project is single-consumer (first-party frontend), so a simple `{ statusCode, error, message }` format with domain codes balances clarity and simplicity. The custom filter cost is low — two small files.

**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** Option A (@nestjs/throttler) — Native NestJS integration is decisive: the guard system allows scoping rate limiting to `AuthModule` only via module-level `APP_GUARD`, with `@SkipThrottle()` for exemptions. The project is single-instance with no distributed requirements, so in-memory storage is sufficient. Using express-rate-limit would bypass NestJS's DI and guard lifecycle for no clear benefit.

**Libraries:** `@nestjs/throttler@^6.x`

### phase-02-auth/TD-09

**Recommendation:** Option B (Opaque) — Since DB lookup is mandatory (TD-03), JWT signature adds no security value. Opaque tokens are shorter, leak no data, and are simpler to generate.

**Note:** Decision deliberately diverged from the Recommendation — JWT was kept to reuse the access-token signing/verification infrastructure (`@nestjs/jwt`), trading token size and base64-readability for a single token format across the codebase.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-10

**Recommendation:** Option A — The platform is a video sharing service with URL-based channel handles. A strict `[a-z0-9_]` allowlist is the simplest and most portable choice: no extra dependencies, no edge cases around hyphen positioning, and the `user_<random>` fallback provides a valid handle even for extreme email prefixes. Hyphens can always be added in a future iteration if user feedback justifies it.

**Libraries:** —

### phase-02-auth-frontend/TD-01

**Recommendation:** Three reasons. (1) **Architectural fit.** The strict-BFF model in `next-frontend-config-base/TD-03` already nominates the Route Handler as the only NestJS caller; cookie-based sessions are the natural match, and Auth.js's framework adds layers between the BFF and the cookie that buy nothing because the backend is the auth authority — Auth.js's value (DB adapters, OAuth providers, magic-link, `getServerSession` helpers) is mostly unused in this configuration. (2) **Smaller blast radius.** A ~50-LOC session helper is grep-friendly, debuggable, and test-friendly via the existing MSW+BFF integration test pattern; a misconfigured Auth.js callback is a longer fault-isolation loop. (3) **Compatibility with Next.js 16 / React 19.** Built-in `next/headers` `cookies()` is the canonical primitive both runtimes already use; Auth.js v5 versions track Next.js majors with a lag, adding compatibility risk that Option A does not have. Option C is rejected as unsafe (`localStorage` for refresh tokens) and architecturally regressive (loses RSC personalization).
**Libraries:** —

### phase-02-auth-frontend/TD-02

**Recommendation:** Three reasons. (1) **Defense in depth on the cookie content** — `httpOnly` blocks JS, encryption blocks accidental log/proxy inspection; the marginal cost is one ~3KB dep. (2) **Single cookie to manage** simplifies logout (one `session.destroy()` call) and avoids the orphan-cookie failure mode of Option A. (3) **Room to carry minimal user metadata** (`userId`, `email`, `channelSlug`) lets `app/layout.tsx` RSC render the authenticated chrome (avatar, channel name) without a per-render `/auth/me` round-trip — Phase 04+ gains compound here. Option A is a viable downgrade if the team rejects `iron-session` for any reason; the migration A→B (or B→A) is a one-Route-Handler refactor with no test changes downstream because the BFF interface is unchanged. Option C is rejected: it solves a problem (server-side revocation) the project does not have at the cost of infrastructure the project does not own.
**Libraries:** iron-session

### phase-02-auth-frontend/TD-03

**Recommendation:** The single-flight detail is non-trivial and goes in the helper from day one — tested by MSW with a "two concurrent intercepted upstream calls; one refresh expected" assertion. Option B's client-driven pattern is rejected because it doesn't replace Option A (RSC still needs server-side refresh) — adopting B means doing both. Option C's pre-emptive timer is rejected because the failure modes (multiple tabs, sleep/wake) outweigh the latency saving and force a `"use client"` shell near the root.
**Libraries:** —

### phase-02-auth-frontend/TD-04

**Recommendation:** Three reasons. (1) **Decoupled from TD-05** — works with Route Handlers OR Server Actions; the form code does not change if TD-05 is revisited later. (2) **Aligned with shadcn's canonical form primitive** — the project already commits to `radix-nova` shadcn (`components.json`); `npx shadcn@latest add form` produces react-hook-form wrappers; choosing react-hook-form means using the supported primitive instead of hand-rolling around it. (3) **Zod-first developer ergonomics match the rest of the FE foundation** — `next-frontend-config-base/TD-01` chose Zod 4 for env; the same schemas-as-source-of-truth pattern carries to forms with zero new validator paradigm. Option B is rejected for impedance with shadcn's primitive and for over-investing in progressive-enhancement that the strict-BFF model does not require. Option C is rejected for the per-field boilerplate and the loss of client-side feedback on a project that values quick, type-safe form iteration.
**Libraries:** react-hook-form, @hookform/resolvers

### phase-02-auth-frontend/TD-05

**Recommendation:** Three reasons. (1) **Strict-BFF alignment.** `next-frontend-config-base/TD-03` named Route Handlers as the BFF surface; Option A keeps every mutation visible under `app/api/**`. (2) **Test scaffold already exists** — `next-frontend/CLAUDE.md` § Testing and `next-frontend-msw-foundation` were authored for Route-Handlers-as-functions; Option A reuses them with zero invention. (3) **Single mutation surface** — Phase 02 sets the precedent for Phases 03–07; uniformity beats per-mutation idiom-picking when the cost of inconsistency compounds (Option C). Option B has real ergonomic appeal for the simplest forms but fragments the BFF surface and forces test-pattern reinvention; if the team later wants progressive enhancement for specific forms, the migration A→B is per-form and doesn't require touching unrelated routes — A is the safer default and the cheaper baseline.
**Libraries:** —

### phase-02-auth-frontend/TD-06

**Recommendation:** Two reinforcing reasons. (1) **No first-render flicker, no round-trip** — the session is delivered in the same response as the page HTML; the Client Provider hydrates with the correct initial state; users never see "Login" briefly turn into their avatar. (2) **No new BFF endpoint** — the cookie is the source of truth, RSC reads it, the Provider broadcasts it; the BFF surface stays minimal. The `router.refresh()` requirement after mid-session mutations is a small price (one line in the relevant mutation handler) for the structural benefits. Option B is rejected for the double-read-and-flicker; Option C is dominated by Option B and rejected.
**Libraries:** —

### phase-02-auth-frontend/TD-07

**Recommendation:** Three reasons. (1) **First-paint-correct** — the user sees the right outcome on the first paint, no skeleton, no flicker. (2) **Single integration pattern across both flows** — confirmation is RSC-only; reset is RSC + Client form (TD-04, TD-05 patterns reused) — both share the "RSC owns the token, Client Component owns the input" split. (3) **Email-prefetch behavior** is solved at the backend's idempotent-confirmation level (a small note for `/plan-build` to confirm; not a separate TD). Option B's Route-Handler-as-link-target adds redirects for no clean gain. Option C is dominated.
**Libraries:** —

### openapi-docs-nestjs/TD-01

**Recommendation:** é a única opção que preserva as decisões anteriores (`class-validator` em TD-06 de phase-02-auth) sem re-platform; o CLI plugin com `classValidatorShim: true` aproveita os decoradores `class-validator` existentes para inferir schemas, mantendo o boilerplate baixo. Nestia tem mérito técnico real mas o custo de migração do stack de validação inviabiliza-a sem uma decisão upstream de supersede de TD-06. Manual authoring é descartado.
**Libraries:** @nestjs/swagger
**Revisions:**

- 2026-05-12 — Esclarece que o CLI plugin (`classValidatorShim: true`) cobre apenas inferência de schemas de DTOs a partir de `class-validator`; documentação de operações, respostas tipadas por status code, contratos de erro (alinhados ao envelope de phase-02-auth/TD-07) e exemplos exigem decoradores explícitos (`@ApiOperation`, `@ApiResponse`, `@ApiBody`, `@ApiParam`, `@ApiQuery`, `@ApiExtraModels`). _Rationale:_ openapi.json gerado pelo bootstrap atual está genérico — sem detalhes de parâmetros, schemas de retorno por status, nem contratos de erro — porque a base instalada se apoiou só na introspecção automática. Esta revisão fixa que enriquecimento via decoradores explícitos faz parte da Option A escolhida, não é trabalho fora do escopo do TD.

### openapi-docs-nestjs/TD-02

**Recommendation:** o custo marginal sobre Option A é apenas um npm script (~15 linhas) e o benefício é uma fundação correta para futura integração FE (codegen offline) sem perder a UI interativa que dev/QA usam. Option B sozinho pune a experiência de desenvolvimento em dev/local; Option A sozinho compromete o pipeline de codegen futuro. Combinar é dominante.
**Libraries:** —

### openapi-docs-nestjs/TD-03

**Recommendation:** alinha com a postura defensiva já estabelecida em phase 02 e não compromete consumidores legítimos (o `openapi.json` commitado em TD-02 cumpre o papel de "spec consultável fora da UI"). Re-abrir como Option A ou C é trivial no futuro se um caso de uso de API pública aparecer.
**Libraries:** —

## Inherited Conventions

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`. _(from phase 01)_
- Env variables are validated by a Joi schema in `src/config/env.validation.ts`, passed to `ConfigModule.forRoot({ validationSchema, validationOptions: { allowUnknown: true, abortEarly: false } })`. _(from phase 01)_
- Config is injected into modules via `ConfigType<typeof xxxConfig>` and `@Inject(xxxConfig.KEY)`; the same factory is importable as a plain function for non-DI contexts (e.g., TypeORM CLI). _(from phase 01)_
- `data-source.ts` loads `.env` via `import 'dotenv/config'` at the top, then imports `databaseConfig` and calls it as a plain function. _(from phase 01)_
- Database connection parameters (host, port, etc.) are sourced from a single `databaseConfig` factory — never duplicated between `AppModule` and `data-source.ts`. _(from phase 01)_
- `TypeOrmModule.forRootAsync` is used (not `forRoot`), with `imports: [ConfigModule]`, `inject: [databaseConfig.KEY]`, `useFactory` returning options including `autoLoadEntities: true`, `synchronize: false`. _(from phase 01)_

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de frontend | deferred | phase-01-configuracao-base | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| "Confirmação de conta via e-mail com link de ativação" | deferred | phase-02-auth-frontend | deferred_to_next_phase — UI landing screen de-scoped 2026-05-14; FE confirmation flow (TD-07) picked up by a future phase. BE side unchanged in `phase-02-auth`. |
| "Logout" | deferred | phase-02-auth-frontend | deferred_to_next_phase — logout button lives inside authenticated chrome (typically Phase 04). Phase 02 still implements POST `/api/auth/logout` (BFF route handler + `session.destroy()`) so the contract is ready when the chrome lands. |
| "Recuperação de senha (destination screen / set-new-password)" | deferred | phase-02-auth-frontend | deferred_to_next_phase — `/forgot-password` ships this phase sending the e-mail; the reset-password destination screen is absent from Figma → link destination remains a 404 until a later phase delivers the screen via `/screen-inventory` extension run. Documented as a known gap. |
| "Telas de cadastro, login, confirmação de conta e recuperação de senha" | deferred | phase-02-auth-frontend | a tela de confirmação da conta não será implementada nesta fase corrente, será adiada — the umbrella bullet's full coverage requires the confirmação and reset-password destination screens; both are deferred per Non-UI rows above. The 3 ship-this-phase telas (signup, login, forgot-password) are inventoried and covered by their own verbs; the umbrella bullet itself is deferred to the phase that lands the missing screens. |

## UI Inventory

_No screen inventory — UI↔API sync deferred. Run /screen-inventory 3 and then rerun /plan-context 3 to activate UI checks._

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

### nestjs-project

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, `select: false` |
| Service with branching + DB | Unit: branch logic (mock repo) + Integration: DB contract |
| Service with DB only (no branching) | Integration: DB contract |
| Service with configured lib (JWT, cache) | Unit: real lib with test config |
| Service with side-effect dep (email, storage) | Integration: real capture service (Mailpit) or local adapter |
| Module with configured imports | Unit: compilation test |
| Controller | E2E only — do NOT write unit tests |
| DTO | E2E: one validation wiring test per endpoint |
| Guard (delegates to service for business logic) | E2E + Unit if complex internal logic |
| Guard (simple, delegates to Passport) | E2E only |
| Strategy (Passport) | E2E via guard |
| Pipe (custom transformation/validation) | Unit |
| Interceptor (response transform, logging) | Unit and/or E2E |
| Exception Filter | Unit + E2E |
| Middleware | E2E |

_Source: `testing-guide-nestjs-project` Skill §3 (Feature Implementation Checklist). For artifact types this phase introduces that the checklist does not cover yet (queue processors, the standalone worker process, storage adapters), see `artifacts/future-types.md` in that Skill._

### next-frontend

_Deferred subproject in this phase — the decisions doc places no Frontend-scoped TD here (video UI lands in Phases 04/05). Testing requirements come from the `testing-guide-next-frontend` Skill when that UI is planned._
