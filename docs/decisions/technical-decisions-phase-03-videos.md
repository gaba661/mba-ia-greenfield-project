---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-07
scope_description: "Video upload (up to 10 GB, direct-to-storage multipart), background processing (queue + FFmpeg worker for metadata and thumbnail), unique video URLs, streaming and download — backend infrastructure and contracts."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — backend that receives every TD in this document: object storage + queue services in Compose, the upload handshake endpoints, the video entity and its status lifecycle, the separate video-worker process (ffprobe/ffmpeg), unique public IDs, and the streaming/download endpoints.
- `next-frontend/` — Frontend deferred: the upload screen, progress/resume UI and the video player are not part of this phase (video UI lands with Phases 04/05). No Frontend-scoped TD here. The `Cross-layer` TDs (TD-07, TD-08, TD-10, TD-15, TD-16, TD-17) fix the HTTP/browser contract the frontend will consume later. In this phase that contract is exercised by e2e tests and `api.http`.

> **Explicit defer — visibility.** A video in `ready` status is reachable by **anyone who has its unique URL** (unlisted-like behavior). Public/unlisted visibility and the draft → publish flow are **Phase 04** capabilities ("Visibilidade do vídeo…", "Fluxo de rascunho → publicação"). This document makes no visibility decision and must not be read as one.

> **Version notes (installed stack).** `@nestjs/core` 11.1.16, `@nestjs/common` 11.1.16, `typeorm` 0.3.28, `express` 5.2.1, dev image `node:25.6.0-slim` (Debian 12 *bookworm*). The latest NestJS on npm is 12.6.3, and Context7's NestJS docs (master) describe v12, not v11. v12 examples use ESM idioms (`import.meta.dirname`, `.js` import suffixes) and v12-only packages. The project compiles to CommonJS, so only v11-compatible APIs are referenced below (`NestFactory.createApplicationContext`, `@nestjs/bullmq` `BullModule`/`@Processor`/`WorkerHost`, all present in v11). **Mismatch flagged:** do not copy v12 snippets literally.

---

## TD-01: Queue Technology for Background Processing

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The architecture diagram leaves the message queue as "TBD". The API must hand off video processing (ffprobe + thumbnail) to a worker without blocking the request. The queue also hosts periodic maintenance jobs (TD-09 cleanup, TD-11 reconciliation). The choice adds (or avoids) one infrastructure service in Compose.

**Options:**

### Option A: BullMQ + Redis (`@nestjs/bullmq`)
- Redis-backed job queue with first-class NestJS integration (`BullModule.forRootAsync`, `registerQueue`, `@Processor` + `WorkerHost`). It includes retries/backoff, stalled-job recovery, deduplication by `jobId` and job schedulers (`upsertJobScheduler`).
- **Pros:** Most-used Node job queue. Official Nest wrapper. Every retry/idempotency primitive this phase needs is built in. `@nestjs/bullmq@12.0.2` declares peers `@nestjs/core ^10 || ^11 || ^12` and `bullmq ^3…^6`, so it is **confirmed compatible with the installed Nest 11**. The 11.0.x line caps `bullmq` at `^5`.
- **Cons:** Adds Redis to Compose. Redis **must** run with `maxmemory-policy noeviction`, otherwise BullMQ breaks when keys are evicted. AOF persistence is recommended so queued jobs survive restarts.

### Option B: BullMQ 6 with its PostgreSQL backend
- BullMQ 6 (released 2026-07) can run on PostgreSQL ≥ 13 via the optional `pg` peer (LISTEN/NOTIFY, explicit `runMigrations`). The same API runs on the Postgres 17 already in the stack.
- **Pros:** No new infrastructure. Same BullMQ programming model as A.
- **Cons:** Very new backend (5 months old). Fewer production references, and Nest-wrapper coverage of the Postgres backend is not documented. Queue polling/locking load lands on the primary DB. Schema migrations for queue tables must be run outside TypeORM's migration flow.

### Option C: pg-boss
- Postgres-native job queue (`SKIP LOCKED`), v12.41.
- **Pros:** No new infrastructure. Mature in its niche. Jobs can be enqueued inside the same DB transaction that creates the video (atomic hand-off).
- **Cons:** No official Nest module (hand-written provider + lifecycle). Smaller ecosystem. Requires Node ≥ 22.12 (fine for the dev image, but it narrows the runtime). Same DB-load concern as B.

### Option D: RabbitMQ (AMQP)
- Dedicated broker, consumed via `amqplib` or Nest microservices transport.
- **Pros:** Mature broker semantics (acks, DLX, routing).
- **Cons:** Heavier service. Delayed retries/scheduling need plugins or DLX tricks. Job state (progress, attempts) is not queryable like BullMQ's. Overkill for one job type.

**Recommendation:** **Option A (BullMQ + Redis)**. It has the richest built-in support for what TD-09/TD-11 need (deterministic `jobId`, attempts/backoff, stalled recovery, job schedulers) behind an official Nest module that is confirmed compatible with Nest 11. Redis is a small, well-understood addition to Compose. Pin `@nestjs/bullmq@^12.0.2` + `bullmq@^6`. Pin Redis to a **fixed tag**, e.g. `redis:8.12.1` (GA on Docker Hub, 2026-12-05; no `latest`), started with `--maxmemory-policy noeviction --appendonly yes`. B is the credible "no new service" alternative, but it is too new to bet the phase on.

**Decision:** **A (BullMQ + Redis via `@nestjs/bullmq`)**. User's choice: BullMQ is simpler to work with (the challenge does not mandate a specific queue). Redis image with a fixed tag.
**Libraries:** @nestjs/bullmq@11.0.5, bullmq@^6, ioredis@^5
**Revisions:**
- 2026-12-07 — Libraries line filled with `@nestjs/bullmq@^12.0.2, bullmq@^6`, the versions pinned in the Recommendation; the Redis image tag stays in the prose as infrastructure (IC-1). Rationale: Libraries line omitted when the decision was recorded.
- 2026-12-08 — Libraries line revised to `@nestjs/bullmq@11.0.5` (pinned exactly), `bullmq@^6`, `ioredis@^5`; Option A (BullMQ + Redis) unchanged. Rationale: `@nestjs/bullmq` 12.x and `@nestjs/bull-shared` 12.x are pure ESM and break the project's CommonJS Jest setup; 11.0.5 is the last CommonJS line (peers `@nestjs/core` ^10 || ^11, `bullmq` ^3 … ^6) and the version Context7 documents. `ioredis` is an optional peer of `bullmq` 6 and must be installed, or no queue connects (found while implementing SI-03.5).

---

## TD-02: Object Storage Server Image (local S3-compatible)

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The storage technology is given (S3-compatible, MinIO locally). The open question is **which image** to run, because MinIO stopped community distribution: the `minio/minio` GitHub repository is **archived** (verified via GitHub API) and no further community Docker images are published. The image must support what this phase relies on: multipart upload, presigned URLs, per-bucket CORS (TD-06) and stale multipart expiry (TD-09).

**Options:**

### Option A: Pigsty-maintained MinIO fork (`pgsty`), fixed tag
- Community fork "SILO" by Pigsty, based on MinIO `RELEASE.2025-12-03T12-00-00Z`, with security maintenance releases. Same `MINIO_*` env namespace and S3 API. The GitHub repo `pgsty/minio` was **renamed to `pgsty/silo`** (API redirect verified).
- **Pros:** Maintained (latest release `RELEASE.2026-12-07T07-00-00Z`, 2026-12-07, with critical advisories fixed, e.g. SN-2026-020 in 20261112). Drop-in for MinIO configuration. Per-bucket CORS (`PutBucketCors`) supported **since `RELEASE.2026-09-03T13-18-01Z`**. The standard image bundles `mcli` + shell (useful for TD-06 provisioning). Healthcheck command `silo healthcheck ready`.
- **Cons:** Single-vendor community fork (AGPLv3). The image name changed mid-life (see Note): **`pgsty/minio` on Docker Hub stopped at `RELEASE.2026-08-04T00-00-00Z`**. Newer releases are published as **`pgsty/silo`**.

