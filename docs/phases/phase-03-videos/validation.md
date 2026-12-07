---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-07T19:23:29-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-07T19:21:51-03:00"
issues:
  - id: IC-1
    status: resolved
    summary: "TD-01 Libraries is '—' but its Recommendation pins @nestjs/bullmq + bullmq"
    resolved_by: phase-03-videos/TD-01
  - id: AMB-1
    status: resolved
    summary: "Who may stream/download a video in Phase 03 (drafts only; visibility is Ph04)"
    resolved_by: phase-03-videos/TD-17
  - id: AMB-2
    status: resolved
    summary: "'metadados' unspecified — which fields beyond duration are persisted"
    resolved_by: phase-03-videos/TD-13
  - id: AMB-3
    status: resolved
    summary: "Affected subprojects unstated; how upload/streaming deliverables are proven"
    resolved_by: clarification
  - id: OQ-1
    status: resolved
    summary: "phase-03-videos/TD-03 pending — S3 Client Library"
    resolved_by: phase-03-videos/TD-03
  - id: OQ-2
    status: resolved
    summary: "phase-03-videos/TD-04 pending — Presigning Endpoint, Internal vs Public Host"
    resolved_by: phase-03-videos/TD-04
  - id: OQ-3
    status: resolved
    summary: "phase-03-videos/TD-05 pending — Bucket and Object Key Layout"
    resolved_by: phase-03-videos/TD-05
  - id: OQ-4
    status: resolved
    summary: "phase-03-videos/TD-06 pending — Bucket Provisioning and CORS Configuration"
    resolved_by: phase-03-videos/TD-06
  - id: OQ-5
    status: resolved
    summary: "phase-03-videos/TD-07 pending — Upload Protocol for Files up to 10 GB"
    resolved_by: phase-03-videos/TD-07
  - id: OQ-6
    status: resolved
    summary: "phase-03-videos/TD-08 pending — Part Size, Upload Size Limit, Part-URL Presign"
    resolved_by: phase-03-videos/TD-08
  - id: OQ-7
    status: resolved
    summary: "phase-03-videos/TD-09 pending — Cleanup of Abandoned Uploads and Stale Drafts"
    resolved_by: phase-03-videos/TD-09
  - id: OQ-8
    status: resolved
    summary: "phase-03-videos/TD-10 pending — Video Status Lifecycle and Draft Pre-registration"
    resolved_by: phase-03-videos/TD-10
  - id: OQ-9
    status: resolved
    summary: "phase-03-videos/TD-11 pending — Processing Failure Handling"
    resolved_by: phase-03-videos/TD-11
  - id: OQ-10
    status: resolved
    summary: "phase-03-videos/TD-12 pending — Video Worker Runtime Topology"
    resolved_by: phase-03-videos/TD-12
  - id: OQ-11
    status: resolved
    summary: "phase-03-videos/TD-13 pending — Media Tooling (Metadata and Thumbnail)"
    resolved_by: phase-03-videos/TD-13
  - id: OQ-12
    status: resolved
    summary: "phase-03-videos/TD-14 pending — How the Worker Reads the Source Object"
    resolved_by: phase-03-videos/TD-14
  - id: OQ-13
    status: resolved
    summary: "phase-03-videos/TD-15 pending — Accepted Input Formats and Playback Compatibility"
    resolved_by: phase-03-videos/TD-15
  - id: OQ-14
    status: resolved
    summary: "phase-03-videos/TD-16 pending — Unique Public Video Identifier (URL Strategy)"
    resolved_by: phase-03-videos/TD-16
  - id: OQ-15
    status: resolved
    summary: "phase-03-videos/TD-17 pending — Streaming and Download Delivery"
    resolved_by: phase-03-videos/TD-17
  - id: OQ-16
    status: resolved
    summary: "phase-03-videos/TD-18 pending — Test Infra for Storage, Queue and Media Processing"
    resolved_by: phase-03-videos/TD-18
  - id: AMB-4
    status: resolved
    summary: "TTL of presigned GET URLs (streaming, download, worker read) is unspecified"
    resolved_by: phase-03-videos/TD-17
  - id: AMB-5
    status: resolved
    summary: "Presigned URLs used inside Compose (worker, e2e) vs TD-04 public-host signing"
    resolved_by: phase-03-videos/TD-18
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._ The TD-18 revision (test env sets `S3_PUBLIC_ENDPOINT` to the internal storage host) is consistent with TD-04: both S3 clients stay wired, browser-facing URLs still use the public client outside tests, and the worker's source-read URL is still signed with the internal client (TD-04, TD-14). TD-09 (stale drafts marked `failed`) and TD-08 (failed size check at Complete) fill in the `draft → failed` edge of TD-10's lifecycle without contradicting it. Every TD that pins npm packages lists them in its Libraries line.

### Ambiguities

_None._ All 9 capability bullets can be split into concrete SIs. The open parameters (TTLs, part size, size limit, persisted metadata, thumbnail frame policy, access rule for streaming and download) are each set by a TD or a revision.

### Missing Decisions

