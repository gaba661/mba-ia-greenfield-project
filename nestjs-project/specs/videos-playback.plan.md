---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.14
target_file: test/videos-playback.e2e-spec.ts
---

# GET /videos/:publicId — Test Plan

## Application Overview

`GET /videos/:publicId` é a URL única pública do vídeo (`@Public()`, sem dono): para um vídeo `ready`, devolve `title`, os metadados (`durationSeconds`, `width`, `height`, `videoCodec`, `audioCodec`, `containerFormat`, `sizeBytes`) e três URLs pré-assinadas pelo cliente **público** com TTL `STREAM_URL_TTL_SECONDS`: `streamUrl` (GET da `source_key` com `ResponseContentType` mapeado de `container_format` — `video/mp4` para a família MP4/MOV, `video/webm` para `matroska,webm`), `downloadUrl` (mesmo objeto e Content-Type, com `Content-Disposition: attachment; filename="{publicId}.{ext}"`) e `thumbnailUrl` (GET da `thumbnail_key`), mais `urlsExpireAt`. A storage atende `Range`/`206`, então a reprodução começa sem baixar o arquivo inteiro. Vídeos em `draft`, `processing` ou `failed`, e `publicId` inexistente ou malformado, respondem `404 VIDEO_NOT_FOUND`.

## Test Scenarios

### 1. GET /videos/:publicId — streaming, download e thumbnail

**Setup:** `beforeAll`: `Test.createTestingModule({ imports: [AppModule] }).compile()`, `createNestApplication()` com o `ValidationPipe` global e os filtros `DomainExceptionFilter` + `ValidationExceptionFilter` de `main.ts`; env de teste (`src/test/test-env.ts`) com `S3_BUCKET` ← `S3_TEST_BUCKET` e `S3_PUBLIC_ENDPOINT` ← `S3_ENDPOINT` (URLs alcançáveis de dentro do container); fixtures MP4, MOV e WebM gerados por `src/test/media-fixtures.ts`. `beforeEach`: `cleanAllTables`; um usuário com canal; para cada fixture, uma linha `videos` `ready` inserida pelo repositório (metadados preenchidos, `container_format` `mov,mp4,m4a,3gp,3g2,mj2` para MP4/MOV e `matroska,webm` para WebM) e os objetos gravados no bucket de teste com `StorageService.putObject` em `videos/{id}/source` e `videos/{id}/thumbnail.jpg`. Nenhuma requisição leva `Authorization`.

#### 1.1. video-ready-anonimo-retorna-metadados-e-urls

**Covers AC:** #1, #6
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. GET /videos/:publicId do vídeo MP4 `ready`, sem token
    - expect: status `200`
    - expect: `publicId`, `title`, `status: "ready"` e os metadados `durationSeconds`, `width`, `height`, `videoCodec`, `audioCodec`, `containerFormat`, `sizeBytes` iguais aos da linha
    - expect: `streamUrl`, `downloadUrl` e `thumbnailUrl` são strings não vazias
    - expect: `urlsExpireAt` é um ISO-8601 cerca de `STREAM_URL_TTL_SECONDS` (21600 s) à frente do momento da requisição
    - expect: as três URLs começam com o host de `S3_PUBLIC_ENDPOINT`

#### 1.2. stream-url-atende-range-com-content-type-mapeado

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. GET /videos/:publicId do vídeo MP4 e `GET` na `streamUrl` com `Range: bytes=0-1023`
    - expect: a storage responde `206` com 1024 bytes
    - expect: `Content-Type: video/mp4`
  2. Repetir com o vídeo MOV
    - expect: `206` com 1024 bytes e `Content-Type: video/mp4`
  3. Repetir com o vídeo WebM
    - expect: `206` com 1024 bytes e `Content-Type: video/webm`

#### 1.3. download-url-entrega-arquivo-como-anexo

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. GET /videos/:publicId do vídeo MP4 e `GET` na `downloadUrl`
    - expect: a storage responde `200`
    - expect: `Content-Disposition: attachment; filename="<publicId>.mp4"`
    - expect: o `Content-Type` é o mesmo da `streamUrl` (`video/mp4`)
    - expect: o corpo tem o tamanho do arquivo inteiro do fixture
  2. Repetir com o vídeo WebM
    - expect: `Content-Disposition: attachment; filename="<publicId>.webm"` e `Content-Type: video/webm`

#### 1.4. thumbnail-url-entrega-jpeg

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. GET /videos/:publicId do vídeo MP4 e `GET` na `thumbnailUrl`
    - expect: a storage responde `200`
    - expect: `Content-Type: image/jpeg`

### 2. GET /videos/:publicId — vídeos não expostos

**Setup:** mesmo bootstrap do grupo 1; `beforeEach`: `cleanAllTables`, um usuário com canal e três linhas `videos` inseridas pelo repositório, em `draft`, `processing` e `failed`.

#### 2.1. video-nao-ready-inexistente-ou-malformado-retorna-404

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-08T01:43:18Z

**Steps:**
  1. GET /videos/:publicId de cada um dos vídeos em `draft`, `processing` e `failed`, sem token
    - expect: as três respostas têm status `404` com `error: "VIDEO_NOT_FOUND"`
  2. GET /videos/:publicId com um `publicId` bem formado que não existe (11 caracteres base64url)
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  3. GET /videos/abc (malformado)
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