### Option B: Last official `minio/minio` community image
- Pin the last community image MinIO published before ending distribution.
- **Pros:** Upstream original, widest documentation.
- **Cons:** Frozen. Receives no security fixes (the CVE list addressed since by the fork is long). No per-bucket CORS. Pinning a known-unpatched server is a bad default, even for dev.

### Option C: A different S3-compatible server (Garage, SeaweedFS, RustFS, LocalStack)
- Replace MinIO with another S3 implementation.
- **Pros:** Actively developed projects with their own communities.
- **Cons:** Departs from "MinIO locally" in the brief. Different admin tooling and env vars. Uneven S3 feature coverage (multipart edge cases, CORS, presign behavior) that would have to be re-verified one by one.

**Recommendation:** **Option A, pinned to `pgsty/silo:RELEASE.2026-12-07T07-00-00Z`**. It is the same Pigsty fork the user chose, under its current name. Pinning `pgsty/minio:RELEASE.2026-08-04T00-00-00Z` (the last tag under the old name) would **lack per-bucket CORS**, which TD-06 depends on, and miss the Aug–Dec 2026 security releases.

**Decision:** **A (Pigsty-maintained MinIO fork, fixed tag)**. User's choice: MinIO stopped publishing community Docker images (Oct 2025) and `minio/minio` was archived.

**Note:** ⚠ **Image name to confirm with the user.** The choice was recorded as "`pgsty/minio` with a fixed tag". Docker Hub verification (2026-12-07) shows `pgsty/minio`'s newest tag is `RELEASE.2026-08-04T00-00-00Z` and the project now publishes as `pgsty/silo` (`RELEASE.2026-12-07T07-00-00Z`; README: "Silo is an independent, community-maintained fork… published by Pigsty from `pgsty/minio`"). Suggested: `pgsty/silo:RELEASE.2026-12-07T07-00-00Z`. If `pgsty/minio` is kept, TD-06 must fall back to its Option C (global CORS env). **Resolved 2026-12-07:** `pgsty/silo` confirmed (see Revisions).

**Revisions:**
- 2026-12-07 — Image confirmed as `pgsty/silo:RELEASE.2026-12-07T07-00-00Z`, the fork's current name (`pgsty/minio` stopped at `RELEASE.2026-08-04T00-00-00Z` and lacks per-bucket CORS). Rationale: confirmed by the user when deciding TD-06 Option A, which needs per-bucket CORS (SILO ≥ `RELEASE.2026-09-03T13-18-01Z`).

---

## TD-03: S3 Client Library

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The API (multipart create/complete/abort/list, presigning, HeadObject) and the worker (presigned GET for ffmpeg, PutObject for the thumbnail) need an S3 client. It must work identically against SILO locally and AWS S3 in production.

**Options:**

