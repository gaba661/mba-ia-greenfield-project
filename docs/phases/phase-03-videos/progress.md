# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 3/15 completed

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
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.5 — QueueModule: BullMQ, filas de vídeo e produtor de processamento
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.6 — Endpoint POST /videos (pré-cadastro do rascunho e início do upload)
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.7 — Endpoints de URLs de parte e retomada do upload
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.8 — Endpoint POST /videos/:publicId/upload/complete
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.9 — Endpoint DELETE /videos/:publicId/upload (abort explícito)
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.10 — Adaptadores de mídia: MediaProbe, ThumbnailRenderer e allowlist de reprodução
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.11 — VideoProcessor: processamento automático e geração de thumbnail
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.12 — Varredura horária: rascunhos abandonados e reconciliação de processamento
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.13 — Entrypoint do worker e serviço Compose `video-worker`
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.14 — Endpoint GET /videos/:publicId (streaming, download e thumbnail)
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.15 — Fluxo ponta a ponta: upload multipart, processamento, URL única e streaming
- **Status:** pending
- **Tests:** —
- **Observations:** none
