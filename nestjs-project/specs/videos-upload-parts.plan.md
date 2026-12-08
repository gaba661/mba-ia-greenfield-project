---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.7
target_file: test/videos-upload-parts.e2e-spec.ts
---

# POST /videos/:publicId/upload/part-urls e GET /videos/:publicId/upload/parts — Test Plan

## Application Overview

As duas rotas dão suporte ao upload de até 10 GB sem passar bytes pela API. `POST …/upload/part-urls` emite um lote de URLs pré-assinadas de `UploadPart` (assinadas pelo cliente público, válidas por `UPLOAD_PART_URL_TTL_SECONDS`) para a `source_key` e o `upload_id` da linha do dono — nunca vindos do cliente. `GET …/upload/parts` lista as partes que a storage já recebeu, para retomar um upload interrompido. Ambas são só do dono e só em `draft`: não dono ou `publicId` malformado recebem `404 VIDEO_NOT_FOUND` (sem revelar existência), vídeo fora de `draft` recebe `409 VIDEO_NOT_IN_DRAFT`. Se a storage não conhece mais o `UploadId`, `GET …/upload/parts` marca o vídeo `failed`/`UPLOAD_EXPIRED` e responde `409 UPLOAD_EXPIRED`.

## Test Scenarios

### 1. URLs de parte e retomada do upload

**Setup:** `beforeAll`: `Test.createTestingModule({ imports: [AppModule] }).compile()`, `createNestApplication()` com o `ValidationPipe` global e os filtros `DomainExceptionFilter` + `ValidationExceptionFilter` de `main.ts`; env de teste (`src/test/test-env.ts`) com `S3_BUCKET` ← `S3_TEST_BUCKET`, `S3_PUBLIC_ENDPOINT` ← `S3_ENDPOINT` (URLs pré-assinadas alcançáveis de dentro do container) e `UPLOAD_PART_SIZE_BYTES` = 5242880. `beforeEach`: `cleanAllTables`; um dono verificado com canal, autenticado; um rascunho criado via `POST /videos` com `sizeBytes: 10485760` e `contentType: "video/mp4"` (`partCount: 2`). `afterEach`: abortar o multipart restante no bucket de teste.

#### 1.1. dono-recebe-lote-de-urls-de-parte

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. POST /videos/:publicId/upload/part-urls com o token do dono e body `{ "partNumbers": [1, 2] }`
    - expect: status `200`
    - expect: `parts` tem duas entradas `{ partNumber, url }`, com `partNumber` 1 e 2
    - expect: `expiresAt` é um ISO-8601 cerca de `UPLOAD_PART_URL_TTL_SECONDS` (3600 s) à frente do momento da requisição

#### 1.2. put-na-url-de-parte-retorna-etag

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. POST …/upload/part-urls pelo dono com `{ "partNumbers": [1] }`
    - expect: status `200` com a `url` da parte 1
  2. `PUT` de 5242880 bytes direto na `url` retornada (sem passar pela API)
    - expect: a storage responde `200`
    - expect: a resposta traz o cabeçalho `ETag`

#### 1.3. lista-partes-ja-recebidas-para-retomar

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. Emitir a URL da parte 1 e fazer o `PUT` dos bytes, guardando o `ETag`
    - expect: a storage responde `200` com `ETag`
  2. GET /videos/:publicId/upload/parts com o token do dono
    - expect: status `200` com `publicId`, `partSizeBytes: 5242880` e `partCount: 2`
    - expect: `uploadedParts` contém `partNumber: 1` com o mesmo `etag` do `PUT` e `sizeBytes: 5242880`
    - expect: `uploadedParts` está em ordem crescente de `partNumber`

### 2. URLs de parte e retomada — respostas de erro

**Setup:** mesmo bootstrap do grupo 1; `beforeEach`: `cleanAllTables`, dono com canal e rascunho de `partCount: 2`, e um segundo usuário verificado com canal, autenticado.

#### 2.1. numeros-de-parte-invalidos

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. POST …/upload/part-urls pelo dono com `{ "partNumbers": [3] }` (`partCount + 1`)
    - expect: status `422` com `error: "INVALID_UPLOAD_PARTS"`
  2. POST …/upload/part-urls pelo dono com 101 itens em `partNumbers`
    - expect: status `400` com `error: "VALIDATION_ERROR"`
  3. POST …/upload/part-urls pelo dono com `{ "partNumbers": [1, 1] }`
    - expect: status `400` com `error: "VALIDATION_ERROR"`

#### 2.2. nao-dono-ou-public-id-malformado-retorna-404

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. POST …/upload/part-urls do rascunho com o token do outro usuário e `{ "partNumbers": [1] }`
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  2. GET …/upload/parts do rascunho com o token do outro usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  3. POST /videos/abc/upload/part-urls e GET /videos/abc/upload/parts com o token do dono
    - expect: as duas respostas têm status `404` com `error: "VIDEO_NOT_FOUND"`

#### 2.3. video-fora-de-draft-retorna-409

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. Atualizar a linha do rascunho para `status = 'processing'` direto pelo repositório
    - expect: a linha está em `processing`
  2. POST …/upload/part-urls pelo dono com `{ "partNumbers": [1] }`
    - expect: status `409` com `error: "VIDEO_NOT_IN_DRAFT"`
  3. GET …/upload/parts pelo dono
    - expect: status `409` com `error: "VIDEO_NOT_IN_DRAFT"`

#### 2.4. upload-abortado-na-storage-retorna-409-expirado

**Covers AC:** #7
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. Abortar o multipart direto na storage (`StorageService.abortMultipartUpload` com a `source_key` e o `upload_id` da linha)
    - expect: o abort na storage conclui sem erro
  2. GET …/upload/parts pelo dono
    - expect: status `409` com `error: "UPLOAD_EXPIRED"`
  3. Consultar a linha do vídeo
    - expect: `status = 'failed'`, `failure_reason = 'UPLOAD_EXPIRED'` e `upload_id` nulo
