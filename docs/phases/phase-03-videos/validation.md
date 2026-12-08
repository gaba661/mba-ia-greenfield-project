---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-07T22:29:52-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-07T22:29:13-03:00"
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
  - id: AMB-6
    status: resolved
    summary: "TD-15: container_format → Content-Type mapping undefined (mp4/mov look alike)"
    resolved_by: phase-03-videos/TD-15
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._ The two AMB-6 revisions agree with each other and with the TDs around them. TD-15 maps the `mov,mp4,…` family to `video/mp4` and `matroska,webm` to `video/webm`, and throws on anything else. TD-17 applies that result as `ResponseContentType` on `streamUrl` and `downloadUrl`, and `downloadUrl` keeps `ResponseContentDisposition: attachment`. The mapping matches the three types initiate accepts (`video/mp4`, `video/quicktime`, `video/webm`, TD-15 first revision): QuickTime is served as `video/mp4`, which is consistent because ffprobe reports the same `format_name` for both. `container_format` keeps the raw value, so no column is added beyond TD-05 (`source_key`, `thumbnail_key`) and TD-10 (`title`). TD-17's statement that "the storage object carries no reliable Content-Type" fits TD-15's rule that the initiate `contentType` is not stored. No TD has `Scope: Frontend`, so the orphan check does not fire.

### Ambiguities

_None._ The 9 capability bullets break down into concrete SIs. TTLs (AMB-4), presigning inside Compose (AMB-5) and the delivery Content-Type (AMB-6) are resolved.

### Missing Decisions

_None._ All 9 capability bullets map to ≥1 TD in `## Capability Coverage`. The HTTP error format for `nestjs-project` comes from `phase-02-auth/TD-07`, and the 400 `VALIDATION_ERROR` and 422 `UNSUPPORTED_FORMAT` responses (TD-15) follow it. Decisão #29 (contract sync) does not fire, because the UI inventory is deferred.

### Dependency Gaps

_None._ Phases 01/02 deliver the prerequisites: authenticated users and channels, the JWT guard, the error format, namespaced config and the TypeORM setup. Inside the phase, the order follows the capability list: storage and queue → upload/draft → processing/thumbnail → URL → streaming/download. The Content-Type mapping (TD-15) depends only on `container_format`, which the processing step writes before delivery reads it.

### Inherited Constraint Conflicts

_None._ The `title` (TD-10) and `contentType` (TD-15) checks use class-validator, as `phase-02-auth/TD-06` requires. The 400/422 responses use the `phase-02-auth/TD-07` format. The new env keys (`STREAM_URL_TTL_SECONDS`, `WORKER_SOURCE_URL_TTL_SECONDS`, `UPLOAD_*`, `S3_*`) follow `registerAs` + Joi (phase 01) and the Docker service-name rule. Direct browser ↔ storage transfer is compatible with the strict-BFF model in `phase-02-auth-frontend/TD-01`.

### Unresolved Open Questions

_None._ No TD is `pending`. The UI inventory is deferred, so it has no open questions.

### UI Coverage Gaps

_None._ The UI inventory is deferred (`_No screen inventory — UI↔API sync deferred._`), so Check 7 does not apply.

_Check 8 (cross-slice coverage) was skipped: Phase 03 has a single slice (`phase-03-videos`). No custom rules were loaded (`docs/rules/plan-validate/` does not exist)._

## Resolved Issues`.

### Missing Decisions

_None._ All 9 capability bullets map to ≥1 TD in `## Capability Coverage`. The HTTP error format for `nestjs-project` already comes from `phase-02-auth/TD-07`, and the new 400 `VALIDATION_ERROR` and 422 `UNSUPPORTED_FORMAT` codes (TD-15) follow that format. Decisão #29 (contract sync) does not fire, because the UI inventory is deferred.

### Dependency Gaps

_None._ Phases 01/02 deliver the prerequisites: authenticated users and channels, the error format, namespaced config and the TypeORM setup. Inside the phase, the order follows the capability list: storage and queue → upload/draft → processing/thumbnail → URL → streaming/download. The new `title`, `source_key` and `thumbnail_key` columns belong to the draft entity created in the upload/draft step.

### Inherited Constraint Conflicts

_None._ The `title` (TD-10) and `contentType` (TD-15) checks use class-validator, as `phase-02-auth/TD-06` requires. The 400/422 responses use the `phase-02-auth/TD-07` error format. The new columns ship through migrations, consistent with the inherited `synchronize: false` convention. The earlier findings still hold: the env keys follow `registerAs` + Joi (phase 01) and the Docker service-name rule, and direct browser ↔ storage transfer is compatible with the strict-BFF model in `phase-02-auth-frontend/TD-01`.

### Unresolved Open Questions

_None._ No TD is `pending`. The UI inventory is deferred, so it has no open questions.

### UI Coverage Gaps

_None._ The UI inventory is deferred (`_No screen inventory — UI↔API sync deferred._`), so Check 7 does not apply.

_Check 8 (cross-slice coverage) was skipped: Phase 03 has a single slice (`phase-03-videos`). No custom rules were loaded (`docs/rules/plan-validate/` does not exist)._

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
- **AMB-6** — `container_format` → Content-Type mapping. Answer (a): a fixed mapping in one pure function of the videos module — the `mov,mp4,…` family → `video/mp4` (ffprobe cannot tell MP4 from MOV; browsers play both as `video/mp4`), `matroska,webm` → `video/webm`, any other value throws (only these two can reach `ready`). `container_format` keeps the raw `format_name`; no new column. Applied as `ResponseContentType` on the presigned `streamUrl`/`downloadUrl`. Recorded as `**Revisions:**` entries on TD-15 and TD-17. `resolved_by: phase-03-videos/TD-15` (+ `phase-03-videos/TD-17`).