### Option A: AWS SDK for JavaScript v3 (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`)
- Modular official SDK (3.1186.0, Node ≥ 20). `getSignedUrl(client, new UploadPartCommand({...}))` presigns any operation, including individual multipart parts.
- **Pros:** Reference S3 implementation, so prod parity with AWS is guaranteed. Presigns every command uniformly. Typed commands. Large ecosystem.
- **Cons:** Two settings are mandatory against MinIO-family servers. `forcePathStyle: true` is one. `requestChecksumCalculation: 'WHEN_REQUIRED'` (+ `responseChecksumValidation`) is the other: since early 2025 the SDK adds CRC32 checksums by default, and without this setting presigned part URLs can carry checksum params a browser cannot satisfy (aws-sdk-js-v3 #6810). Verbose API.

### Option B: MinIO JavaScript client (`minio` 8.0.7)
- MinIO's S3 client. `presignedUrl(method, bucket, key, expiry, reqParams)` can presign `UploadPart` with `partNumber`/`uploadId`.
- **Pros:** Simpler API, path-style by default, built for MinIO.
- **Cons:** Upstream MinIO, Inc. has ended community investment, so the client's future is uncertain. Low-level multipart (create/complete/list parts) is less first-class than in the AWS SDK. Prod on AWS S3 would run on a non-reference client.

**Recommendation:** **Option A (AWS SDK v3)**. It is the reference client for the production target, presigns every multipart command, and its two MinIO-specific settings are well documented. B's only advantage (a terser API) is outweighed by its uncertain maintenance.

**Decision:** **A (AWS SDK for JavaScript v3: `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`)**. User's choice, following the recommendation. Mandatory settings against SILO: `forcePathStyle: true` and `requestChecksumCalculation: 'WHEN_REQUIRED'` (+ `responseChecksumValidation: 'WHEN_REQUIRED'`).
**Libraries:** @aws-sdk/client-s3@^3.1186.0, @aws-sdk/s3-request-presigner@^3.1186.0

---

## TD-04: Presigning Endpoint — Internal vs Public Storage Host

**Scope:** Backend

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** SigV4 presigned URLs embed the **host** in the signature. Inside Compose, services reach storage at `http://storage:9000` (CLAUDE.md: always the service name). That host does not resolve in the user's browser, and rewriting the host after signing invalidates the signature. URLs handed to browsers must be signed for the **public** host. Server-side calls and the worker's ffmpeg URL must use the internal host. The developer's local `compose.override.yaml` remaps published ports (e.g. `3000→23000`), so the public host cannot be hard-coded. Depends on TD-03.

**Options:**

### Option A: Two S3 client instances — internal for I/O, public for browser-facing presigns
- One client configured with `S3_ENDPOINT` (e.g. `http://storage:9000`) performs network calls and worker-side presigns. A second client with `S3_PUBLIC_ENDPOINT` (e.g. `http://localhost:9000`) **only signs** browser-facing URLs. Signing is offline and the public client never opens a connection from inside the container.
- **Pros:** Works with no host-file or DNS tricks. The public endpoint is pure config, so it follows port overrides and maps to the CDN/S3 domain in prod. It is the standard pattern for S3-compatible servers behind Docker networks.
- **Cons:** Two clients to wire. Developers must understand why both exist. A wrong `S3_PUBLIC_ENDPOINT` fails only at browser time.

### Option B: One endpoint, resolvable identically everywhere
- Use a single hostname for both sides, e.g. add `storage` to the host's `/etc/hosts`, or have containers reach storage through `host.docker.internal:<published-port>`.
- **Pros:** One client, one URL space.
- **Cons:** Requires per-machine host configuration (Linux and Mac differ). Routing container traffic via the host breaks the "service name" rule and the port-override setup. Not portable to prod.

### Option C: Proxy storage through the API/BFF on the same origin
- Expose `/storage/*` via a reverse proxy in the API or Next BFF and sign for that origin.
- **Pros:** Single origin, no CORS.
- **Cons:** Every video byte flows through the app tier again, defeating TD-07's "no API in the data path" and the "sem impacto na performance" requirement.

**Recommendation:** **Option A (two clients)**. It is the only option that keeps the Compose service-name rule, survives port overrides, and keeps bytes off the API. Canonical env keys (Joi schema + `compose.yaml` + `.env.example` must agree): `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`.

**Decision:** **A (two S3 clients: internal for I/O, public for browser-facing presigns)**. User's choice, following the recommendation. Canonical env keys: `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`.

---

## TD-05: Bucket and Object Key Layout

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The API (upload), worker (probe + thumbnail write) and future phases (custom thumbnail in Phase 04, deletion) all address objects by key. The layout determines collision safety, access control granularity and how cheaply a video's files can be found or deleted. Storage growth is a stated risk in the plan ("Pontos de Atenção — Armazenamento").

**Options:**

### Option A: One private bucket, one prefix per video, keys derived from the internal video ID
- `videos/{videoId}/source` (original upload) and `videos/{videoId}/thumbnail.jpg` (generated). All access goes through presigned URLs. No anonymous bucket policy.
- **Pros:** Keys never come from user input (no collisions, no path traversal, no filename encoding issues). Everything for one video sits under one prefix (easy delete/list/accounting). One bucket, one CORS rule, one policy.
- **Cons:** Thumbnail URLs are presigned and expire. Future listing pages (Phase 07) must mint fresh URLs per response (cheap, offline signing).

### Option B: Two buckets — private `videos`, public-read `thumbnails`
- Same keying, but thumbnails live in a bucket with an anonymous read policy and are served by stable URLs.
- **Pros:** Stable, cacheable thumbnail URLs.
- **Cons:** Two buckets to provision and CORS-configure. Thumbnails of not-yet-published videos become world-readable by guessable key, which conflicts with the Phase 04 visibility rules not yet decided.

### Option C: Keys from owner and original filename (`{userId}/{originalName}`)
- Mirror the user's file naming.
- **Pros:** Human-readable keys.
- **Cons:** Collisions (same filename twice), user-controlled characters in keys, PII (user ID, filenames) in URLs. Renames/deletes get complicated.

**Recommendation:** **Option A**. Keying by the internal video UUID makes collisions impossible by construction and keeps each video self-contained. Fully private access avoids pre-empting Phase 04's visibility rules. A public thumbnail prefix can be added later if listing performance demands it. Only the original file is stored (no renditions, see TD-15), which keeps storage at ~1× the uploaded size.

**Decision:** **A (one private bucket, keys `videos/{videoId}/source` and `videos/{videoId}/thumbnail.jpg`)**. User's choice, following the recommendation. All access goes through presigned URLs; no anonymous bucket policy.

**Revisions:**
- 2026-12-07 — The `videos` row stores the storage keys: a non-null `source_key`, set at initiate (TD-10) to `videos/{videoId}/source`, and a nullable `thumbnail_key`, set by the worker to `videos/{videoId}/thumbnail.jpg` when it writes the thumbnail (TD-13). The key layout is unchanged. Rationale: the challenge's persistence section requires the file's and the thumbnail's storage keys on the table. `thumbnail_key` is nullable because the thumbnail doesn't exist until processing finishes.

---

## TD-06: Bucket Provisioning and CORS Configuration

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de armazenamento de arquivos (vídeos e thumbnails)", "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance"

**Context:** The bucket must exist before the API starts. Because parts are uploaded browser → storage (TD-07), the bucket needs CORS allowing `PUT`/`GET`/`HEAD` from the frontend origin **and exposing the `ETag` header**: the client must read each part's ETag to call Complete. Provisioning lives across Compose and app config. Depends on TD-02: SILO supports per-bucket CORS since `RELEASE.2026-09-03T13-18-01Z`. Its server-global CORS (`MINIO_API_CORS_ALLOW_ORIGIN`, default `*`) already exposes `ETag` (verified in `cmd/api-router.go` `corsHandler`).

**Options:**

### Option A: One-shot Compose init service (`mcli`) — bucket + per-bucket CORS
- A short-lived service using the SILO image's bundled `mcli` (or `pgsty/mc` at the same release) runs `mcli mb --ignore-existing` and `mcli cors set` with a CORS XML (`AllowedOrigin` = frontend origin from env, `PUT/GET/HEAD`, `ExposeHeader ETag`). `nestjs-api` and `video-worker` wait on `service_completed_successfully`.
- **Pros:** Infra-as-config: the app holds no admin permissions. CORS is scoped to the bucket and origin. The same XML maps to AWS S3 CORS / IaC in prod. Idempotent on every `up`.
- **Cons:** One extra Compose service plus a small XML/script. Needs SILO ≥ 20260903.

### Option B: App bootstrap via the S3 API
- On startup the API calls `HeadBucket` → `CreateBucket` + `PutBucketCors` with the AWS SDK.
- **Pros:** No extra service. Same code path against AWS.
- **Cons:** The runtime app needs bucket-admin permissions, which is undesirable in prod. A startup race between `nestjs-api` and `video-worker`. Mixes infra provisioning into application code (SRP).

### Option C: Server-global CORS env + init service for the bucket only
- Set `MINIO_API_CORS_ALLOW_ORIGIN=<frontend origin>` on the storage service and create the bucket with an init service.
- **Pros:** Works on any SILO/MinIO version, including `pgsty/minio:RELEASE.2026-08-04T00-00-00Z`. ETag is already exposed by the global handler.
- **Cons:** Server-wide rather than per-bucket. Does not translate to AWS S3 (which only has bucket CORS), so prod config diverges from dev.

**Recommendation:** **Option A**. It keeps admin operations out of the app and expresses CORS in the same per-bucket form AWS S3 uses. It runs idempotently with every `docker compose up`, which satisfies the acceptance criterion that new infra comes up with the backend. Fall back to C only if TD-02's image stays on `pgsty/minio`. The init service also creates the test bucket used by TD-18.

**Decision:** **A (one-shot Compose init service with `mcli`: bucket + per-bucket CORS)**. User's choice, following the recommendation. Per-bucket CORS needs SILO ≥ `RELEASE.2026-09-03T13-18-01Z`, so the storage image is `pgsty/silo:RELEASE.2026-12-07T07-00-00Z` (see TD-02 Revisions). The init service also creates the test bucket used by TD-18.

---

## TD-07: Upload Protocol for Files up to 10 GB

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** 10 GB uploads must not tie up the API (CPU, memory, connections), and the plan's "Pontos de Atenção" asks that uploads can **resume after a connection failure**. S3 single PUT is capped at **5 GiB**, so 10 GB requires multipart (parts 5 MiB–5 GiB, max 10,000 parts, no minimum for the last part). The protocol is a handshake that lives on both the backend (endpoints, S3 calls) and the client (slicing, parallel PUTs, resume). The future frontend has a strict BFF model (`next-frontend/CLAUDE.md`), so the chosen protocol decides whether bytes go through the BFF.

**Options:**

### Option A: Presigned multipart, direct to storage
- Initiate: the API validates metadata (size, type), pre-registers the video as draft (TD-10), calls `CreateMultipartUpload` and stores `uploadId` server-side. Sign parts: the API returns presigned `UploadPart` URLs in batches. The client `PUT`s parts straight to storage and collects ETags. Complete: the API calls `CompleteMultipartUpload`, verifies with `HeadObject`, moves the video to `processing` and enqueues. Abort: `AbortMultipartUpload`. Resume: the API exposes `ListParts`, so the client re-sends only missing parts.
- **Pros:** Zero video bytes through the API or BFF. Parallel parts. Resume after failure via `ListParts`. Each part is retried independently. Native to S3, so prod scales without app changes.
- **Cons:** Most moving parts (4–5 endpoints, client orchestration). Needs bucket CORS + ETag exposure (TD-06) and the public presign host (TD-04). Part PUTs are a **deliberate exception to the BFF rule**: control calls still go via the BFF, bytes go browser → storage.

### Option B: tus resumable protocol through the API (`@tus/server` + `@tus/s3-store`)
- The API hosts a tus endpoint. The client uploads chunks to the API, which forwards them to S3 multipart.
- **Pros:** Standardized resumable protocol with mature clients (`tus-js-client`). Simple client.
- **Cons:** **All 10 GB flow through the API** (bandwidth, connections, memory buffers per chunk), which contradicts "sem impacto na performance". Extra dependency surface on the HTTP layer (Express 5 integration to verify).

### Option C: Streaming `multipart/form-data` through the API to S3 (`@aws-sdk/lib-storage` `Upload`)
- The API streams the request body into a managed S3 multipart upload.
- **Pros:** Simplest client (one request).
- **Cons:** API in the data path for the whole upload. One long request with no resume: a dropped connection restarts 10 GB from zero. Ties up an API connection for minutes to hours.

### Option D: Single presigned PUT
- One presigned `PutObject` URL.
- **Pros:** Trivial.
- **Cons:** Hard 5 GiB S3 limit, so it **cannot satisfy 10 GB**. No resume.

**Recommendation:** **Option A (presigned multipart, direct to storage)**. It is the only option that keeps the API out of the data path *and* supports resume, both explicit requirements. The extra endpoints are thin, and the architecture diagram already draws Frontend → Object Storage. The `uploadId` is never trusted from the client: it is looked up from the video row owned by the authenticated user (existing JWT guard, phase-02-auth/TD-02).

**Decision:** **A (presigned multipart, direct to storage)**. User's choice, following the recommendation. Handshake: initiate, sign parts (batches), complete, abort, list parts (resume). The `uploadId` is looked up from the video row owned by the authenticated user, never trusted from the client.

---

## TD-08: Multipart Part Size, Upload Size Limit and Part-URL Presign Policy

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** With TD-07 A, client and API must agree on the slicing: the API computes part count and signs part numbers, and the client cuts the file the same way. The limit "10 GB" must be defined exactly and enforced even though the API never sees the bytes. Presigned part URLs need an expiry that survives slow uplinks. Depends on TD-07.

**Options:**

### Option A: Fixed server-defined part size (64 MiB); URLs signed on demand in batches
- `partSize = 64 MiB` (config), `partCount = ceil(size / partSize)`: 10 GiB → 160 parts, far below 10,000. Initiate returns `partSize`/`partCount`. The client requests URLs for batches of part numbers as it goes (and re-requests if one expires). Each URL lives about 1 h.
- **Pros:** Deterministic and simple on both sides. Resume granularity of 64 MiB. Short-lived URLs limit replay exposure. Batching avoids signing 160 URLs that may expire before use.
- **Cons:** Small files still use 64 MiB parts (a file < 64 MiB is a single part, which is fine). The client must handle URL refresh.

### Option B: Adaptive part size; all URLs signed at initiate
- `partSize = clamp(size / 100, 8 MiB, 512 MiB)`. Initiate returns every part URL at once with a long expiry (e.g. 24 h).
- **Pros:** One round-trip before uploading. Fewer requests for very large files.
- **Cons:** Long-lived URLs (anyone holding them can write parts for a day). Large responses. Resume after expiry needs a re-sign path anyway, so the "one round-trip" gain is lost.

### Option C: Client-chosen part size, validated by the API
- The client proposes a size within S3 bounds (5 MiB–5 GiB, ≤ 10,000 parts).
- **Pros:** Clients can tune for their network.
- **Cons:** More validation branches, and every client must implement sizing logic. No real benefit at 10 GB scale.

**Recommendation:** **Option A**. Fixed 64 MiB parts with batched ~1 h URLs keep the contract trivial for both sides and keep resume cheap. **Size limit:** max **10 GiB = 10,737,418,240 bytes**, declared at initiate (reject above). Enforced at Complete via `HeadObject.ContentLength == declared size ≤ limit`. On mismatch: delete the object and fail the upload, because presigned part URLs cannot bound bytes on their own. Part size, max size and URL TTL are env-configurable (`UPLOAD_PART_SIZE_BYTES`, `UPLOAD_MAX_SIZE_BYTES`, `UPLOAD_PART_URL_TTL_SECONDS`).

**Decision:** **A (fixed 64 MiB parts; part URLs signed on demand in batches, ~1 h TTL)**. User's choice, following the recommendation. Max size **10 GiB = 10,737,418,240 bytes**, declared at initiate and enforced at Complete via `HeadObject.ContentLength == declared size`; on mismatch the object is deleted and the upload fails. Env: `UPLOAD_PART_SIZE_BYTES`, `UPLOAD_MAX_SIZE_BYTES`, `UPLOAD_PART_URL_TTL_SECONDS`.

---

## TD-09: Cleanup of Abandoned Multipart Uploads and Stale Drafts

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance"

**Context:** Every upload pre-registers a draft and opens a multipart upload (TD-07). Uploads that never complete leave invisible part data in storage (costing space) and drafts stuck forever in the DB. The usual S3 answer, a lifecycle rule with `AbortIncompleteMultipartUpload`, is **not supported by SILO's `PutBucketLifecycle`** (S3 API compatibility reference). SILO instead purges stale multipart uploads server-side (`MINIO_API_STALE_UPLOADS_EXPIRY`, default `24h`, checked every `6h`), but that never updates the DB. Depends on TD-01 and TD-07.

**Options:**

### Option A: App-level sweeper as a BullMQ job scheduler
- `upsertJobScheduler('cleanup-stale-uploads', { every: 1h })`. The job finds `draft` videos older than a TTL (e.g. 24 h), calls `AbortMultipartUpload` (ignoring `NoSuchUpload`) and marks them `failed` with reason `UPLOAD_EXPIRED`.
- **Pros:** Storage and DB stay consistent. Works the same on AWS. Reuses the queue (no cron container). Testable in integration.
- **Cons:** One more job type. The TTL must be coordinated with the storage-side expiry so the app stays the authority.

### Option B: Storage-side expiry only
- Rely on SILO stale-upload expiry locally (and the AWS lifecycle rule in prod).
- **Pros:** Zero app code.
- **Cons:** Drafts remain `draft` forever in the DB. A user resuming after expiry gets an opaque storage error. Dev and prod behave differently.

### Option C: No automatic cleanup — explicit abort only
- Only the client's Abort call (TD-07) cleans up.
- **Pros:** Simplest.
- **Cons:** Closed tabs and crashes never call Abort, so leaks are guaranteed.

**Recommendation:** **Option A**, with storage-side expiry kept as a backstop. Set SILO's `MINIO_API_STALE_UPLOADS_EXPIRY` **longer** than the app TTL (e.g. 48 h vs 24 h) so the sweeper always runs first and records the DB state. Marking `failed` rather than deleting keeps an auditable trail; deleting failed drafts is a Phase 04 management feature.

**Decision:** **A (hourly BullMQ job-scheduler sweeper + storage-side expiry backstop)**. User's choice, following the recommendation. Drafts older than 24 h: `AbortMultipartUpload` (ignoring `NoSuchUpload`), then `failed` with `UPLOAD_EXPIRED`. SILO `MINIO_API_STALE_UPLOADS_EXPIRY=48h`, longer than the app TTL. The scheduler is shared with TD-11's reconciliation sweep.

---

## TD-10: Video Status Lifecycle and Draft Pre-registration

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** The video row must exist as soon as the upload starts. API, worker, sweeper (TD-09) and future frontend all read and write the status. Phase 04 will introduce a *publication* "rascunho → publicação" flow, so the word "draft" risks meaning two things. The status values are part of the API response contract.

**Options:**

### Option A: Single processing-lifecycle enum — `draft → processing → ready | failed`
- `draft` = pre-registered at initiate, upload in progress. `processing` = upload completed and job enqueued. `ready` = metadata + thumbnail stored, playable. `failed` = terminal, with `failure_reason` (e.g. `UPLOAD_EXPIRED`, `UNSUPPORTED_FORMAT`, `PROCESSING_FAILED`). Phase 04 adds publication as a **separate** column (visibility / `published_at`), never as new values in this enum.
- **Pros:** Matches the capability wording ("rascunho ao iniciar o upload") and the challenge's expected lifecycle. One column with clear transitions. Minimal now.
- **Cons:** "draft" here means "upload not finished", while Phase 04's "rascunho" means "ready but unpublished". Phase 04 must document that `status = ready` + unpublished is its draft.

### Option B: Upload-explicit enum — `uploading → processing → ready | failed`
- Same lifecycle with `uploading` instead of `draft`. "Draft" is reserved for Phase 04's publication state.
- **Pros:** No overloaded vocabulary. Phase 04 can introduce `draft/published` cleanly.
- **Cons:** Departs from the capability's literal "rascunho" and the challenge's lifecycle naming. Reviewers must map `uploading` to "pré-cadastro como rascunho".

### Option C: Two orthogonal columns now — processing status + publication state
- `processing_status` (`uploading | processing | ready | failed`) plus `publication_status` defaulting to `draft`.
- **Pros:** Final model from day one.
- **Cons:** Introduces half of a Phase 04 capability (publication) with no behavior behind it. Extrapolation beyond this phase.

**Recommendation:** **Option A**. It follows the capability and the challenge vocabulary with the least schema. The naming overlap is contained by one rule recorded here: **Phase 04 publication is a separate column, not new enum values.** Transitions are performed with conditional updates (`… WHERE status = <expected>`) so concurrent or repeated events are idempotent (TD-11). The draft row (with its public ID, TD-16) is created in the initiate request, before any byte is uploaded.

**Decision:** **A (`draft → processing → ready | failed`, with `failure_reason`)**. User's choice, following the recommendation. Rule: Phase 04 publication is a separate column, never new values in this enum. Transitions are conditional updates (`… WHERE status = <expected>`). The draft row (with its `public_id`, TD-16) is created in the initiate request.

**Revisions:**
- 2026-12-07 — The draft row gets a required `title`. It is sent in the `POST /videos` (initiate) body, trimmed, then validated to 1–100 characters (class-validator, phase-02-auth/TD-06; empty after trim → 400), and stored in a non-null `title` column (`varchar(100)`) on `videos`. Rationale: the challenge's persistence section requires a title column, and the draft is created at initiate, so the title has to arrive in that request.

---

## TD-11: Processing Failure Handling — Retries, Idempotency and Lost Jobs

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** Processing can fail transiently (storage hiccup, worker restart) or permanently (corrupt or unsupported file). Jobs can be lost between "DB says processing" and "job exists in Redis" (crash between commit and enqueue), or stall when a worker dies mid-job. The same job may run twice (stalled-job recovery re-delivers). Depends on TD-01 and TD-10.

**Options:**

### Option A: BullMQ-native semantics + periodic reconciliation
- `jobId = videoId`, so re-enqueueing is deduplicated. `attempts: 3` with exponential backoff. Permanent errors throw `UnrecoverableError` (no retries). Outputs go to deterministic keys (TD-05), so re-runs overwrite safely. Status changes are conditional (TD-10). After the final attempt the worker's `failed` handler marks the video `failed`. The hourly scheduler (shared with TD-09) re-enqueues videos stuck in `processing` with no live job (covers the commit → enqueue crash window). Stalled jobs are recovered by BullMQ's lock mechanism (`maxStalledCount`, default 1).
- **Pros:** Every failure mode covered with built-in primitives plus one small sweep. Safe under double delivery. No extra table.
- **Cons:** The commit → enqueue window is closed eventually (≤ sweep interval), not atomically.

### Option B: Transactional outbox in PostgreSQL
- The API writes an `outbox` row in the same transaction as the status change. A relay process publishes to BullMQ and marks rows sent.
- **Pros:** Atomic hand-off with no lost-job window.
- **Cons:** Extra table, relay loop and cleanup for one job type. The reconciliation sweep is still needed for stalled/failed jobs, so complexity is added without removing any.

### Option C: Retries only, manual reprocess
- BullMQ attempts. Anything else is fixed by a manual "reprocess" endpoint.
- **Pros:** Least code.
- **Cons:** Lost jobs leave videos stuck in `processing` until someone notices. Not acceptable for "processamento automático".

**Recommendation:** **Option A**. BullMQ already provides dedup, retries, unrecoverable errors and stall recovery. Combined with deterministic output keys and conditional transitions it makes processing idempotent, and a single reconciliation sweep closes the commit → enqueue gap without an outbox. Spawning ffmpeg as a child process (TD-13) keeps the worker's event loop free, so lock renewal does not stall during long jobs (BullMQ docs: stalls come from a blocked event loop).

**Decision:** **A (BullMQ-native semantics + periodic reconciliation)**. User's choice, following the recommendation. `jobId = videoId`, `attempts: 3` with exponential backoff, `UnrecoverableError` for permanent errors, the worker's `failed` handler marks the video `failed`. The hourly sweep (shared with TD-09) re-enqueues videos stuck in `processing` with no live job.

---

## TD-12: Video Worker Runtime Topology

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The architecture diagram has a separate **Video Worker (FFmpeg)** container. Processing is CPU-heavy and must not affect API latency. The worker needs DB access (TypeORM entities), storage (TD-03) and the queue. New infra must come up with `docker compose up`, and integration tests run inside the `nestjs-api` container (CLAUDE.md), which affects where ffmpeg must be installed.

**Options:**

### Option A: Separate Compose service from the same codebase and image (Nest application context)
- `src/worker.ts` boots `NestFactory.createApplicationContext(WorkerModule)` (no HTTP listener, `enableShutdownHooks()`). `WorkerModule` imports the shared config/TypeORM/storage modules plus the `@Processor`. Compose adds `video-worker` built from the same `Dockerfile.dev`, whose image gains `ffmpeg` (Debian bookworm package, 5.1.9).
- **Pros:** Process and container isolation (CPU-heavy work cannot starve the API). Matches the C4 diagram. Reuses entities, config and DI. ffmpeg is present in both containers, so integration tests in `nestjs-api` can run the real processor. Scales by replica count.
- **Cons:** One more service to run and watch. Module boundaries must keep HTTP-only providers out of `WorkerModule`.

### Option B: Processor inside the API process
- Register the `@Processor` in `AppModule`.
- **Pros:** Zero new services.
- **Cons:** ffprobe/ffmpeg spawns compete with request handling for CPU in the same container. Contradicts the diagram and "sem impacto na performance". API restarts kill in-flight jobs.

### Option C: BullMQ sandboxed processor forked from the API
- `registerQueue({ processors: [path] })` forks a child Node process per job.
- **Pros:** Event-loop isolation without a new Compose service.
- **Cons:** Same container and CPU budget as the API. **No DI inside the forked file** (Nest docs), so TypeORM/storage must be rebuilt by hand. Path resolution differs between v11 CJS (`__dirname`) and the v12 docs' ESM example.

### Option D: Standalone non-Nest worker (another runtime or language)
- E.g. a Go or Python service consuming the queue.
- **Pros:** Language best suited to media work.
- **Cons:** Duplicates the entity/status model and config outside TypeScript. BullMQ's Python/other bindings add a second stack to maintain.

**Recommendation:** **Option A**. It is the diagram's topology at the lowest cost: the same codebase and image, a different entrypoint, a Nest application context (available in v11) instead of an HTTP server. Installing ffmpeg in the shared dev image resolves "where must ffprobe/ffmpeg exist" for both the worker and the integration tests. Worker concurrency is env-configurable (default 1).

**Decision:** **A (separate `video-worker` Compose service, same codebase and image, Nest application context)**. User's choice, following the recommendation. Entrypoint `src/worker.ts` with `NestFactory.createApplicationContext(WorkerModule)`; `Dockerfile.dev` gains `ffmpeg` (apt). Worker concurrency is env-configurable (default 1).

---

## TD-13: Media Tooling — Metadata Extraction and Thumbnail Generation

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The worker extracts duration and stream metadata (codec, resolution) and renders one frame as a thumbnail. The usual Node wrapper, `fluent-ffmpeg`, is **deprecated on npm** ("Package no longer supported") and its GitHub repo was **archived on 2025-05-22**. Depends on TD-12.

**Options:**

### Option A: Spawn system `ffprobe`/`ffmpeg` directly (`node:child_process.spawn`)
- `ffprobe -v error -print_format json -show_format -show_streams <input>`, parsed into a typed DTO. `ffmpeg -ss <t> -i <input> -frames:v 1 -vf scale=<w>:-2 <out>.jpg` for the thumbnail. Binaries come from the image's apt package (TD-12).
- **Pros:** No wrapper dependency to rot. The JSON output is stable and fully typed on our side. Async spawn keeps the event loop free (lock renewal, TD-11). Timeouts and stderr capture are under our control.
- **Cons:** Argument building and output parsing are ours (a thin, unit-testable adapter). The ffmpeg version follows the base image (5.1.9 on bookworm, enough for these features).

### Option B: `fluent-ffmpeg`
- Fluent wrapper around the same binaries.
- **Pros:** Familiar API, many examples.
- **Cons:** Deprecated and archived, so it gets no fixes against newer ffmpeg/Node. Untyped callbacks. Adds risk for convenience the two commands above don't need.

### Option C: Bundled static binaries from npm (`ffmpeg-static`, `@ffprobe-installer/ffprobe`), still spawned
- npm downloads platform binaries at install time.
- **Pros:** No apt step. Pinned binary version per lockfile.
- **Cons:** Postinstall binary downloads (sometimes blocked or flaky). Large `node_modules`. The apt route is simpler in a Debian image we already control.

### Option D: `ffmpeg.wasm` (`@ffmpeg/ffmpeg` 0.12)
- ffmpeg compiled to WebAssembly.
- **Pros:** No native binary.
- **Cons:** Browser-oriented, much slower, wasm memory limits incompatible with multi-GB inputs. Not viable for 10 GB.

**Recommendation:** **Option A (spawn system binaries)**. Two well-defined commands do not justify a wrapper, especially the archived one. A small typed adapter (`MediaProbe`/`ThumbnailRenderer`) over `spawn` keeps the worker testable and the event loop free. **Thumbnail frame policy:** frame at 10 % of the duration (falling back to the first frame for very short videos), scaled to 1280 px wide, aspect preserved, JPEG.

**Decision:** **A (spawn system `ffprobe`/`ffmpeg` via `node:child_process`)**. User's choice, following the recommendation. Typed adapters (`MediaProbe`/`ThumbnailRenderer`). Thumbnail: frame at 10 % of the duration (first frame for very short videos), 1280 px wide, aspect preserved, JPEG. **Persisted metadata (AMB-2 resolution):** `duration_seconds`, `width`, `height`, `video_codec`, `audio_codec` (nullable, no audio stream), `container_format`, `size_bytes`.

---

## TD-14: How the Worker Reads the Source Object

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** Sources can be 10 GB. ffprobe needs the container header, which for MP4 may sit at the **end** of the file (`moov` atom), and the thumbnail needs one seek. Copying the whole file into the worker per job costs disk and time proportional to size. Depends on TD-12 and TD-13.

**Options:**

### Option A: ffprobe/ffmpeg read a short-lived presigned GET URL over HTTP
- The worker presigns `GetObject` with the **internal** client (TD-04) and passes the URL as `-i`. ffmpeg's HTTP protocol issues Range requests, so it fetches only the header, index and the frames around the seek point.
- **Pros:** No local disk, and I/O independent of file size. Handles `moov`-at-end via Range seeks. No extra volume in Compose.
- **Cons:** Processing depends on storage network availability (transient errors become retries, TD-11). The URL TTL must cover the job (sign per attempt, e.g. 15 min).

### Option B: Download the full object to a temp volume, then process
- `GetObject` → stream to `/tmp/<videoId>`, run tools on the local file, delete.
- **Pros:** Tools work on a local seekable file, the most conventional setup.
- **Cons:** Up to 10 GB of disk per concurrent job and full-transfer time before any work starts. Temp cleanup on crash must be handled.

### Option C: Pipe the object stream into ffmpeg stdin
- `GetObject` body piped to `-i pipe:0`.
- **Pros:** No disk.
- **Cons:** Non-seekable input. Fails or reads everything for MP4s with `moov` at the end, and a seeked thumbnail needs a full read anyway.

**Recommendation:** **Option A (presigned GET URL as ffmpeg input)**. It is the only option whose cost does not grow with the 10 GB worst case, and Range support covers the `moov`-at-end layout. B is the fallback if a codec/container proves unreliable over HTTP during implementation.

**Decision:** **A (presigned GET URL as ffprobe/ffmpeg input)**. User's choice, following the recommendation. Signed per attempt with the internal client (TD-04), ~15 min TTL. Option B (temp-volume download) stays as the fallback if a container proves unreliable over HTTP.

**Revisions:**
- 2026-12-07 — Worker read-URL TTL made env-configurable as `WORKER_SOURCE_URL_TTL_SECONDS` (default 900 = 15 min), separate from the stream/download TTL. The URL is signed again on every attempt (TD-11), and the ffprobe/ffmpeg process timeout must stay below the TTL, because ffmpeg makes several Range requests during the run and each must start before expiry (AMB-4). Rationale: Own env, 15 min/attempt.

---

## TD-15: Accepted Input Formats and Playback Compatibility

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Reprodução via streaming (sem necessidade de download completo)"

**Context:** This phase does **not transcode**: the capability asks for metadata extraction and a thumbnail only. Playback streams the original file (TD-17), so a video is only playable if the browser can decode its container and codecs. Accepting arbitrary formats would produce `ready` videos that cannot play. The accepted set is a contract: the API rejects at initiate, the worker validates, and the future frontend restricts its file picker and shows the error codes.

**Options:**

### Option A: Browser-playable allowlist, validated by ffprobe in the worker
- At initiate: coarse check on declared `contentType` (`video/mp4`, `video/quicktime`, `video/webm`). In the worker, ffprobe decides: container MP4/MOV family or WebM, video codec H.264 / VP8 / VP9 / AV1, audio AAC / MP3 / Opus / Vorbis or none, at least one video stream. Anything else → `failed` with `UNSUPPORTED_FORMAT` (an `UnrecoverableError`, no retries, TD-11).
- **Pros:** Every `ready` video is playable in mainstream browsers. Validation relies on real stream data rather than client-declared MIME. Cheap (one ffprobe).
- **Cons:** Rejects common camera/export formats (MKV, AVI, HEVC-in-MP4) until transcoding exists.

### Option B: Accept anything, store as-is
- Only check that ffprobe finds a video stream.
- **Pros:** Never rejects an upload.
- **Cons:** `ready` no longer means playable. Users discover broken playback later. Hard to fix without reprocessing.

### Option C: Accept anything and transcode to H.264/AAC MP4 (faststart) in the worker
- Normalize every upload to one playable rendition.
- **Pros:** Maximal input support, uniform playback.
- **Cons:** Heavy CPU (minutes to hours per long video). Doubles storage. Beyond this phase's capabilities, which mention extraction and thumbnail only.

**Recommendation:** **Option A**. It keeps the promise that `ready` means playable without adding transcoding to a phase that does not ask for it. Transcoding/adaptive streaming (C, or HLS in TD-17) is recorded as a **future enhancement**, not part of Phase 03.

**Decision:** **A (browser-playable allowlist, validated by ffprobe in the worker)**. User's choice, following the recommendation. Initiate accepts `video/mp4`, `video/quicktime`, `video/webm`. Worker accepts MP4/MOV or WebM, video H.264/VP8/VP9/AV1, audio AAC/MP3/Opus/Vorbis or none; anything else fails with `UNSUPPORTED_FORMAT` (`UnrecoverableError`). Transcoding is a future enhancement.

**Revisions:**
- 2026-12-07 — The `POST /videos` (initiate) body carries a required `contentType` string next to `sizeBytes`. Missing or not a string → 400 `VALIDATION_ERROR` (class-validator, phase-02-auth/TD-06). Any value other than exactly `video/mp4`, `video/quicktime` or `video/webm` → 422 `UNSUPPORTED_FORMAT`, checked in the service before `CreateMultipartUpload`, and no row is created. The value is not stored: the worker's ffprobe check stays the source of truth, and delivery derives the Content-Type from `container_format`. Rationale: the Decision already says initiate accepts only these three types, but the phase plan sent only `sizeBytes`, so nothing actually ran the initiate check.
- 2026-12-07 — Fixed `container_format` → Content-Type mapping, kept as one pure function in the videos module: a `format_name` in the `mov,mp4,…` family (`mov,mp4,m4a,3gp,3g2,mj2`) → `video/mp4`; `matroska,webm` → `video/webm`. ffprobe reports the same `format_name` for MP4 and QuickTime files, so both are served as `video/mp4`, which browsers play for both. Only these two families can reach `ready` (worker allowlist above), so any other value is a bug and the function throws. `container_format` keeps the raw ffprobe `format_name`; no new column. Delivery applies the result as `ResponseContentType` on the presigned `streamUrl`/`downloadUrl` (TD-17). Rationale: ffprobe cannot tell MP4 from MOV, and `video/mp4` plays for both (AMB-6).

---

## TD-16: Unique Public Video Identifier (URL Strategy)

**Scope:** Cross-layer

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Each video needs a URL that never collides with another. The plan's "Pontos de Atenção" asks for a **short** URL. The identifier appears in API routes, stream/download URLs and future frontend routes (`/watch/<id>`), so changing it later breaks links. Primary keys are already UUIDs (`@PrimaryGeneratedColumn('uuid')`).

**Options:**

### Option A: Expose the UUID primary key
- `/videos/3f2c…-…` (36 chars).
- **Pros:** Nothing to build. Collision-free.
- **Cons:** Long, unfriendly URLs (not "curta"). Couples public URLs to the internal PK.

### Option B: Random short ID (`public_id`), 11 chars base64url from `crypto.randomBytes(8)`
- 64 random bits encoded to 11 URL-safe characters (YouTube-like), stored in a `public_id` column with a **unique index**. Generated at initiate. On the (astronomically rare) unique violation, regenerate and retry.
- **Pros:** Short, opaque, non-enumerable. No dependency (Node `crypto`). The unique index **guarantees** no conflict, with randomness making retries practically never needed. Decoupled from the PK.
- **Cons:** One extra column and index. A retry branch to test.

### Option C: Sqids/Hashids-encoded sequential number
- Encode an auto-increment counter into a short string.
- **Pros:** Short and collision-free by construction.
- **Cons:** Reversible: the "secret" alphabet is obfuscation, not security, so IDs are enumerable and video counts leak. Needs a serial column next to the UUID PK. Adds a dependency.

### Option D: `nanoid`
- Library-generated random ID (e.g. 11–21 chars).
- **Pros:** Well-known, configurable alphabet.
- **Cons:** v6 is ESM-only (`"type": "module"`) while the backend compiles to CommonJS. Adds a dependency for what `crypto.randomBytes` + base64url does in one line.

**Recommendation:** **Option B**. It delivers the short, non-guessable URL the plan asks for. The unique index provides the "sem conflito" guarantee at the database level rather than relying on probability. No new dependency is needed.

**Decision:** **B (11-char base64url `public_id` from `crypto.randomBytes(8)`, unique index)**. User's choice, following the recommendation. Generated at initiate; on unique violation, regenerate and retry.

---

## TD-17: Streaming and Download Delivery

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Playback must start without downloading the whole file, which means HTTP Range requests answered with `206 Partial Content`. Download must save the original file. The architecture diagram already draws **Frontend → Object Storage ("Streams")**. Access rule for this phase: any `ready` video is reachable by whoever has its public ID (visibility deferred to Phase 04). Depends on TD-04, TD-05 and TD-16.

**Options:**

### Option A: Storage serves bytes; the API hands out presigned GET URLs
- The video read endpoint (by `public_id`, only when `status = ready`) returns `streamUrl` (presigned `GetObject`), `downloadUrl` (presigned with `ResponseContentDisposition: attachment; filename="<sanitized>"`) and `thumbnailUrl`, all signed for the public host (TD-04). Range/206, `Accept-Ranges` and `Content-Range` are handled natively by S3/SILO.
- **Pros:** Zero video bytes through the API. Range/206 behavior is the storage's battle-tested implementation. The same mechanism covers streaming and download. Maps to S3 + CDN in prod.
- **Cons:** URLs expire. TTL must exceed a viewing session (seeks after expiry fail until the client refetches), e.g. `STREAM_URL_TTL_SECONDS` = 6 h. A leaked URL works until expiry (acceptable: ready videos are link-accessible in this phase anyway). Per-request authorization or analytics cannot happen at the byte level.

### Option B: API proxies bytes with Range support
- `GET /videos/:publicId/stream` parses `Range`, calls `GetObject` with the same range, and pipes the body with `206`. Download uses the same path with `Content-Disposition`.
- **Pros:** Stable URLs. Full control per request (auth checks, view counting, throttling).
- **Cons:** Every viewer holds an API connection and pushes all bandwidth through Node, the opposite of TD-07's design. Range parsing and edge cases (multi-range, `If-Range`) to own. (v12-only helpers like `serveFile` do not exist in v11.)

### Option C: Adaptive streaming (HLS/DASH)
- Segment/transcode into renditions served via playlists.
- **Pros:** Adaptive bitrate, the industry norm at scale.
- **Cons:** Requires transcoding/segmentation (rejected for this phase in TD-15). Multiplies storage. Needs a player library.

**Recommendation:** **Option A (presigned GET URLs from the video read endpoint)**. It satisfies "sem necessidade de download completo" with the storage's native Range support, keeps the API out of the byte path in both directions (consistent with TD-07), and follows the diagram. Returning URLs in JSON (rather than `302` redirects) fits the frontend's BFF/RSC model: the server component fetches the video and renders `<video src={streamUrl}>`. HLS (C) is a future enhancement together with transcoding.

**Decision:** **A (presigned GET URLs from the video read endpoint; storage serves Range/206)**. User's choice, following the recommendation. **Access rule (AMB-1 resolution):** the read endpoint looks the video up by `public_id` and serves only `status = ready`, with no authentication and no ownership check: anyone with the unique URL can stream and download. Visibility stays deferred to Phase 04. Returns `streamUrl`, `downloadUrl` (`attachment`) and `thumbnailUrl`, signed for the public host; `STREAM_URL_TTL_SECONDS` default 6 h.

**Revisions:**
- 2026-12-07 — One TTL for `streamUrl`, `downloadUrl` and `thumbnailUrl`: `STREAM_URL_TTL_SECONDS`, default 21600 (6 h), env-configurable like TD-08's. On expiry the client fetches `GET /videos/:publicId` again for fresh URLs and resumes playback at `currentTime` (a `<video>` error / 403 on a Range request triggers it). A download already in progress is unaffected, because S3 checks the signature when the GET starts (AMB-4). Rationale: 6 h, client refetches.
- 2026-12-07 — `streamUrl` and `downloadUrl` are presigned with `ResponseContentType` set from TD-15's `container_format` → Content-Type mapping (`video/mp4` or `video/webm`); `downloadUrl` keeps `ResponseContentDisposition: attachment`. Rationale: the storage object carries no reliable Content-Type, so the API sets it per URL (AMB-6).

---

## TD-18: Test Infrastructure for Storage, Queue and Media Processing

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de armazenamento de arquivos (vídeos e thumbnails)", "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** This phase's riskiest behaviors live at infrastructure boundaries: SigV4 presign host (TD-04), CORS/ETag (TD-06), multipart complete/verify (TD-07/08), ffprobe parsing (TD-13/14), job retries (TD-11). The current testing guide (`.claude/skills/testing-guide-nestjs-project/references/external-systems.md`) prescribes a **local-filesystem adapter** for object storage, a strategy that cannot exercise presigned multipart at all. Integration tests run inside the `nestjs-api` container (CLAUDE.md) against Compose services. A running `video-worker` container would consume test jobs from the same Redis unless queues are isolated.

**Options:**

### Option A: Real Compose infra, isolated by bucket and queue prefix
- Integration/e2e tests hit real SILO and Redis and run real ffprobe/ffmpeg (installed in the shared image, TD-12). Isolation: a dedicated test bucket (created by TD-06's init service) and a test BullMQ `prefix` so the dev `video-worker` never picks up test jobs. Worker tests instantiate the processor in-process. Fixtures are tiny videos generated at test time (`ffmpeg -f lavfi -i testsrc…`), plus one unsupported-format fixture.
- **Pros:** Tests prove the real contracts (signatures, CORS, multipart, ffprobe JSON, retries). Consistent with the existing "real DB in Docker" policy. No 10 GB fixtures needed: multipart logic is size-independent beyond part count.
- **Cons:** Slower than mocks. Storage/Redis state needs per-suite cleanup. The testing guide's storage section must be updated (follow-up task, outside this document).

### Option B: Mocks and adapters (filesystem storage, mocked S3 client, in-memory queue)
- Follow the current guide's local-filesystem adapter plus `aws-sdk-client-mock`.
- **Pros:** Fast, no infra dependencies.
- **Cons:** Cannot detect the host-in-signature problem, missing CORS/ETag, checksum-param presign issues (TD-03) or real ffprobe output. The riskiest bugs pass silently.

### Option C: Testcontainers
- Each suite starts its own SILO/Redis containers.
- **Pros:** Perfect isolation.
- **Cons:** Needs the Docker socket inside `nestjs-api` (Docker-in-Docker), which conflicts with the run-inside-the-container rule and the Compose-network conventions. Slow startup per suite.

**Recommendation:** **Option A**. It is the only option that tests what actually breaks in this phase, and it extends the policy the team already applies to PostgreSQL. Bucket and queue-prefix isolation keep tests and the dev worker from interfering. Updating the testing guide's object-storage strategy is flagged as a separate follow-up task.

**Decision:** **A (real Compose infra, isolated by test bucket and BullMQ prefix)**. User's choice, following the recommendation. Real SILO, Redis and ffprobe/ffmpeg; fixtures generated at test time (`ffmpeg -f lavfi`). Updating the testing guide's object-storage strategy is a separate follow-up task.

**Revisions:**
- 2026-12-07 — e2e and integration tests run inside the `nestjs-api` container, so the test env sets `S3_PUBLIC_ENDPOINT` to the internal storage host (`http://storage:9000`, same as `S3_ENDPOINT`). The scripted multipart client then reaches every presigned PUT/GET URL from inside Compose. Both TD-04 clients are still wired and used in tests. A unit test checks that browser-facing presigned URLs carry the configured `S3_PUBLIC_ENDPOINT` host. The worker's source-read URL is already signed with the internal client (TD-04, TD-14), so nothing changes there (AMB-5). Rationale: Test env public=internal, keeps tests in the container.

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|----------------|--------|
| TD-01 | Backend | Queue technology | A (BullMQ + Redis via `@nestjs/bullmq`) | **A** (user's choice) |
| TD-02 | Backend | Object storage server image | A (Pigsty fork, pinned `pgsty/silo:RELEASE.2026-12-07T07-00-00Z`) | **A** (user's choice; `pgsty/silo` confirmed) |
| TD-03 | Backend | S3 client library | A (AWS SDK v3 + presigner) | **A** (user's choice) |
| TD-04 | Backend | Presigning endpoint — internal vs public host | A (two clients: internal I/O, public signing) | **A** (user's choice) |
| TD-05 | Backend | Bucket and object key layout | A (one private bucket, `videos/{videoId}/…`) | **A** (user's choice) |
| TD-06 | Backend | Bucket provisioning and CORS | A (Compose init service with `mcli`, per-bucket CORS) | **A** (user's choice) |
| TD-07 | Cross-layer | Upload protocol for 10 GB | A (presigned multipart, direct to storage) | **A** (user's choice) |
| TD-08 | Cross-layer | Part size, size limit, part-URL policy | A (fixed 64 MiB, batched ~1 h URLs, 10 GiB verified at Complete) | **A** (user's choice) |
| TD-09 | Backend | Abandoned upload / stale draft cleanup | A (BullMQ job scheduler sweeper + storage expiry backstop) | **A** (user's choice) |
| TD-10 | Cross-layer | Video status lifecycle and draft pre-registration | A (`draft → processing → ready \| failed`) | **A** (user's choice) |
| TD-11 | Backend | Processing failure handling | A (BullMQ dedup/retries/unrecoverable + reconciliation sweep) | **A** (user's choice) |
| TD-12 | Backend | Video worker runtime topology | A (separate Compose service, same image, Nest app context) | **A** (user's choice) |
| TD-13 | Backend | Media tooling (metadata + thumbnail) | A (spawn system `ffprobe`/`ffmpeg`) | **A** (user's choice) |
| TD-14 | Backend | Worker access to the source object | A (presigned GET URL as ffmpeg input) | **A** (user's choice) |
| TD-15 | Cross-layer | Accepted input formats and playback compatibility | A (browser-playable allowlist via ffprobe) | **A** (user's choice) |
| TD-16 | Cross-layer | Unique public video identifier | B (11-char base64url `public_id`, unique index) | **B** (user's choice) |
| TD-17 | Cross-layer | Streaming and download delivery | A (presigned GET URLs; storage serves Range/206) | **A** (user's choice) |
| TD-18 | Backend | Test infrastructure for storage/queue/media | A (real Compose infra, test bucket + queue prefix) | **A** (user's choice) |

---

## Notes for downstream pipeline

- **TD dependencies:** TD-04 → TD-03. TD-06 → TD-02 (per-bucket CORS needs SILO ≥ 20260903; otherwise TD-06 C). TD-08 → TD-07. TD-09 → TD-01 + TD-07. TD-11 → TD-01 + TD-10. TD-13/TD-14 → TD-12. TD-17 → TD-04 + TD-05 + TD-16. TD-18 → TD-06 + TD-12.
- **Shared scheduler:** TD-09 (stale-draft sweep) and TD-11 (reconciliation of stuck `processing`) are both periodic sweeps and can share one BullMQ job scheduler and job type.
- **Compose additions implied by the recommendations** (in `nestjs-project/compose.yaml`): `redis` (fixed tag, `noeviction`, AOF), `storage` (SILO fixed tag, healthcheck `silo healthcheck ready`, `MINIO_API_STALE_UPLOADS_EXPIRY` > app TTL), `storage-init` (one-shot bucket + CORS), `video-worker` (same build as `nestjs-api`, worker entrypoint). `Dockerfile.dev` gains `ffmpeg`. The developer's local `compose.override.yaml` will need alternative published ports for storage (and `S3_PUBLIC_ENDPOINT` must follow them).
- **Out of scope / deferred:** visibility and publish flow (Phase 04); custom thumbnail upload (Phase 04); transcoding and HLS/DASH (future enhancement, TD-15/TD-17); upload/player UI (frontend, later phases); updating the testing guide's object-storage strategy (follow-up task, TD-18).

## Sources consulted

- npm registry (2026-12-07): `@nestjs/bullmq` 12.0.2 peers (`@nestjs/core ^10 || ^11 || ^12`, `bullmq ^3…^6`); `bullmq` 6.7.13 (6.0.0 released 2026-07-30; optional `pg`/`ioredis`/`redis` peers); `@aws-sdk/client-s3` 3.1186.0; `minio` 8.0.7; `pg-boss` 12.41.0; `fluent-ffmpeg` 2.1.3 marked deprecated; `nanoid` 6.0.2 (`type: module`); `@nestjs/core` latest 12.6.3.
- GitHub API: `minio/minio` archived; `fluent-ffmpeg/node-fluent-ffmpeg` archived (2025-05-22); `pgsty/minio` → redirects to `pgsty/silo` (releases through `RELEASE.2026-12-07T07-00-00Z`).
- Docker Hub: `pgsty/minio` newest tag `RELEASE.2026-08-04T00-00-00Z`; `pgsty/silo` `RELEASE.2026-12-07T07-00-00Z`; `pgsty/mc` same release; `redis` 8.12.1 (2026-12-05).
- SILO docs — [Download & Install](https://silo.pgsty.com/download/) (Compose example, `MINIO_ROOT_*`, `silo healthcheck ready`); [S3 API compatibility](https://silo.pgsty.com/reference/s3-api-compatibility/) (BucketCORS since `RELEASE.2026-09-03T13-18-01Z`; `AbortIncompleteMultipartUpload` lifecycle not supported); [mc cors](https://silo.pgsty.com/reference/minio-mc/mc-cors/) (per-bucket CORS XML, `ExposeHeader ETag`). Source: `internal/config/api/api.go` (`MINIO_API_STALE_UPLOADS_EXPIRY` default `24h`, cleanup interval `6h`, `MINIO_API_CORS_ALLOW_ORIGIN` default `*`); `cmd/api-router.go` `corsHandler` (exposes `ETag`).
- BullMQ docs (Context7 `/websites/bullmq_io`) — [Going to production](https://docs.bullmq.io/guide/going-to-production) (`maxmemory-policy noeviction`, AOF); [Stalled jobs](https://docs.bullmq.io/guide/jobs/stalled) (`maxStalledCount` default 1, event-loop blocking causes stalls); [Migrate v5 → v6](https://docs.bullmq.io/guide/migrations/migrate-from-v5-to-v6); [PostgreSQL backend](https://docs.bullmq.io/guide/postgresql); [Job schedulers](https://docs.bullmq.io/guide/job-schedulers) (`upsertJobScheduler`).
- NestJS docs (Context7 `/nestjs/docs.nestjs.com`, master = v12; v11 not indexed): Queues (`@nestjs/bullmq`, sandboxed processors without DI), Standalone applications (`createApplicationContext`). Mismatch flagged in the header note.
- AWS SDK JS v3 (Context7 `/aws/aws-sdk-js-v3`): presigner forces `UNSIGNED-PAYLOAD`; `requestChecksumCalculation` `WHEN_REQUIRED` vs `WHEN_SUPPORTED` (issue #6810).
- AWS S3 docs — [Multipart upload limits](https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html) (5 MiB–5 GiB parts, 10,000 parts, no minimum on last part); [Presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html) (SigV4 max 7 days).
- Debian sources: `ffmpeg` 7:5.1.9-0+deb12u1 in bookworm (base of `node:25.6.0-slim`, verified in the built `nestjs-api` image).