_None._ All 9 capability bullets map to ≥1 TD in `## Capability Coverage`. The HTTP error format for `nestjs-project` is already set by `phase-02-auth/TD-07`. Decisão #29 (contract sync) does not fire because the UI inventory is deferred. In any case, the FE↔BE contract strategy is inherited from `openapi-docs-nestjs/TD-02`.

### Dependency Gaps

_None._ Phases 01/02 deliver the prerequisites: authenticated users and channels, the error envelope, namespaced config and the TypeORM setup. Inside the phase, the order (storage and queue services → upload/draft → processing/thumbnail → URL → streaming/download) follows the capability list.

### Inherited Constraint Conflicts

_None._ None of the 18 decided current-scope TDs conflicts with an inherited convention or TD. The new env keys (`S3_*`, `UPLOAD_*`, `STREAM_URL_TTL_SECONDS`, `WORKER_SOURCE_URL_TTL_SECONDS`, worker concurrency, Redis) must follow the `registerAs` per-domain config and Joi validation conventions from phase 01, plus the Docker service-name networking rule. The TD-18 test override (`http://storage:9000`) uses the service name, as that rule requires. Direct browser ↔ storage transfer (TD-07, TD-17) is compatible with the strict-BFF model in `phase-02-auth-frontend/TD-01`, which covers NestJS calls only. TD-18's real-infra policy is one of the two options the inherited testing requirement for storage side effects allows ("real capture service or local adapter").

### Unresolved Open Questions

_None._ No TD is `pending`, and the UI inventory has no open questions (inventory deferred).

### UI Coverage Gaps

_None._ The UI inventory is deferred (`_No screen inventory — UI↔API sync deferred._`), so Check 7 does not apply.

_Check 8 (cross-slice coverage) suppressed: Phase 03 has a single slice (`phase-03-videos`). No custom rules loaded (`docs/rules/plan-validate/` absent)._

## Resolved Issues`.

### Ambiguities

_None open._ AMB-1 to AMB-5 resolved — see `## Resolved Issues`.

### Missing Decisions

_None._ All 9 capability bullets map to ≥1 TD in `## Capability Coverage`. The HTTP error format for `nestjs-project` is already set by `phase-02-auth/TD-07`. Decisão #29 (contract sync) does not fire because the UI inventory is deferred, and the FE↔BE contract strategy is in any case inherited from `openapi-docs-nestjs/TD-02`.

### Dependency Gaps

_None._ The prerequisites (authenticated users and channels, the error envelope, namespaced config, TypeORM setup) are delivered by Phases 01/02. Within the phase, the order (storage and queue services → upload/draft → processing/thumbnail → URL → streaming/download) follows the capability list.

### Inherited Constraint Conflicts

_None._ None of the 18 decided current-scope TDs conflicts with an inherited convention or TD. TD-04's `S3_*` env keys, the upload and worker settings (TD-08, TD-12) and the new Redis/storage services must follow the `registerAs` per-domain config + Joi validation conventions (phase 01) and the Docker service-name networking rule. That is compliance, not conflict. Direct browser ↔ storage transfer (TD-07, TD-17) does not break the strict-BFF model inherited from `phase-02-auth-frontend/TD-01`, which governs NestJS calls only. The new endpoints carry the explicit `@nestjs/swagger` decorators required by the `openapi-docs-nestjs/TD-01` revision and the `phase-02-auth/TD-07` error envelope.

### Unresolved Open Questions

_None open._ OQ-1 to OQ-16 resolved — see `## Resolved Issues`.

### UI Coverage Gaps

_None._ UI inventory is deferred (`_No screen inventory — UI↔API sync deferred._`), so Check 7 does not apply.

_Check 8 (cross-slice coverage) suppressed — Phase 03 has a single slice (`phase-03-videos`). No custom rules loaded (`docs/rules/plan-validate/` absent)._

## Resolved Issues

