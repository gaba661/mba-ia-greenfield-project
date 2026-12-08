---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.8
target_file: test/videos-upload-complete.e2e-spec.ts
---

# POST /videos/:publicId/upload/complete — Test Plan

## Application Overview

`POST /videos/:publicId/upload/complete` conclui o upload do dono e entrega o vídeo ao processamento automático. A ordem é: validar que a lista de partes cobre `1..partCount` uma vez cada → `CompleteMultipartUpload` na `source_key` da linha → `HeadObject` → conferir que o tamanho real é o declarado → transição condicional `draft → processing` (grava `size_bytes`, zera `upload_id`) → enfileirar o job `process` na fila `video-processing` com `jobId = id` do vídeo. Responde `202 { publicId, status: "processing" }`. Lista de partes incompleta ou ETag errado → `422 INVALID_UPLOAD_PARTS` com o vídeo ainda em `draft`; tamanho real diferente do declarado → objeto apagado, vídeo `failed`/`UPLOAD_SIZE_MISMATCH` e `422 UPLOAD_SIZE_MISMATCH`; Complete repetido → `409 VIDEO_NOT_IN_DRAFT`; não dono → `404 VIDEO_NOT_FOUND`.

## Test Scenarios

### 1. Conclusão do upload e disparo do processamento

**Setup:** `beforeAll`: `Test.createTestingModule({ imports: [AppModule] }).compile()`, `createNestApplication()` com o `ValidationPipe` global e os filtros `DomainExceptionFilter` + `ValidationExceptionFilter` de `main.ts`; env de teste (`src/test/test-env.ts`) com `S3_BUCKET` ← `S3_TEST_BUCKET`, `S3_PUBLIC_ENDPOINT` ← `S3_ENDPOINT`, `BULLMQ_PREFIX` ← `test` e `UPLOAD_PART_SIZE_BYTES` = 5242880; a fila `video-processing` obtida por `getQueueToken('video-processing')`. `beforeEach`: `cleanAllTables`, `obliterate` da fila de teste; um dono verificado com canal, autenticado; um rascunho criado via `POST /videos` com `sizeBytes: 10485760` (`partCount: 2`), com URLs das partes 1 e 2 emitidas via `POST …/upload/part-urls`.

#### 1.1. complete-dispara-processamento

**Covers AC:** #1, #2
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. `PUT` de 5242880 bytes em cada uma das duas URLs de parte, guardando os `ETag`
    - expect: a storage responde `200` com `ETag` nas duas partes
  2. POST /videos/:publicId/upload/complete pelo dono com `{ "parts": [{ "partNumber": 1, "etag": "<e1>" }, { "partNumber": 2, "etag": "<e2>" }] }`
    - expect: status `202` com `{ "publicId": "<id>", "status": "processing" }`
  3. Consultar a linha do vídeo
    - expect: `status = 'processing'`, `size_bytes = 10485760` e `upload_id` nulo
  4. Buscar na fila `video-processing` o job com `id` igual ao `id` interno do vídeo
    - expect: o job existe e tem nome `process`

#### 1.2. complete-repetido-retorna-409-sem-novo-job

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. Enviar as duas partes e concluir com sucesso
    - expect: status `202`
  2. Repetir POST …/upload/complete pelo dono com a mesma lista de partes
    - expect: status `409` com `error: "VIDEO_NOT_IN_DRAFT"`
  3. Contar os jobs `process` da fila `video-processing` para esse vídeo
    - expect: existe exatamente um job

### 2. Conclusão do upload — respostas de erro

**Setup:** mesmo bootstrap do grupo 1; `beforeEach`: `cleanAllTables`, `obliterate` da fila de teste, dono com canal e rascunho de `partCount: 2` com URLs de parte emitidas, e um segundo usuário verificado com canal, autenticado.

#### 2.1. tamanho-menor-que-o-declarado-retorna-422

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. `PUT` de 5242880 bytes na parte 1 e de 1048576 bytes na parte 2 (total menor que os 10485760 declarados), guardando os `ETag`
    - expect: a storage responde `200` com `ETag` nas duas partes
  2. POST …/upload/complete pelo dono com as duas partes e seus ETags
    - expect: status `422` com `error: "UPLOAD_SIZE_MISMATCH"`
  3. Consultar a linha do vídeo
    - expect: `status = 'failed'` e `failure_reason = 'UPLOAD_SIZE_MISMATCH'`
  4. `HeadObject` da `source_key` no bucket de teste
    - expect: o objeto não existe mais
  5. Consultar a fila `video-processing`
    - expect: nenhum job foi criado para o vídeo

#### 2.2. lista-de-partes-invalida-mantem-draft

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. Enviar as duas partes com `PUT`, guardando os `ETag`
    - expect: a storage responde `200` com `ETag` nas duas partes
  2. POST …/upload/complete pelo dono com apenas `{ "partNumber": 1, "etag": "<e1>" }` (omite a parte 2)
    - expect: status `422` com `error: "INVALID_UPLOAD_PARTS"`
  3. POST …/upload/complete pelo dono com as duas partes, mas o ETag da parte 2 trocado por um valor errado
    - expect: status `422` com `error: "INVALID_UPLOAD_PARTS"`
  4. Consultar a linha do vídeo
    - expect: o vídeo continua `status = 'draft'` com `upload_id` não nulo

#### 2.3. nao-dono-retorna-404

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. Enviar as duas partes com `PUT`, guardando os `ETag`
    - expect: a storage responde `200` com `ETag` nas duas partes
  2. POST …/upload/complete com o token do outro usuário e a lista completa de partes
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  3. Consultar a linha do vídeo
    - expect: o vídeo continua `draft`
