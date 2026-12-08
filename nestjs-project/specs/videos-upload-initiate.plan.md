---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.6
target_file: test/videos-upload-initiate.e2e-spec.ts
---

# POST /videos — Test Plan

## Application Overview

`POST /videos` inicia o upload de um vídeo: pré-cadastra o rascunho (`status = 'draft'`) com `title` aparado, `public_id` de 11 caracteres base64url e `source_key = videos/{id}/source`, e abre o multipart na storage no mesmo request, antes de qualquer byte ser enviado. A rota exige autenticação (guarda global `JwtAuthGuard`). O `ValidationPipe` global rejeita corpo inválido com `400 VALIDATION_ERROR`; o service barra `contentType` fora da allowlist exata (`video/mp4`, `video/quicktime`, `video/webm`) com `422 UNSUPPORTED_FORMAT` e `sizeBytes` acima de `UPLOAD_MAX_SIZE_BYTES` com `422 UPLOAD_TOO_LARGE`, ambos sem tocar a storage nem o banco. A resposta `201` devolve o contrato de partes (`partSizeBytes`, `partCount = ceil(sizeBytes / partSizeBytes)`).

## Test Scenarios

### 1. POST /videos — pré-cadastro do rascunho e início do upload

**Setup:** `beforeAll`: `Test.createTestingModule({ imports: [AppModule] }).compile()`, `createNestApplication()` com o `ValidationPipe` global (`whitelist`, `forbidNonWhitelisted`, `transform`) e os filtros `DomainExceptionFilter` + `ValidationExceptionFilter` de `main.ts`; env de teste (`src/test/test-env.ts`) com `S3_BUCKET` ← `S3_TEST_BUCKET` e `UPLOAD_PART_SIZE_BYTES` = 5242880. `beforeEach`: `cleanAllTables` e um usuário verificado com canal, autenticado para obter `access_token`.

#### 1.1. initiate-cria-rascunho-e-multipart

**Covers AC:** #1, #2
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. POST /videos com `Authorization: Bearer <token>` e body `{ "title": "  Meu vídeo  ", "sizeBytes": 200000000, "contentType": "video/mp4" }`
    - expect: status `201`
    - expect: `publicId` casa `^[A-Za-z0-9_-]{11}$`
    - expect: `title: "Meu vídeo"`, `status: "draft"`, `sizeBytes: 200000000`
    - expect: `partSizeBytes: 5242880` (valor do env de teste) e `partCount: 39`
  2. Consultar a tabela `videos` pelo `public_id` retornado
    - expect: existe uma linha com `title = 'Meu vídeo'`, `status = 'draft'` e `upload_id` não nulo
    - expect: `source_key = 'videos/{id}/source'`, onde `{id}` é o `id` da linha
    - expect: `channel_id` é o canal do usuário autenticado

#### 1.2. rascunhos-em-sequencia-tem-public-ids-distintos

**Covers AC:** #9
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. POST /videos duas vezes em sequência, com o mesmo token e um body válido
    - expect: as duas respostas têm status `201`
    - expect: os dois `publicId` são diferentes
    - expect: a tabela `videos` tem duas linhas `draft` para o canal do usuário

### 2. POST /videos — respostas de erro

**Setup:** mesmo bootstrap do grupo 1; `beforeEach`: `cleanAllTables` e um usuário verificado com canal, autenticado.

#### 2.1. content-type-fora-da-allowlist-retorna-422

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. POST /videos autenticado com `title` e `sizeBytes` válidos e `contentType: "video/x-msvideo"`
    - expect: status `422` com `error: "UNSUPPORTED_FORMAT"`
  2. POST /videos autenticado com `contentType: "video/MP4"` (caixa diferente)
    - expect: status `422` com `error: "UNSUPPORTED_FORMAT"`
  3. Contar as linhas de `videos`
    - expect: nenhuma linha foi criada

#### 2.2. tamanho-acima-do-limite-retorna-422

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. POST /videos autenticado com `{ "title": "Grande", "sizeBytes": 10737418241, "contentType": "video/mp4" }`
    - expect: status `422` com `error: "UPLOAD_TOO_LARGE"`
  2. Contar as linhas de `videos`
    - expect: nenhuma linha foi criada

#### 2.3. title-invalido-retorna-400

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. POST /videos autenticado sem `title` (demais campos válidos)
    - expect: status `400` com `error: "VALIDATION_ERROR"`
  2. POST /videos autenticado com `title: "   "`
    - expect: status `400` com `error: "VALIDATION_ERROR"` (vazio após o trim)
  3. POST /videos autenticado com `title` de 101 caracteres
    - expect: status `400` com `error: "VALIDATION_ERROR"`

#### 2.4. content-type-ausente-ou-nao-string-retorna-400

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. POST /videos autenticado sem `contentType` (demais campos válidos)
    - expect: status `400` com `error: "VALIDATION_ERROR"`
  2. POST /videos autenticado com `contentType: 42`
    - expect: status `400` com `error: "VALIDATION_ERROR"`

#### 2.5. size-zero-ou-propriedade-desconhecida-retorna-400

**Covers AC:** #7
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. POST /videos autenticado com `sizeBytes: 0` (demais campos válidos)
    - expect: status `400` com `error: "VALIDATION_ERROR"`
  2. POST /videos autenticado com body válido mais uma propriedade desconhecida (ex.: `"channelId": "x"`)
    - expect: status `400` com `error: "VALIDATION_ERROR"`

#### 2.6. sem-token-retorna-401

**Covers AC:** #8
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. POST /videos sem cabeçalho `Authorization`, com body válido
    - expect: status `401`
    - expect: nenhuma linha é criada em `videos`