- **IC-1** — TD-01 Libraries was '—' while the Recommendation pins the BullMQ packages. Filled `**Libraries:** @nestjs/bullmq@^12.0.2, bullmq@^6` and appended a `**Revisions:**` entry (decided letter A unchanged; rationale: Libraries line omitted when the decision was recorded). `resolved_by: phase-03-videos/TD-01`.
- **AMB-1** — Who may stream/download in Phase 03. Answer: only `status = ready` videos, reachable by anyone with the unique URL (`public_id`), with no authentication and no ownership check; visibility stays in Phase 04. Recorded as the access rule in TD-17's Decision. `resolved_by: phase-03-videos/TD-17`.
- **AMB-2** — Persisted metadata. Answer: `duration_seconds`, `width`, `height`, `video_codec`, `audio_codec` (nullable), `container_format`, `size_bytes`. Recorded in TD-13's Decision. `resolved_by: phase-03-videos/TD-13`.
- **AMB-3** — Affected subprojects and deliverable verification. Answer: backend only — `nestjs-project` plus new Docker Compose services (`redis`, `storage`, `storage-init`, `video-worker`); `next-frontend` excluded (video UI in Phases 04/05). Each deliverable is proven by e2e tests (scripted multipart client for upload, processing, URL and streaming/download) and by requests in `api.http`. Matches the decisions doc's `_Subprojects in scope:_` header; no TD edit. `resolved_by: clarification`.
- **TD-02 note (side effect of OQ-4)** — choosing TD-06 Option A confirmed the storage image as `pgsty/silo:RELEASE.2026-12-07T07-00-00Z`; recorded as a `**Revisions:**` entry on TD-02 and the ⚠ note marked resolved.
- **OQ-1** — `phase-03-videos/TD-03` decided: S3 Client Library — A (AWS SDK v3 + presigner). `resolved_by: phase-03-videos/TD-03`.
- **OQ-2** — `phase-03-videos/TD-04` decided: Presigning Endpoint — A (two S3 clients, internal I/O + public signing). `resolved_by: phase-03-videos/TD-04`.
- **OQ-3** — `phase-03-videos/TD-05` decided: Bucket and Object Key Layout — A (one private bucket, `videos/{videoId}/…`). `resolved_by: phase-03-videos/TD-05`.
- **OQ-4** — `phase-03-videos/TD-06` decided: Bucket Provisioning and CORS — A (Compose init service with `mcli`, per-bucket CORS; image `pgsty/silo`). `resolved_by: phase-03-videos/TD-06`.
- **OQ-5** — `phase-03-videos/TD-07` decided: Upload Protocol for 10 GB — A (presigned multipart, direct to storage). `resolved_by: phase-03-videos/TD-07`.
- **OQ-6** — `phase-03-videos/TD-08` decided: Part Size, Size Limit, Part-URL Presign — A (fixed 64 MiB, batched ~1 h URLs, 10 GiB verified at Complete). `resolved_by: phase-03-videos/TD-08`.
- **OQ-7** — `phase-03-videos/TD-09` decided: Cleanup of Abandoned Uploads and Stale Drafts — A (BullMQ scheduler sweeper + storage expiry backstop). `resolved_by: phase-03-videos/TD-09`.
- **OQ-8** — `phase-03-videos/TD-10` decided: Video Status Lifecycle — A (`draft → processing → ready | failed`). `resolved_by: phase-03-videos/TD-10`.
- **OQ-9** — `phase-03-videos/TD-11` decided: Processing Failure Handling — A (BullMQ dedup/retries/unrecoverable + reconciliation sweep). `resolved_by: phase-03-videos/TD-11`.
- **OQ-10** — `phase-03-videos/TD-12` decided: Video Worker Runtime Topology — A (separate Compose service, same image, Nest app context). `resolved_by: phase-03-videos/TD-12`.
- **OQ-11** — `phase-03-videos/TD-13` decided: Media Tooling — A (spawn system `ffprobe`/`ffmpeg`). `resolved_by: phase-03-videos/TD-13`.
- **OQ-12** — `phase-03-videos/TD-14` decided: Worker Reads the Source Object — A (presigned GET URL as ffmpeg input). `resolved_by: phase-03-videos/TD-14`.
- **OQ-13** — `phase-03-videos/TD-15` decided: Accepted Input Formats — A (browser-playable allowlist via ffprobe). `resolved_by: phase-03-videos/TD-15`.
- **OQ-14** — `phase-03-videos/TD-16` decided: Unique Public Video Identifier — B (11-char base64url `public_id`, unique index). `resolved_by: phase-03-videos/TD-16`.
- **OQ-15** — `phase-03-videos/TD-17` decided: Streaming and Download Delivery — A (presigned GET URLs; storage serves Range/206). `resolved_by: phase-03-videos/TD-17`.
- **OQ-16** — `phase-03-videos/TD-18` decided: Test Infrastructure — A (real Compose infra, test bucket + queue prefix). `resolved_by: phase-03-videos/TD-18`.
- **AMB-4** — TTL of the presigned GET URLs. Answer: one `STREAM_URL_TTL_SECONDS` (default 21600 = 6 h) for `streamUrl`, `downloadUrl` and `thumbnailUrl`; on expiry the client fetches `GET /videos/:publicId` again and resumes at `currentTime` (a download in progress is unaffected). The worker gets its own `WORKER_SOURCE_URL_TTL_SECONDS` (default 900 = 15 min), signed again per attempt, with the ffprobe/ffmpeg timeout below it. Recorded as `**Revisions:**` entries on TD-17 and TD-14. `resolved_by: phase-03-videos/TD-17` (+ `phase-03-videos/TD-14`).
- **AMB-5** — Presigned URLs used inside Compose. Worker: already decided, no TD edit. TD-04 (worker-side presigns) and TD-14 (signed per attempt) both say the source-read URL is signed with the internal client (`S3_ENDPOINT`). e2e: the test env sets `S3_PUBLIC_ENDPOINT` to the internal storage host (`http://storage:9000`), so the scripted multipart client inside `nestjs-api` reaches every presigned URL. Both clients stay wired, and a unit test checks the public host on browser-facing URLs. Recorded as a `**Revisions:**` entry on TD-18. `resolved_by: phase-03-videos/TD-18`.
