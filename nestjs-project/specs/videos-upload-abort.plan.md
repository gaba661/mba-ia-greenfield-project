---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.9
target_file: test/videos-upload-abort.e2e-spec.ts
---

# DELETE /videos/:publicId/upload — Test Plan

## Application Overview

`DELETE /videos/:publicId/upload` permite ao dono abortar explicitamente um upload em andamento. O service carrega o rascunho do dono, chama `AbortMultipartUpload` com o `UploadId` e a `source_key` da linha (um `NoSuchUpload` é ignorado, então a chamada é idempotente na storage) e faz a transição condicional `draft → failed` com `failure_reason = 'UPLOAD_ABORTED'` e `upload_id = null`. A linha é mantida como trilha auditável (excluir é da Fase 04). Responde `204` sem corpo. Abort repetido → `409 VIDEO_NOT_IN_DRAFT`; não dono → `404 VIDEO_NOT_FOUND`; sem token → `401`.

## Test Scenarios

### 1. Abort explícito do upload

**Setup:** `beforeAll`: `Test.createTestingModule({ imports: [AppModule] }).compile()`, `createNestApplication()` com o `ValidationPipe` global e os filtros `DomainExceptionFilter` + `ValidationExceptionFilter` de `main.ts`; env de teste (`src/test/test-env.ts`) com `S3_BUCKET` ← `S3_TEST_BUCKET`, `S3_PUBLIC_ENDPOINT` ← `S3_ENDPOINT` e `UPLOAD_PART_SIZE_BYTES` = 5242880. `beforeEach`: `cleanAllTables`; um dono verificado com canal, autenticado; um rascunho criado via `POST /videos` com `sizeBytes: 10485760` (`partCount: 2`); URLs das partes 1 e 2 emitidas e a parte 1 enviada com `PUT`.

#### 1.1. abort-pelo-dono-marca-failed

**Covers AC:** #1, #2
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. Guardar o `upload_id` da linha do rascunho e fazer DELETE /videos/:publicId/upload com o token do dono
    - expect: status `204` sem corpo
  2. Consultar a linha do vídeo
    - expect: `status = 'failed'`, `failure_reason = 'UPLOAD_ABORTED'` e `upload_id` nulo
    - expect: a linha ainda existe (não é apagada)
  3. `StorageService.listUploadedParts`/`listParts` com a `source_key` e o `upload_id` guardado
    - expect: a storage não lista mais as partes e falha com `NoSuchUpload` (`StorageUploadNotFoundError`)

#### 1.2. put-em-url-emitida-antes-do-abort-e-rejeitado

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. DELETE /videos/:publicId/upload pelo dono
    - expect: status `204`
  2. `PUT` de bytes na URL da parte 2, emitida antes do abort
    - expect: a storage responde `404` (`NoSuchUpload`)

#### 1.3. abort-repetido-retorna-409

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. DELETE /videos/:publicId/upload pelo dono
    - expect: status `204`
  2. Repetir DELETE /videos/:publicId/upload pelo dono
    - expect: status `409` com `error: "VIDEO_NOT_IN_DRAFT"`

### 2. Abort explícito — respostas de erro

**Setup:** mesmo bootstrap do grupo 1; `beforeEach`: `cleanAllTables`, dono com canal e rascunho de `partCount: 2`, e um segundo usuário verificado com canal, autenticado.

#### 2.1. nao-dono-retorna-404-e-mantem-draft

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. DELETE /videos/:publicId/upload com o token do outro usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  2. Consultar a linha do vídeo
    - expect: o vídeo continua `status = 'draft'` com `upload_id` não nulo

#### 2.2. sem-token-retorna-401

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. DELETE /videos/:publicId/upload sem cabeçalho `Authorization`
    - expect: status `401`
    - expect: o vídeo continua `draft`
