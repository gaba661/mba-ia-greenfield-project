---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-08T09:01:10-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-08T09:04:03-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-08T08:03:17-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-07T18:37:38-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar no `nestjs-project` (com os novos serviços Compose `redis`, `storage`, `storage-init` e `video-worker`) o serviço de armazenamento de arquivos (vídeos e thumbnails) e o serviço de processamento em segundo plano (filas), permitindo o upload de vídeos de até 10GB sem impacto na performance com pré-cadastro automático do vídeo como rascunho ao iniciar o upload, o processamento automático após o upload (extração de duração e metadados) com geração automática de thumbnail a partir de um frame do vídeo, uma URL única por vídeo sem conflito com outros vídeos, a reprodução via streaming sem necessidade de download completo e o download do vídeo pelo usuário.

---

## Step Implementations

### SI-03.1 — Infra: dependências, namespaces de configuração e validação de env

**Description:** Instala as bibliotecas de fila e storage e cria os namespaces de configuração e as chaves de env validadas que todos os SIs seguintes consomem.

**Technical actions:**

1. Instalar `@nestjs/bullmq@^12.0.2`, `bullmq@^6` (per `phase-03-videos/TD-01`), `@aws-sdk/client-s3@^3.1186.0` e `@aws-sdk/s3-request-presigner@^3.1186.0` (per `phase-03-videos/TD-03`) dentro do container `nestjs-api`.
2. Criar `src/config/storage.config.ts` — `registerAs('storage', …)` com `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET` (chaves canônicas de `phase-03-videos/TD-04`) — e `src/config/queue.config.ts` — `registerAs('queue', …)` com `REDIS_HOST`, `REDIS_PORT`, `BULLMQ_PREFIX` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-18`), seguindo a convenção `registerAs` por domínio (per `phase-01-configuracao-base/TD-03`).
3. Criar `src/config/upload.config.ts` (`UPLOAD_PART_SIZE_BYTES` = 67108864, `UPLOAD_MAX_SIZE_BYTES` = 10737418240, `UPLOAD_PART_URL_TTL_SECONDS` = 3600, `UPLOAD_DRAFT_TTL_HOURS` = 24; per `phase-03-videos/TD-08`, `phase-03-videos/TD-09`) e `src/config/video.config.ts` (`STREAM_URL_TTL_SECONDS` = 21600, `WORKER_SOURCE_URL_TTL_SECONDS` = 900, `MEDIA_PROCESS_TIMEOUT_SECONDS` = 600, `VIDEO_WORKER_CONCURRENCY` = 1, `VIDEO_RECONCILE_AFTER_MINUTES` = 15; per `phase-03-videos/TD-12`, `phase-03-videos/TD-14`, `phase-03-videos/TD-17`); registrar os quatro factories no `load` do `ConfigModule.forRoot` em `src/app.module.ts`.
4. Estender `src/config/env.validation.ts` (Joi, per `phase-01-configuracao-base/TD-02`): `S3_*` obrigatórias (`S3_ENDPOINT`/`S3_PUBLIC_ENDPOINT` como `uri`), `REDIS_HOST` padrão `redis`, `REDIS_PORT` padrão 6379, `BULLMQ_PREFIX` padrão `bull`, `UPLOAD_PART_SIZE_BYTES` ≥ 5242880 (mínimo de parte S3), `STREAM_URL_TTL_SECONDS` ≤ 604800 (limite SigV4) e `MEDIA_PROCESS_TIMEOUT_SECONDS` `less(Joi.ref('WORKER_SOURCE_URL_TTL_SECONDS'))` (per `phase-03-videos/TD-14`).
5. Atualizar `.env.example` e `.env` com as novas chaves usando nomes de serviço Compose (`S3_ENDPOINT=http://storage:9000`, `REDIS_HOST=redis`; `S3_PUBLIC_ENDPOINT=http://localhost:9000` é o host que o navegador alcança) mais `S3_TEST_BUCKET`; criar `src/test/test-env.ts` e registrá-lo em `setupFiles` (jest do `package.json` e `test/jest-e2e.json`) logo após `dotenv/config`, sobrescrevendo no processo de teste `S3_BUCKET` ← `S3_TEST_BUCKET`, `BULLMQ_PREFIX` ← `test`, `S3_PUBLIC_ENDPOINT` ← `S3_ENDPOINT` e `UPLOAD_PART_SIZE_BYTES` ← 5242880 (per `phase-03-videos/TD-18`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `envValidationSchema` | Integration: aceita o env completo com padrões aplicados; rejeita `S3_*` ausente, parte < 5 MiB e `MEDIA_PROCESS_TIMEOUT_SECONDS` ≥ `WORKER_SOURCE_URL_TTL_SECONDS` | `src/config/env.validation.integration-spec.ts` (estender) |

**Dependencies:** none

**Acceptance criteria:**

- Validar o env sem `S3_ENDPOINT` falha com erro que nomeia `S3_ENDPOINT`.
- Validar o env com `MEDIA_PROCESS_TIMEOUT_SECONDS=900` e `WORKER_SOURCE_URL_TTL_SECONDS=900` falha.
- Validar o env só com as chaves obrigatórias resulta em `UPLOAD_MAX_SIZE_BYTES = 10737418240`, `UPLOAD_PART_SIZE_BYTES = 67108864`, `STREAM_URL_TTL_SECONDS = 21600` e `WORKER_SOURCE_URL_TTL_SECONDS = 900`.
- Em um processo Jest, `process.env.S3_BUCKET` é igual a `S3_TEST_BUCKET` e `process.env.BULLMQ_PREFIX` é `test`.

---

### SI-03.2 — Infra: serviços Compose `redis`, `storage` e `storage-init` e ffmpeg na imagem

**Description:** Sobe a infraestrutura nova junto com o backend — fila, storage S3-compatível com buckets e CORS provisionados de forma idempotente — e instala `ffprobe`/`ffmpeg` na imagem compartilhada.

**Technical actions:**

1. Adicionar o serviço `redis` em `nestjs-project/compose.yaml`: imagem `redis:8.12.1` (tag fixa), `command: redis-server --maxmemory-policy noeviction --appendonly yes`, volume nomeado para `/data`, healthcheck `redis-cli ping` (per `phase-03-videos/TD-01`).
2. Adicionar o serviço `storage`: imagem `pgsty/silo:RELEASE.2026-12-07T07-00-00Z` (per `phase-03-videos/TD-02`), `server /data --console-address :9001`, credenciais root iguais a `S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY`, `MINIO_API_STALE_UPLOADS_EXPIRY=48h` (backstop maior que o TTL do app, per `phase-03-videos/TD-09`), portas 9000/9001, volume nomeado e healthcheck HTTP de liveness.
3. Criar `nestjs-project/docker/storage-init.sh` e o serviço one-shot `storage-init` (cliente `mcli` do mesmo fork, tag fixa; `depends_on: storage: service_healthy`): `mcli alias set`, `mcli mb --ignore-existing` para `S3_BUCKET` e `S3_TEST_BUCKET`, CORS por bucket com `AllowedOrigins` de `STORAGE_CORS_ALLOWED_ORIGINS` (padrão `http://localhost:3001`, a origem do `next-frontend`), `AllowedMethods` `GET`, `PUT`, `HEAD`, `AllowedHeaders` `*`, `ExposeHeaders` `ETag` (per `phase-03-videos/TD-06`, `phase-03-videos/TD-18`). Buckets ficam privados (per `phase-03-videos/TD-05`).
4. Fazer `nestjs-api` depender de `redis` (`service_healthy`) e `storage-init` (`service_completed_successfully`); acrescentar `ffmpeg` ao `apt install` de `nestjs-project/Dockerfile.dev` (per `phase-03-videos/TD-12`, `phase-03-videos/TD-13`).
5. Atualizar `nestjs-project/CLAUDE.md` (lista de serviços e checagens de prontidão: `docker compose exec redis redis-cli ping`, health HTTP da `storage`, `docker compose ps -a storage-init` com exit 0) e o `README.md` do subprojeto.

**Tests:** _(empty — Infra)_

**Dependencies:** SI-03.1 — as chaves `S3_*`/`REDIS_*` e `S3_TEST_BUCKET` precisam existir no `.env`

**Acceptance criteria:**

- `docker compose up -d` em ambiente limpo deixa `redis` e `storage` como `healthy` e `storage-init` encerrado com código 0.
- Rodar `docker compose up -d storage-init` de novo encerra com código 0 sem alterar os buckets existentes.
- `docker compose exec redis redis-cli CONFIG GET maxmemory-policy` retorna `noeviction`, e `CONFIG GET appendonly` retorna `yes`.
- Uma requisição `OPTIONS` de preflight ao bucket com `Origin: http://localhost:3001` e `Access-Control-Request-Method: PUT` responde com `Access-Control-Allow-Origin` dessa origem; a resposta de um `PUT` expõe `ETag` em `Access-Control-Expose-Headers`.
- Um `GET` anônimo (sem assinatura) a um objeto do bucket retorna `403`.
- `docker compose exec nestjs-api ffprobe -version` e `ffmpeg -version` encerram com código 0.

---

### SI-03.3 — StorageModule: clientes S3 interno e público e StorageService

**Description:** Entrega o serviço de armazenamento de arquivos como um adaptador agnóstico de domínio sobre a storage S3-compatível, com um cliente para I/O interno e outro só para assinar URLs que o navegador usa.

**Technical actions:**

1. Criar `src/storage/storage.constants.ts` (tokens `INTERNAL_S3_CLIENT`, `PUBLIC_S3_CLIENT`) e `src/storage/storage.module.ts` com dois providers `useFactory` que constroem `S3Client` a partir de `storageConfig` — interno em `S3_ENDPOINT`, público em `S3_PUBLIC_ENDPOINT` —, ambos com `forcePathStyle: true`, `requestChecksumCalculation: 'WHEN_REQUIRED'` e `responseChecksumValidation: 'WHEN_REQUIRED'` (per `phase-03-videos/TD-03`, `phase-03-videos/TD-04`; ver `library-refs.md` → `@aws-sdk/client-s3`). Exportar `StorageService`.
2. Criar `src/storage/storage.service.ts` — métodos de multipart: `createMultipartUpload(key)` → `uploadId` (cliente interno); `presignUploadPart(key, uploadId, partNumber, expiresIn)` (cliente **público**, `getSignedUrl`; ver `library-refs.md` → `@aws-sdk/s3-request-presigner`); `listParts(key, uploadId)`; `completeMultipartUpload(key, uploadId, parts)` (ordena por `PartNumber`); `abortMultipartUpload(key, uploadId)` (idempotente: ignora `NoSuchUpload`) (per `phase-03-videos/TD-07`, `phase-03-videos/TD-08`, `phase-03-videos/TD-09`).
3. Adicionar ao `StorageService` os métodos de objeto: `headObject(key)` → `contentLength`; `deleteObject(key)`; `putObject(key, body, contentType)`; `presignGetObject(key, { signer: 'internal' | 'public', expiresIn, responseContentType?, responseContentDisposition? })` — o host vem sempre do cliente escolhido, nunca reescrito (per `phase-03-videos/TD-04`, `phase-03-videos/TD-14`, `phase-03-videos/TD-17`).
4. Criar `src/storage/storage.errors.ts` com erros tipados e sem vocabulário de vídeo — `StorageUploadNotFoundError` (`NoSuchUpload`) e `StorageInvalidPartsError` (`InvalidPart`, `InvalidPartOrder`, `EntityTooSmall`) — e traduzir as exceções do SDK neles dentro do `StorageService`, para que os serviços de domínio mapeiem para o Error Catalog sem conhecer o SDK.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageModule` | Unit: compilation test (dois clientes resolvidos) | `src/storage/storage.module.spec.ts` |
| `StorageService` (presign) | Unit: real lib com config de teste — URL de `UploadPart`/`GetObject` público carrega o host de `S3_PUBLIC_ENDPOINT`, a interna carrega `S3_ENDPOINT`; `X-Amz-Expires` igual ao `expiresIn`; `response-content-type` assinado quando `responseContentType` é passado; nenhum parâmetro de checksum assinado na URL de parte (per `phase-03-videos/TD-18`) | `src/storage/storage.service.spec.ts` |
| `StorageService` (I/O) | Integration: storage real no bucket de teste — roundtrip multipart com `PUT` nas URLs pré-assinadas, `listParts`, `complete`, `headObject`, `abort` repetido sem erro, `StorageInvalidPartsError` com ETag errado, `GET` pré-assinado com `Range: bytes=0-99` → `206` | `src/storage/storage.service.integration-spec.ts` |

**Dependencies:** SI-03.1 — bibliotecas e `storageConfig`; SI-03.2 — serviço `storage` e bucket de teste

**Acceptance criteria:**

- Um objeto enviado em duas partes por `PUT` nas URLs pré-assinadas e concluído com os ETags retornados fica com `ContentLength` igual à soma das partes.
- Concluir um multipart com um ETag que não corresponde à parte enviada resulta em `StorageInvalidPartsError`, e o upload continua listável.
- Abortar duas vezes o mesmo `uploadId` não lança erro na segunda chamada.
- Uma URL pré-assinada de `UploadPart` gerada para o navegador começa com o valor de `S3_PUBLIC_ENDPOINT`; uma URL `GET` assinada com `signer: 'internal'` começa com `S3_ENDPOINT`.
- Um `GET` com `Range: bytes=0-99` numa URL pré-assinada responde `206` com 100 bytes.
- Uma URL `GET` assinada com `responseContentType: 'video/webm'` e `responseContentDisposition: 'attachment; filename="x.webm"'` responde com esse `Content-Type` e esse `Content-Disposition`.

---

### SI-03.4 — Entidade Video, migration e VideosService

**Description:** Cria a tabela `videos` com título, chaves de storage e o ciclo de status, e o serviço de persistência que concentra as transições condicionais usadas pelo upload, pelo worker e pela varredura.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` conforme `### Data Model → Video` — enum `VideoStatus` (`draft`, `processing`, `ready`, `failed`) com `enumName: 'video_status'` (per `phase-03-videos/TD-10`), relação many-to-one com `Channel` via `channel_id`, `public_id` único (per `phase-03-videos/TD-16`), `title` `varchar(100)` não nulo (per `phase-03-videos/TD-10`), `source_key` não nulo e `thumbnail_key` nulável (per `phase-03-videos/TD-05`), colunas de metadados (per `phase-03-videos/TD-13`) e `failure_reason`; criar `src/common/transformers/bigint.transformer.ts` (`bigint` ↔ `number`) para `declared_size_bytes`/`size_bytes`.
2. Criar a migration `src/database/migrations/{timestamp}-CreateVideos.ts` — tipo `video_status`, tabela com todas as colunas do `### Data Model → Video`, FK para `channels` com `ON DELETE CASCADE`, índice único em `public_id`, índices em `channel_id` e `(status, updated_at)`, checks `declared_size_bytes > 0` e `status <> 'failed' OR failure_reason IS NOT NULL`; `down` remove tabela e tipo.
3. Criar `src/videos/videos.service.ts` com `findByPublicId(publicId, { withChannel? })`, `findById(id)` e `transition(id, from, to, patch)` — `UPDATE … SET status = :to, … WHERE id = :id AND status = :from` retornando `true` só quando uma linha mudou (per `phase-03-videos/TD-10`, `phase-03-videos/TD-11`).
4. Criar `src/videos/videos.module.ts` (`TypeOrmModule.forFeature([Video])`, exporta `VideosService`) e registrá-lo em `AppModule` (per `nestjs-project/CLAUDE.md` → um módulo por domínio).
5. Incluir `DELETE FROM "videos"` antes dos canais em `cleanAllTables` (`src/test/create-test-data-source.ts`) e a nova migration na lista de `src/database/migrations.integration-spec.ts`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: constraints (`public_id` único, `title`/`source_key` não nulos, `title` acima de 100 caracteres, FK cascade, checks), default `status = 'draft'`, `thumbnail_key` nulo por padrão, bigint volta como `number` | `src/videos/entities/video.entity.integration-spec.ts` |
| `VideosService` | Integration: `transition` muda só com o status esperado e retorna `false` caso contrário; `findByPublicId` | `src/videos/videos.service.integration-spec.ts` |
| `VideosModule` | Unit: compilation test | `src/videos/videos.module.spec.ts` |
| Migrations | Integration: `CreateVideos` sobe e desce limpo | `src/database/migrations.integration-spec.ts` (estender) |

**Dependencies:** SI-03.1 — config registrada no `AppModule` antes de novos módulos

**Acceptance criteria:**

- Inserir um vídeo com `title` e `source_key` e sem `status` grava `status = 'draft'` e `thumbnail_key` nulo.
- Inserir um vídeo sem `title` ou sem `source_key` viola a restrição not null; um `title` com 101 caracteres é recusado pelo banco.
- Inserir dois vídeos com o mesmo `public_id` viola o índice único.
- Gravar `status = 'failed'` com `failure_reason` nulo viola a check constraint.
- Remover um canal remove os vídeos dele.
- Um vídeo com `declared_size_bytes = 10737418240` volta do banco com o valor numérico `10737418240`.
- `transition(id, 'draft', 'processing', …)` num vídeo já em `processing` retorna `false` e não altera a linha.
- `npm run migration:revert` após `migration:run` remove a tabela `videos` e o tipo `video_status`.

---

### SI-03.5 — QueueModule: BullMQ, filas de vídeo e produtor de processamento

**Description:** Entrega o serviço de processamento em segundo plano (filas) do lado do produtor: conexão BullMQ/Redis, as duas filas da fase e o enfileiramento deduplicado de `process`.

**Technical actions:**

1. Criar `src/queue/queue.module.ts` — `BullModule.forRootAsync` lendo `queueConfig` (`connection: { host: REDIS_HOST, port: REDIS_PORT }`, `prefix: BULLMQ_PREFIX`) (per `phase-03-videos/TD-01`, `phase-03-videos/TD-18`; ver `library-refs.md` → `@nestjs/bullmq`); registrar em `AppModule`.
2. Criar `src/queue/queue.constants.ts` — `VIDEO_PROCESSING_QUEUE = 'video-processing'`, `VIDEO_MAINTENANCE_QUEUE = 'video-maintenance'`, nomes de job `process` e `sweep`, e as opções padrão de `process` conforme `### Events/Messages → video-processing → process` (`attempts: 3`, `backoff: { type: 'exponential', delay: 10000 }`, `removeOnComplete: true`, `removeOnFail: { age: 604800 }`).
3. Criar `src/videos/video-processing.producer.ts` — `VideoProcessingProducer.enqueue(videoId)` → `queue.add('process', { videoId }, { ...defaults, jobId: videoId })` (per `phase-03-videos/TD-11`; ver `library-refs.md` → `bullmq`); registrar `BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE })` no `VideosModule` e exportar o produtor.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `QueueModule` | Unit: compilation test | `src/queue/queue.module.spec.ts` |
| `VideoProcessingProducer` | Integration: Redis real com prefixo de teste — dois `enqueue` do mesmo `videoId` deixam um único job; opções `attempts`/`backoff`/`jobId` gravadas | `src/videos/video-processing.producer.integration-spec.ts` |

**Dependencies:** SI-03.1 — `queueConfig`; SI-03.2 — serviço `redis`; SI-03.4 — `VideosModule` existe

**Acceptance criteria:**

- `enqueue(videoId)` cria na fila `video-processing` um job `process` com `id = videoId` e payload `{ "videoId": "<uuid>" }`.
- Chamar `enqueue` duas vezes com o mesmo `videoId` enquanto o primeiro job existe resulta em um único job na fila.
- O job criado tem `opts.attempts = 3` e backoff exponencial de 10000 ms.
- Com `BULLMQ_PREFIX=test`, as chaves do job no Redis começam com `test:`.

---

### SI-03.6 — Endpoint POST /videos (pré-cadastro do rascunho e início do upload)

**Route:** POST /videos
**Test Specs:** see `nestjs-project/specs/videos-upload-initiate.plan.md`
**Authorization:** Authenticated (guarda global `JwtAuthGuard`, per `phase-02-auth/TD-02`)

**Description:** Ao iniciar o upload, pré-cadastra automaticamente o vídeo como rascunho com título, `public_id` e chave de origem, e abre o multipart na storage, devolvendo o contrato de partes.

**Technical actions:**

1. Criar `src/videos/video.exceptions.ts` com as exceções HTTP do `### Error Catalog` estendendo `DomainException`: `VideoNotFoundException` (404 `VIDEO_NOT_FOUND`), `VideoNotInDraftException` (409 `VIDEO_NOT_IN_DRAFT`), `UnsupportedFormatException` (422 `UNSUPPORTED_FORMAT`), `UploadTooLargeException` (422 `UPLOAD_TOO_LARGE`), `InvalidUploadPartsException` (422 `INVALID_UPLOAD_PARTS`), `UploadSizeMismatchException` (422 `UPLOAD_SIZE_MISMATCH`), `UploadExpiredException` (409 `UPLOAD_EXPIRED`) (per `phase-02-auth/TD-07`).
2. Criar `src/videos/public-id.util.ts` — `generatePublicId()` = 8 bytes de `crypto.randomBytes` em base64url, 11 caracteres `[A-Za-z0-9_-]` (per `phase-03-videos/TD-16`); `src/videos/video-object-keys.ts` — `sourceKey(videoId)` = `videos/{videoId}/source`, `thumbnailKey(videoId)` = `videos/{videoId}/thumbnail.jpg` (per `### Data Model → Object Storage Layout`, `phase-03-videos/TD-05`); e `src/videos/upload-content-types.ts` — `ACCEPTED_UPLOAD_CONTENT_TYPES` = `video/mp4`, `video/quicktime`, `video/webm` (per `phase-03-videos/TD-15`).
3. Adicionar `findByUserId(userId)` ao `ChannelsService` (o canal é do domínio de canais; `VideosModule` importa `ChannelsModule`).
4. Criar `src/videos/video-upload.service.ts` — `initiate(userId, { title, sizeBytes, contentType })`, na ordem de `### API Contracts → POST /videos`: `contentType` fora de `ACCEPTED_UPLOAD_CONTENT_TYPES` (comparação exata) → `UnsupportedFormatException` e `sizeBytes` > `UPLOAD_MAX_SIZE_BYTES` → `UploadTooLargeException`, ambos antes de qualquer chamada à storage ou ao banco (per `phase-03-videos/TD-15`, `phase-03-videos/TD-08`) → resolve o canal → gera `id` (`randomUUID`) e `public_id` → `createMultipartUpload(sourceKey(id))` → insere o rascunho com `title`, `source_key = sourceKey(id)`, `upload_id` e `declared_size_bytes`; o `contentType` não é gravado (até 3 tentativas com novo `public_id` em violação `23505` do índice único; se o insert falhar de vez, aborta o multipart) (per `phase-03-videos/TD-07`, `phase-03-videos/TD-10`, `phase-03-videos/TD-05`). Calcula `partCount = ceil(sizeBytes / partSizeBytes)`.
5. Criar `src/videos/dto/initiate-upload.dto.ts` (`title`, `sizeBytes`, `contentType` per `#### Validation Rules — Video Upload`, com o `@Transform` de trim em `title`), `src/videos/dto/initiate-upload-response.dto.ts` e `src/videos/videos.controller.ts` com `POST /videos` → `201` conforme `### API Contracts → POST /videos`, decorado com `@ApiOperation`, `@ApiBearerAuth`, `@ApiResponse` para 201/400/401/422 com `ApiErrorEnvelope` (per `openapi-docs-nestjs/TD-01`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `generatePublicId` | Unit: 11 caracteres do alfabeto base64url; amostra de 10.000 sem repetição | `src/videos/public-id.util.spec.ts` |
| `VideoUploadService.initiate` | Unit: allowlist de `contentType` por igualdade exata, limite de tamanho, nenhuma chamada à storage/repo quando rejeita, retry em colisão de `public_id`, abort do multipart quando o insert falha (mock repo/storage) | `src/videos/video-upload.service.spec.ts` |
| `VideoUploadService.initiate` | Integration: DB + storage reais — rascunho gravado com `title`, `source_key` e um `upload_id` que a storage reconhece em `listParts` | `src/videos/video-upload.service.integration-spec.ts` |
| `ChannelsService.findByUserId` | Integration: encontra o canal do usuário; `null` para usuário sem canal | `src/channels/channels.service.integration-spec.ts` (estender) |

**Dependencies:** SI-03.3 — `StorageService`; SI-03.4 — entidade e `VideosModule`

**Acceptance criteria:**

- `POST /videos` autenticado com `{ "title": "  Meu vídeo  ", "sizeBytes": 200000000, "contentType": "video/mp4" }` retorna `201` com `publicId` de 11 caracteres, `title: "Meu vídeo"`, `status: "draft"`, `sizeBytes: 200000000`, `partSizeBytes` igual a `UPLOAD_PART_SIZE_BYTES` (com o padrão 67108864, `partCount: 3`; com o 5242880 do env de teste, `partCount: 39`).
- Após esse `201`, existe uma linha em `videos` com o `public_id` retornado, `title = 'Meu vídeo'`, `status = 'draft'`, `source_key = 'videos/{id}/source'`, `channel_id` do canal do usuário e `upload_id` não nulo.
- `POST /videos` com `contentType: "video/x-msvideo"` (ou `"video/MP4"`) retorna `422` com `error: "UNSUPPORTED_FORMAT"`, e nenhuma linha é criada.
- `POST /videos` com `{ "sizeBytes": 10737418241 }` e demais campos válidos retorna `422` com `error: "UPLOAD_TOO_LARGE"`, e nenhuma linha é criada.
- `POST /videos` sem `title`, com `title: "   "` ou com `title` de 101 caracteres retorna `400` com `error: "VALIDATION_ERROR"`.
- `POST /videos` sem `contentType` ou com `contentType: 42` retorna `400` com `error: "VALIDATION_ERROR"`.
- `POST /videos` com `sizeBytes: 0` ou com uma propriedade desconhecida retorna `400` com `error: "VALIDATION_ERROR"`.
- `POST /videos` sem token retorna `401`.
- Dois rascunhos criados em sequência pelo mesmo usuário têm `publicId` diferentes.

---

### SI-03.7 — Endpoints de URLs de parte e retomada do upload

**Route:** POST /videos/:publicId/upload/part-urls; GET /videos/:publicId/upload/parts
**Test Specs:** see `nestjs-project/specs/videos-upload-parts.plan.md`
**Authorization:** Owner (só em `draft`; não dono recebe `404`)

**Description:** Entrega o upload de até 10GB sem passar bytes pela API: emite lotes de URLs pré-assinadas de parte e lista as partes já recebidas para retomar um upload interrompido.

**Technical actions:**

1. Criar `src/videos/pipes/parse-public-id.pipe.ts` — `ParsePublicIdPipe` valida `^[A-Za-z0-9_-]{11}$` e lança `VideoNotFoundException` para valor malformado (per `#### Validation Rules — Video Upload`).
2. Adicionar ao `VideoUploadService` o helper `findOwnedDraft(userId, publicId)` — carrega por `public_id` com o canal; canal de outro usuário → `VideoNotFoundException`; `status ≠ 'draft'` → `VideoNotInDraftException`. O `UploadId` e o `source_key` usados vêm sempre desta linha (per `phase-03-videos/TD-07`, `phase-03-videos/TD-05`, `### Authorization Matrix`).
3. Adicionar `issuePartUrls(userId, publicId, partNumbers)` — número fora de `1..partCount` → `InvalidUploadPartsException`; assina cada parte de `source_key` com `presignUploadPart(…, UPLOAD_PART_URL_TTL_SECONDS)` pelo cliente público e devolve `expiresAt` (per `phase-03-videos/TD-04`, `phase-03-videos/TD-08`).
4. Adicionar `listUploadedParts(userId, publicId)` — `listParts(source_key, upload_id)` ordenado; `StorageUploadNotFoundError` → `transition(id, 'draft', 'failed', { failure_reason: 'UPLOAD_EXPIRED', upload_id: null })` e `UploadExpiredException`.
5. Criar `src/videos/dto/request-part-urls.dto.ts`, `src/videos/dto/part-urls-response.dto.ts`, `src/videos/dto/uploaded-parts-response.dto.ts` e as duas rotas no `VideosController` conforme `### API Contracts` (`POST …/upload/part-urls` → `200`, `GET …/upload/parts` → `200`), com `ParsePublicIdPipe`, `@ApiParam('publicId')` e `@ApiResponse` para 200/400/401/404/409/422 (per `openapi-docs-nestjs/TD-01`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `ParsePublicIdPipe` | Unit: aceita 11 caracteres base64url; rejeita tamanho/alfabeto inválido com `VideoNotFoundException` | `src/videos/pipes/parse-public-id.pipe.spec.ts` |
| `VideoUploadService` (part URLs / parts) | Unit: dono vs não dono, status ≠ draft, faixa de `partNumbers`, `NoSuchUpload` → `failed` (mock repo/storage) | `src/videos/video-upload.service.spec.ts` (estender) |
| `VideoUploadService` (part URLs / parts) | Integration: DB + storage reais — URL emitida aceita `PUT` da parte e a parte aparece em `listUploadedParts` com o ETag | `src/videos/video-upload.service.integration-spec.ts` (estender) |

**Dependencies:** SI-03.6 — rascunho, exceções e controller existem

**Acceptance criteria:**

- `POST /videos/:publicId/upload/part-urls` pelo dono com `{ "partNumbers": [1, 2] }` retorna `200` com duas entradas `{ partNumber, url }` e `expiresAt` cerca de `UPLOAD_PART_URL_TTL_SECONDS` à frente.
- Um `PUT` de bytes numa `url` retornada responde `200` com cabeçalho `ETag`.
- Depois desse `PUT`, `GET /videos/:publicId/upload/parts` pelo dono retorna `200` com `uploadedParts` contendo `partNumber: 1` e o mesmo `etag`.
- `POST …/upload/part-urls` com `partNumbers` contendo `partCount + 1` retorna `422` com `error: "INVALID_UPLOAD_PARTS"`; com 101 itens ou itens repetidos retorna `400` com `error: "VALIDATION_ERROR"`.
- As duas rotas chamadas por outro usuário autenticado, ou com um `publicId` malformado como `abc`, retornam `404` com `error: "VIDEO_NOT_FOUND"`.
- As duas rotas num vídeo em `processing` retornam `409` com `error: "VIDEO_NOT_IN_DRAFT"`.
- `GET …/upload/parts` depois que o multipart foi abortado direto na storage retorna `409` com `error: "UPLOAD_EXPIRED"`, e o vídeo fica `failed` com `failure_reason = 'UPLOAD_EXPIRED'`.

---

### SI-03.8 — Endpoint POST /videos/:publicId/upload/complete

**Route:** POST /videos/:publicId/upload/complete
**Test Specs:** see `nestjs-project/specs/videos-upload-complete.plan.md`
**Authorization:** Owner (só em `draft`; não dono recebe `404`)

**Description:** Conclui o upload, confirma na storage que o tamanho real é o declarado e dispara o processamento automático do vídeo após o upload.

**Technical actions:**

1. Criar `src/videos/dto/complete-upload.dto.ts` (`parts: { partNumber, etag }[]` com `@ValidateNested`/`@Type`, per `#### Validation Rules — Video Upload`) e `src/videos/dto/complete-upload-response.dto.ts`.
2. Adicionar `complete(userId, publicId, parts)` ao `VideoUploadService`: `findOwnedDraft` → lista precisa cobrir `1..partCount` uma vez cada, senão `InvalidUploadPartsException` → `completeMultipartUpload(source_key, upload_id, parts)` (`StorageInvalidPartsError` → `InvalidUploadPartsException` com o vídeo ainda em `draft`; `StorageUploadNotFoundError` → `failed`/`UPLOAD_EXPIRED` + `UploadExpiredException`) (per `phase-03-videos/TD-07`).
3. No mesmo método: `headObject(source_key)`; `ContentLength ≠ declared_size_bytes` → `deleteObject(source_key)`, `transition(id, 'draft', 'failed', { failure_reason: 'UPLOAD_SIZE_MISMATCH', upload_id: null })` e `UploadSizeMismatchException` (per `phase-03-videos/TD-08`); caso contrário `transition(id, 'draft', 'processing', { size_bytes, upload_id: null })` — `false` → `VideoNotInDraftException` (per `phase-03-videos/TD-10`).
4. Após a transição, `VideoProcessingProducer.enqueue(id)`; uma falha do enqueue é registrada em log e não desfaz a resposta, porque a reconciliação reenfileira (per `phase-03-videos/TD-11`).
5. Adicionar a rota `POST /videos/:publicId/upload/complete` → `202` ao `VideosController` com `ParsePublicIdPipe` e `@ApiResponse` para 202/400/401/404/409/422 (per `openapi-docs-nestjs/TD-01`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadService.complete` | Unit: cobertura da lista de partes, mapeamento dos erros de storage, divergência de tamanho (delete + failed), transição perdida → 409, enqueue com falha não propaga (mock repo/storage/producer) | `src/videos/video-upload.service.spec.ts` (estender) |
| `VideoUploadService.complete` | Integration: DB + storage + Redis reais — upload de 2 partes concluído vira `processing` com `size_bytes` e job `process` com `jobId = videoId`; arquivo menor que o declarado vira `failed`/`UPLOAD_SIZE_MISMATCH` e o objeto some | `src/videos/video-upload.service.integration-spec.ts` (estender) |

**Dependencies:** SI-03.5 — `VideoProcessingProducer`; SI-03.7 — `findOwnedDraft`, `ParsePublicIdPipe` e o fluxo de partes

**Acceptance criteria:**

- `POST /videos/:publicId/upload/complete` pelo dono, com todas as partes enviadas e seus ETags, retorna `202` com `{ "publicId": "<id>", "status": "processing" }`.
- Após esse `202`, o vídeo tem `status = 'processing'`, `size_bytes` igual ao declarado e `upload_id` nulo, e a fila `video-processing` tem um job `process` com `id` igual ao `id` interno do vídeo.
- Concluir um upload cujos bytes enviados somam menos que o `sizeBytes` declarado retorna `422` com `error: "UPLOAD_SIZE_MISMATCH"`; o vídeo fica `failed` com `failure_reason = 'UPLOAD_SIZE_MISMATCH'` e o objeto em `source_key` não existe mais na storage.
- `POST …/upload/complete` com uma lista que omite uma parte, ou com um ETag errado, retorna `422` com `error: "INVALID_UPLOAD_PARTS"` e o vídeo continua `draft`.
- Repetir `POST …/upload/complete` depois de um `202` retorna `409` com `error: "VIDEO_NOT_IN_DRAFT"` e não cria um segundo job.
- `POST …/upload/complete` por outro usuário autenticado retorna `404` com `error: "VIDEO_NOT_FOUND"`.

---

### SI-03.9 — Endpoint DELETE /videos/:publicId/upload (abort explícito)

**Route:** DELETE /videos/:publicId/upload
**Test Specs:** see `nestjs-project/specs/videos-upload-abort.plan.md`
**Authorization:** Owner (só em `draft`; não dono recebe `404`)

**Description:** Permite ao dono abortar explicitamente um upload em andamento: o multipart é descartado na storage e o rascunho passa a `failed`, mantendo a trilha auditável.

**Technical actions:**

1. Adicionar `abort(userId, publicId)` ao `VideoUploadService`: `findOwnedDraft` → `abortMultipartUpload(source_key, upload_id)` (idempotente com `NoSuchUpload`) → `transition(id, 'draft', 'failed', { failure_reason: 'UPLOAD_ABORTED', upload_id: null })`; `false` → `VideoNotInDraftException` (per `phase-03-videos/TD-07`, `phase-03-videos/TD-10`). A linha não é apagada (exclusão é da Fase 04, per `phase-03-videos/TD-09`).
2. Adicionar a rota `DELETE /videos/:publicId/upload` → `204` (`@HttpCode(204)`) ao `VideosController` com `ParsePublicIdPipe`, `@ApiOperation` e `@ApiResponse` para 204/401/404/409 com `ApiErrorEnvelope` (per `openapi-docs-nestjs/TD-01`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadService.abort` | Unit: não dono → 404, status ≠ draft → 409, `NoSuchUpload` ignorado ainda marca `failed`, transição perdida → 409 (mock repo/storage) | `src/videos/video-upload.service.spec.ts` (estender) |
| `VideoUploadService.abort` | Integration: DB + storage reais — após o abort, `listParts` do `UploadId` antigo falha com `NoSuchUpload` e a linha fica `failed`/`UPLOAD_ABORTED` | `src/videos/video-upload.service.integration-spec.ts` (estender) |

**Dependencies:** SI-03.7 — `findOwnedDraft` e `ParsePublicIdPipe`

**Acceptance criteria:**

- `DELETE /videos/:publicId/upload` pelo dono de um rascunho com partes enviadas retorna `204` sem corpo.
- Após esse `204`, o vídeo tem `status = 'failed'`, `failure_reason = 'UPLOAD_ABORTED'` e `upload_id` nulo, e a storage não lista mais as partes daquele `UploadId`.
- Um `PUT` numa URL de parte emitida antes do abort é rejeitado pela storage com `404` (`NoSuchUpload`).
- Repetir `DELETE /videos/:publicId/upload` retorna `409` com `error: "VIDEO_NOT_IN_DRAFT"`.
- `DELETE …/upload` por outro usuário autenticado retorna `404` com `error: "VIDEO_NOT_FOUND"` e o vídeo continua `draft`.
- `DELETE …/upload` sem token retorna `401`.

---

### SI-03.10 — Adaptadores de mídia: MediaProbe, ThumbnailRenderer e allowlist de reprodução

**Description:** Encapsula `ffprobe`/`ffmpeg` em adaptadores tipados e testáveis que extraem duração e metadados, geram a thumbnail a partir de um frame e decidem se o arquivo é reproduzível no navegador.

**Technical actions:**

1. Criar `src/media/media-process.ts` — executa um binário via `child_process.spawn` (assíncrono, mantém o event loop livre; per `phase-03-videos/TD-11`, `phase-03-videos/TD-13`), acumula stdout em `Buffer`, mata o processo ao atingir `MEDIA_PROCESS_TIMEOUT_SECONDS` e rejeita em código ≠ 0 com o fim do stderr.
2. Criar `src/media/media-probe.ts` — `MediaProbe.probe(url)` roda `ffprobe -v error -print_format json -show_format -show_streams <url>` e devolve `{ durationSeconds, width, height, videoCodec, audioCodec | null, containerFormat }`, com `containerFormat` = `format_name` bruto (stream de vídeo obrigatório; áudio opcional) (per `phase-03-videos/TD-13`, `phase-03-videos/TD-14`, `phase-03-videos/TD-15`).
3. Criar `src/media/thumbnail-renderer.ts` — `ThumbnailRenderer.render(url, durationSeconds)` roda `ffmpeg -ss <10 % da duração> -i <url> -frames:v 1 -vf scale=1280:-2 -f image2pipe -c:v mjpeg pipe:1` e devolve o JPEG; com duração abaixo de 1 s usa o primeiro frame (`-ss 0`) (política de frame de `phase-03-videos/TD-13`).
4. Criar `src/media/playback-allowlist.ts` — `isPlayable(metadata)`: aceita só os `format_name` das duas famílias de `phase-03-videos/TD-15` (`mov,mp4,m4a,3gp,3g2,mj2` e `matroska,webm`) combinados com os codecs da allowlist reproduzível no navegador, copiada literalmente da Decision de `phase-03-videos/TD-15` (a lista de codecs não está no `context.md`; o implementador a transcreve do decisions doc sem alterar). O mapeamento `container_format` → Content-Type **não** fica aqui: é do módulo de vídeos (SI-03.14). Criar `src/media/media.module.ts` exportando `MediaProbe`, `ThumbnailRenderer` e `isPlayable`.
5. Criar `src/test/media-fixtures.ts` — gera fixtures sob demanda com `ffmpeg -f lavfi` num diretório temporário: MP4 H.264/AAC de 2 s, MOV H.264/AAC de 2 s, WebM VP9/Opus de 2 s, MP4 sem áudio, clipe de 0,5 s e um arquivo fora da allowlist (ex.: MPEG-4 Part 2 em AVI) (per `phase-03-videos/TD-18`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `media-process` | Unit: timeout mata o processo e rejeita; código ≠ 0 rejeita com stderr (spawn mockado) | `src/media/media-process.spec.ts` |
| `playback-allowlist` | Unit: combinações aceitas/recusadas de `format_name` e codecs | `src/media/playback-allowlist.spec.ts` |
| `MediaProbe` | Integration: `ffprobe` real sobre as fixtures — metadados do MP4, mesmo `containerFormat` para MP4 e MOV, `audioCodec` nulo no MP4 sem áudio, erro em arquivo que não é mídia | `src/media/media-probe.integration-spec.ts` |
| `ThumbnailRenderer` | Integration: `ffmpeg` real — saída começa com os bytes JPEG `FF D8`, largura 1280; o clipe de 0,5 s também gera thumbnail | `src/media/thumbnail-renderer.integration-spec.ts` |

**Dependencies:** SI-03.1 — `MEDIA_PROCESS_TIMEOUT_SECONDS` em `videoConfig`; SI-03.2 — `ffmpeg` instalado na imagem

**Acceptance criteria:**

- Sondar a fixture MP4 H.264/AAC de 2 s retorna `durationSeconds` ≈ 2, a largura/altura gerada, `videoCodec: "h264"`, `audioCodec: "aac"` e `containerFormat: "mov,mp4,m4a,3gp,3g2,mj2"`, que `isPlayable` aceita.
- Sondar a fixture MOV retorna o mesmo `containerFormat` do MP4, e sondar a fixture WebM retorna `containerFormat: "matroska,webm"`; `isPlayable` aceita as duas.
- Sondar a fixture MP4 sem áudio retorna `audioCodec: null`.
- A fixture fora da allowlist é recusada por `isPlayable`.
- Renderizar a thumbnail da fixture de 2 s produz um JPEG de 1280 px de largura com a proporção original.
- Um processo que excede `MEDIA_PROCESS_TIMEOUT_SECONDS` é encerrado e a chamada rejeita com erro de timeout.

---

### SI-03.11 — VideoProcessor: processamento automático e geração de thumbnail

**Description:** Consome o job `process` e leva o vídeo de `processing` a `ready` com duração, metadados, thumbnail e `thumbnail_key`, ou a `failed` com o motivo, de forma idempotente.

**Technical actions:**

1. Criar `src/video-processing/video.processor.ts` — `@Processor(VIDEO_PROCESSING_QUEUE)` estendendo `WorkerHost` (singleton); em `onApplicationBootstrap` aplica `this.worker.concurrency = VIDEO_WORKER_CONCURRENCY` (per `phase-03-videos/TD-12`; ver `library-refs.md` → `@nestjs/bullmq`).
2. Implementar `process(job)` conforme `### Events/Messages → video-processing → process`: vídeo fora de `processing` → retorna sem erro; assina `GET` do `source_key` da linha com `signer: 'internal'` e `WORKER_SOURCE_URL_TTL_SECONDS`, a cada tentativa (per `phase-03-videos/TD-04`, `phase-03-videos/TD-14`, `phase-03-videos/TD-05`); `MediaProbe.probe` → `isPlayable` falso ou sem vídeo → `throw new UnrecoverableError('UNSUPPORTED_FORMAT')` (per `phase-03-videos/TD-11`, `phase-03-videos/TD-15`; ver `library-refs.md` → `bullmq`).
3. Ainda em `process`: `ThumbnailRenderer.render` → `putObject(thumbnailKey(videoId), jpeg, 'image/jpeg')` (chave determinística, retry sobrescreve) → `transition(videoId, 'processing', 'ready', { duration_seconds, width, height, video_codec, audio_codec, container_format, thumbnail_key: thumbnailKey(videoId) })` (per `phase-03-videos/TD-10`, `phase-03-videos/TD-13`, `phase-03-videos/TD-05`).
4. Implementar `@OnWorkerEvent('failed')`: erro `UNSUPPORTED_FORMAT` → `transition(…, 'processing', 'failed', { failure_reason: 'UNSUPPORTED_FORMAT' })`; `job.attemptsMade >= job.opts.attempts` (inclui travado acima de `maxStalledCount`) → `failure_reason: 'PROCESSING_FAILED'`; demais casos só registram log (per `phase-03-videos/TD-11`).
5. Criar `src/video-processing/video-processing.module.ts` — importa `VideosModule`, `StorageModule`, `MediaModule` e `BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE })`; provê `VideoProcessor`. Não é importado pelo `AppModule` (a API só produz; per `phase-03-videos/TD-12`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessor` | Unit: no-op fora de `processing`, `UnrecoverableError` para formato recusado, transição para `ready` com os metadados e `thumbnail_key`, mapeamento do listener `failed` por erro/tentativas (mocks) | `src/video-processing/video.processor.spec.ts` |
| `VideoProcessor` | Integration: DB + storage + ffmpeg reais — fixture enviada por `putObject` para o `source_key`, `process` chamado com um job de teste → `ready` com metadados, `thumbnail_key` gravado e o objeto da thumbnail presente; fixture fora da allowlist → `UnrecoverableError` | `src/video-processing/video.processor.integration-spec.ts` |
| `VideoProcessingModule` | Unit: compilation test | `src/video-processing/video-processing.module.spec.ts` |

**Dependencies:** SI-03.5 — fila e constantes; SI-03.8 — vídeos chegam a `processing` com o objeto completo; SI-03.10 — adaptadores de mídia

**Acceptance criteria:**

- Processar um vídeo em `processing` cujo objeto é a fixture MP4 H.264/AAC deixa a linha em `ready` com `duration_seconds` ≈ 2, `width`, `height`, `video_codec = 'h264'`, `audio_codec = 'aac'` e `container_format = 'mov,mp4,m4a,3gp,3g2,mj2'`.
- Após esse processamento, `thumbnail_key = 'videos/{videoId}/thumbnail.jpg'` e esse objeto existe na storage com `Content-Type: image/jpeg`.
- Processar de novo o mesmo vídeo, já `ready`, não altera a linha nem lança erro.
- Processar a fixture fora da allowlist termina o job sem novas tentativas e deixa o vídeo `failed` com `failure_reason = 'UNSUPPORTED_FORMAT'` e `thumbnail_key` nulo.
- Um job cujas 3 tentativas falham (ex.: objeto de origem ausente) deixa o vídeo `failed` com `failure_reason = 'PROCESSING_FAILED'`.

---

### SI-03.12 — Varredura horária: rascunhos abandonados e reconciliação de processamento

**Description:** Agenda e executa a varredura compartilhada que expira uploads abandonados e reenfileira vídeos presos em `processing`, fechando a lacuna commit → enqueue sem outbox.

**Technical actions:**

1. Adicionar ao `VideosService` as consultas `findStaleDrafts(olderThan)` e `findStuckProcessing(olderThan)` (filtram por `status` e `updated_at`, usando o índice `(status, updated_at)`).
2. Criar `src/video-processing/video-maintenance.service.ts` — `expireStaleDrafts(now)`: rascunhos com `updated_at` < `now − UPLOAD_DRAFT_TTL_HOURS` → `abortMultipartUpload(source_key, upload_id)` (idempotente) → `transition(…, 'draft', 'failed', { failure_reason: 'UPLOAD_EXPIRED', upload_id: null })` (per `phase-03-videos/TD-09`, `phase-03-videos/TD-05`).
3. No mesmo serviço, `reconcileProcessing(now)`: vídeos `processing` com `updated_at` < `now − VIDEO_RECONCILE_AFTER_MINUTES` → `queue.getJob(videoId)`: ausente → `VideoProcessingProducer.enqueue(videoId)`; estado `failed` → `transition(…, 'processing', 'failed', { failure_reason: 'PROCESSING_FAILED' })`; demais estados → nada (per `phase-03-videos/TD-11`; ver `library-refs.md` → `bullmq` sobre remoção de jobs e dedup).
4. Criar `src/video-processing/video-maintenance.processor.ts` — `@Processor(VIDEO_MAINTENANCE_QUEUE)`; o job `sweep` chama `expireStaleDrafts` e depois `reconcileProcessing` — e `src/video-processing/video-maintenance.scheduler.ts`, que em `onApplicationBootstrap` chama `queue.upsertJobScheduler('video-maintenance-sweep', { every: 3600000 }, { name: 'sweep' })` (idempotente, per `phase-03-videos/TD-09`).
5. Registrar `BullModule.registerQueue({ name: VIDEO_MAINTENANCE_QUEUE })`, o serviço, o processor e o scheduler no `VideoProcessingModule` (importando o produtor exportado pelo `VideosModule`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoMaintenanceService` | Unit: ramos de `getJob` (ausente / `failed` / ativo), corte por TTL, abort com `NoSuchUpload` ainda marca `failed` (mocks) | `src/video-processing/video-maintenance.service.spec.ts` |
| `VideoMaintenanceService` + scheduler | Integration: DB + storage + Redis reais — rascunho vencido vira `failed`/`UPLOAD_EXPIRED` com o multipart abortado; vídeo `processing` sem job ganha job `process`; dois `upsertJobScheduler` deixam um único scheduler | `src/video-processing/video-maintenance.service.integration-spec.ts` |

**Dependencies:** SI-03.11 — `VideoProcessingModule` e o fluxo de falha de `process`

**Acceptance criteria:**

- Uma varredura sobre um rascunho com `updated_at` 25 h atrás deixa o vídeo `failed` com `failure_reason = 'UPLOAD_EXPIRED'` e `upload_id` nulo, e a storage não lista mais aquele multipart.
- Uma varredura sobre um rascunho com `updated_at` 1 h atrás não o altera.
- Uma varredura sobre um vídeo `processing` com `updated_at` 20 min atrás e sem job na fila cria um job `process` com `id = videoId`.
- Uma varredura sobre um vídeo `processing` cujo job está no estado `failed` deixa o vídeo `failed` com `failure_reason = 'PROCESSING_FAILED'`.
- Inicializar o worker duas vezes deixa exatamente um job scheduler `video-maintenance-sweep` com intervalo de 3600000 ms.
- Rodar a mesma varredura duas vezes seguidas não produz efeito adicional na segunda.

---

### SI-03.13 — Entrypoint do worker e serviço Compose `video-worker`

**Description:** Roda os consumidores num processo separado — mesma base de código e imagem, entrypoint próprio, contexto de aplicação Nest sem servidor HTTP — como o serviço Compose `video-worker`.

**Technical actions:**

1. Criar `src/worker.module.ts` — `ConfigModule.forRoot` com os mesmos `load`/`validationSchema` do `AppModule`, `TypeOrmModule.forRootAsync` (mesmo `databaseConfig`, per as convenções herdadas da fase 01), `QueueModule` e `VideoProcessingModule` (per `phase-03-videos/TD-12`).
2. Criar `src/worker.ts` — `NestFactory.createApplicationContext(WorkerModule)`, `enableShutdownHooks()` (fecha os Workers BullMQ no `SIGTERM`) e log de inicialização com fila e concorrência.
3. Adicionar ao `package.json` os scripts `start:worker` (`node dist/worker`) e `start:worker:dev` (`nest start --watch --entryFile worker` com um `tsconfig.worker.json` cujo `outDir` é próprio, para não disputar o `dist/` com o `start:dev` da API no mesmo volume).
4. Adicionar o serviço `video-worker` em `compose.yaml`: mesmo `build` e volume do `nestjs-api`, `command: npm run start:worker:dev`, `depends_on` em `db` (`service_healthy`), `redis` (`service_healthy`) e `storage-init` (`service_completed_successfully`), sem portas publicadas (per `phase-03-videos/TD-12`).
5. Atualizar `nestjs-project/CLAUDE.md` com o `video-worker` (como subir, `docker compose logs video-worker`) e registrar que a varredura e o processamento rodam só nele.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `WorkerModule` | Unit: compilation test (processadores de `video-processing` e `video-maintenance` resolvidos) | `src/worker.module.spec.ts` |

**Dependencies:** SI-03.11 — `VideoProcessor`; SI-03.12 — varredura e scheduler; SI-03.2 — serviços Compose dos quais o worker depende

**Acceptance criteria:**

- `docker compose up -d video-worker` deixa o serviço `running`, e o log mostra o worker conectado às filas `video-processing` e `video-maintenance` sem abrir porta HTTP.
- Com a API e o `video-worker` no ar, um vídeo concluído pela API chega a `ready` sem nenhuma ação manual.
- Após o boot do `video-worker`, o Redis tem o scheduler `video-maintenance-sweep` no prefixo `BULLMQ_PREFIX` do `.env`.
- `docker compose stop video-worker` encerra o processo em menos de 10 s.
- `npm run build` gera `dist/worker.js` e o entrypoint da API continua sendo `dist/main.js`.

---

### SI-03.14 — Endpoint GET /videos/:publicId (streaming, download e thumbnail)

**Route:** GET /videos/:publicId
**Test Specs:** see `nestjs-project/specs/videos-playback.plan.md`
**Authorization:** Anonymous (`@Public()`; só vídeos `ready`, per `phase-03-videos/TD-17`)

**Description:** Expõe a URL única do vídeo: devolve título, metadados e URLs pré-assinadas com o Content-Type certo para reprodução via streaming sem download completo, para o download do arquivo pelo usuário e para a thumbnail.

**Technical actions:**

1. Criar `src/videos/video-content-type.ts` — função pura `contentTypeFor(containerFormat)` conforme a tabela `container_format` → Content-Type de `### API Contracts → GET /videos/:publicId`: `mov,mp4,m4a,3gp,3g2,mj2` → `video/mp4`; `matroska,webm` → `video/webm`; qualquer outro valor lança erro (bug, pois só essas famílias chegam a `ready`); e `extensionFor(contentType)` → `mp4` | `webm` (per `phase-03-videos/TD-15`).
2. Criar `src/videos/video-delivery.service.ts` — `getPlayable(publicId)`: `findByPublicId`; inexistente ou `status ≠ 'ready'` → `VideoNotFoundException` (drafts, processing e failed não são expostos, per `phase-03-videos/TD-17`).
3. No mesmo serviço, assinar com o cliente **público** e `STREAM_URL_TTL_SECONDS` (per `phase-03-videos/TD-04`, `phase-03-videos/TD-17`): `streamUrl` = `GET` de `source_key` com `responseContentType: contentTypeFor(container_format)`; `downloadUrl` = mesmo objeto com o mesmo `responseContentType` e `responseContentDisposition: attachment; filename="{publicId}.{extensionFor(…)}"`; `thumbnailUrl` = `GET` de `thumbnail_key`; `urlsExpireAt` = agora + TTL (ver `library-refs.md` → `@aws-sdk/s3-request-presigner`).
4. Criar `src/videos/dto/video-playback-response.dto.ts` com os campos de `### API Contracts → GET /videos/:publicId` (`publicId`, `title`, `status`, `durationSeconds`, `width`, `height`, `videoCodec`, `audioCodec`, `containerFormat`, `sizeBytes`, `streamUrl`, `downloadUrl`, `thumbnailUrl`, `urlsExpireAt`).
5. Adicionar a rota `GET /videos/:publicId` → `200` ao `VideosController` com `@Public()`, `ParsePublicIdPipe`, `@ApiOperation` e `@ApiResponse` para 200/404 (per `openapi-docs-nestjs/TD-01`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `contentTypeFor` / `extensionFor` | Unit: família MP4/MOV → `video/mp4`, `matroska,webm` → `video/webm`, valor desconhecido lança erro; extensão por Content-Type | `src/videos/video-content-type.spec.ts` |
| `VideoDeliveryService` | Unit: status ≠ `ready` → 404; opções de presign (cliente público, TTL, `ResponseContentType` em stream e download, `ResponseContentDisposition` com `{publicId}.{ext}`); `urlsExpireAt` (mocks de repo/storage) | `src/videos/video-delivery.service.spec.ts` |
| `VideoDeliveryService` | Integration: DB + storage reais — `streamUrl` com `Range: bytes=0-1023` → `206` e `Content-Type` mapeado (MP4 e WebM); `downloadUrl` → `Content-Disposition: attachment`; `thumbnailUrl` → `image/jpeg` | `src/videos/video-delivery.service.integration-spec.ts` |

**Dependencies:** SI-03.7 — `ParsePublicIdPipe`; SI-03.11 — vídeos chegam a `ready` com metadados e `thumbnail_key`

**Acceptance criteria:**

- `GET /videos/:publicId` sem token, para um vídeo `ready`, retorna `200` com `title`, os metadados e `streamUrl`, `downloadUrl`, `thumbnailUrl` e `urlsExpireAt` cerca de `STREAM_URL_TTL_SECONDS` à frente.
- Um `GET` na `streamUrl` com `Range: bytes=0-1023` responde `206` com 1024 bytes e `Content-Type: video/mp4` para uma fonte MP4 ou MOV, e `Content-Type: video/webm` para uma fonte WebM.
- Um `GET` na `downloadUrl` responde `200` com `Content-Disposition: attachment; filename="<publicId>.mp4"`, o mesmo `Content-Type` da `streamUrl` e o arquivo inteiro.
- Um `GET` na `thumbnailUrl` responde `200` com `Content-Type: image/jpeg`.
- `GET /videos/:publicId` para vídeos em `draft`, `processing` ou `failed`, para um `publicId` inexistente ou malformado, retorna `404` com `error: "VIDEO_NOT_FOUND"`.
- As três URLs começam com o host de `S3_PUBLIC_ENDPOINT`.

---

### SI-03.15 — Fluxo ponta a ponta: upload multipart, processamento, URL única e streaming

**Description:** Prova os entregáveis da fase juntos, com um cliente multipart scriptado e um worker em processo sobre a infra real, e publica o contrato atualizado em `openapi.json` e `api.http`.

**Technical actions:**

1. Criar `test/support/multipart-upload-client.ts` — dado um arquivo, um token, um `title` e um `contentType`: `POST /videos` → lotes de `POST …/upload/part-urls` → `PUT` de cada fatia de `partSizeBytes` na URL → coleta de `ETag` → `POST …/upload/complete`; aceita interromper após N partes e retomar via `GET …/upload/parts` (per `phase-03-videos/TD-07`, `phase-03-videos/TD-18`).
2. Criar `test/videos-flow.e2e-spec.ts` — sobe a app HTTP (com o `ValidationPipe` global de `main.ts`) e um `WorkerModule` em processo no prefixo de teste, gera fixtures com `src/test/media-fixtures.ts` e cobre: upload de várias partes (parte de 5 MiB do env de teste) → `processing` → `ready` → `GET /videos/:publicId` → Range `206` na `streamUrl`, download e thumbnail; retomada após interrupção; fixture fora da allowlist enviada com `contentType: "video/mp4"` (passa no initiate) → `failed`/`UNSUPPORTED_FORMAT` pelo `ffprobe` e `404` no GET (per `phase-03-videos/TD-15`).
3. Acrescentar a `nestjs-project/api.http` as requisições da fase (initiate com `title`/`sizeBytes`/`contentType`, part-urls, parts, complete, abort, get), com variáveis para token e `publicId`.
4. Regenerar `nestjs-project/openapi.json` com `npm run openapi:export` e estender `test/swagger.e2e-spec.ts` para conferir que as seis operações de `/videos` estão documentadas com suas respostas de erro e que o corpo de `POST /videos` traz `title`, `sizeBytes` e `contentType` (per `openapi-docs-nestjs/TD-01`, `openapi-docs-nestjs/TD-02`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Fluxo completo de vídeo | E2E: upload multipart + worker em processo + streaming/download sobre Postgres, storage e Redis reais | `test/videos-flow.e2e-spec.ts` |
| Documento OpenAPI | E2E: operações e respostas de `/videos` presentes | `test/swagger.e2e-spec.ts` (estender) |

_Atualizar a estratégia de object storage no Skill `testing-guide-nestjs-project` fica como tarefa separada (per `phase-03-videos/TD-18`); não faz parte deste SI._

**Dependencies:** SI-03.9 — todas as rotas de upload; SI-03.13 — `WorkerModule`; SI-03.14 — rota de leitura

**Acceptance criteria:**

- Um arquivo MP4 de vários MiB enviado em várias partes pelo cliente scriptado chega a `ready`, e `GET /videos/:publicId` sem token devolve `200` com o `title` enviado, `durationSeconds` > 0 e as três URLs.
- Um `GET` com `Range` na `streamUrl` desse vídeo responde `206` sem baixar o arquivo inteiro; a `downloadUrl` devolve um arquivo com o mesmo tamanho do enviado.
- Um upload interrompido após a primeira parte e retomado com `GET …/upload/parts` termina em `ready` sem reenviar a parte já recebida.
- Um arquivo fora da allowlist, declarado como `video/mp4` no initiate, chega a `failed` com `failure_reason = 'UNSUPPORTED_FORMAT'`, e o `GET /videos/:publicId` dele retorna `404`.
- `nestjs-project/openapi.json` commitado contém as operações `POST /videos`, `POST /videos/{publicId}/upload/part-urls`, `GET /videos/{publicId}/upload/parts`, `POST /videos/{publicId}/upload/complete`, `DELETE /videos/{publicId}/upload` e `GET /videos/{publicId}`, e o schema do corpo de `POST /videos` lista `title`, `sizeBytes` e `contentType` como obrigatórios.

---

### SI-03.16 (amendment of SI-03.1) — Fixar `@nestjs/bullmq@11.0.5` e instalar `ioredis@^5`

**Description:** Ajusta as dependências de fila que o SI-03.1 instalou à revisão de 2026-12-08 da `phase-03-videos/TD-01`. A linha 12.x de `@nestjs/bullmq` e `@nestjs/bull-shared` é ESM puro e quebra o Jest em CommonJS do projeto; 11.0.5 é a última linha CommonJS. `ioredis` é peer opcional do `bullmq` 6 e, sem ele, nenhuma fila conecta. A opção A (BullMQ + Redis) não muda.

**Technical actions:**

1. Em `nestjs-project/package.json`, fixar `@nestjs/bullmq` na versão exata `11.0.5` (sem `^`), manter `bullmq@^6` e declarar `ioredis@^5` como dependência direta (per `phase-03-videos/TD-01`; ver `library-refs.md` → `@nestjs/bullmq`). Instalar dentro do container `nestjs-api` para que o `package-lock.json` acompanhe.
2. Conferir que nenhuma configuração do Jest foi alterada para contornar ESM (sem `transformIgnorePatterns` nem `allowJs` acrescentados por causa da fila).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Dependências de fila | Sem teste novo: as suítes que já sobem o `QueueModule` e o `VideoProcessor` (SI-03.5, SI-03.11, SI-03.15) cobrem o carregamento em CommonJS e a conexão com o Redis | — |

**Dependencies:** SI-03.1 — instalação original das dependências

**Acceptance criteria:**

- `nestjs-project/package.json` declara `"@nestjs/bullmq": "11.0.5"` (versão exata), `bullmq` em `^6` e `ioredis` em `^5`, e `npm ls @nestjs/bullmq ioredis` dentro do container resolve `11.0.5` e uma versão 5.x sem erros de peer.
- `npm test` e `npm run test:e2e` passam sem `Unexpected token 'export'` vindo de `@nestjs/bullmq` ou `@nestjs/bull-shared`.

---

## Technical Specifications

### Data Model

#### Video

Tabela `videos`. Enum PostgreSQL `video_status` com os valores `draft`, `processing`, `ready`, `failed` (per `phase-03-videos/TD-10`). A publicação da Fase 04 será uma coluna separada, nunca novos valores do enum (per `phase-03-videos/TD-10`).

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK, generated | Chave interna; prefixo dos objetos `videos/{videoId}/…` (per `phase-03-videos/TD-05`) |
| public_id | varchar(11) | unique, not null | Identificador público de 11 caracteres base64url (`[A-Za-z0-9_-]`), gerado no initiate; o índice único garante "sem conflito" no banco (per `phase-03-videos/TD-16`) |
| channel_id | uuid | FK → channels.id, not null, `ON DELETE CASCADE` | Canal do usuário autenticado que iniciou o upload; a posse é checada via `channels.user_id` |
| title | varchar(100) | not null | Recebido no corpo do `POST /videos` (initiate), aparado (trim) e validado com 1–100 caracteres antes de gravar (per `phase-03-videos/TD-10`) |
| status | video_status | not null, default `'draft'` | Transições só por update condicional `… WHERE status = <esperado>` (per `phase-03-videos/TD-10`, `phase-03-videos/TD-11`) |
| source_key | varchar(1024) | not null | Chave do arquivo original, gravada no initiate como `videos/{videoId}/source` (per `phase-03-videos/TD-05`, `phase-03-videos/TD-10`) |
| thumbnail_key | varchar(1024) | nullable | Gravada pelo worker como `videos/{videoId}/thumbnail.jpg` quando escreve a thumbnail; nula até o fim do processamento (per `phase-03-videos/TD-05`, `phase-03-videos/TD-13`) |
| upload_id | varchar(1024) | nullable | `UploadId` do multipart na storage; nunca vem do cliente — é lido da linha do dono (per `phase-03-videos/TD-07`). Zerado (`null`) ao completar, falhar ou ser varrido |
| declared_size_bytes | bigint | not null, `> 0` | Tamanho declarado no initiate; ≤ `UPLOAD_MAX_SIZE_BYTES` (per `phase-03-videos/TD-08`) |
| size_bytes | bigint | nullable | `HeadObject.ContentLength` confirmado no Complete (per `phase-03-videos/TD-08`, `phase-03-videos/TD-13`) |
| duration_seconds | double precision | nullable | Preenchido pelo worker via `ffprobe` (per `phase-03-videos/TD-13`) |
| width | integer | nullable | Idem |
| height | integer | nullable | Idem |
| video_codec | varchar(32) | nullable | Idem |
| audio_codec | varchar(32) | nullable | Nulo quando o arquivo não tem trilha de áudio (per `phase-03-videos/TD-13`) |
| container_format | varchar(64) | nullable | `format_name` bruto do `ffprobe`; sem coluna nova de Content-Type — a entrega deriva o Content-Type dele (per `phase-03-videos/TD-13`, `phase-03-videos/TD-15`) |
| failure_reason | varchar(64) | nullable | Código da falha quando `status = 'failed'`: `UPLOAD_SIZE_MISMATCH`, `UPLOAD_EXPIRED`, `UPLOAD_ABORTED`, `UNSUPPORTED_FORMAT`, `PROCESSING_FAILED` (trilha auditável, per `phase-03-videos/TD-09`) |
| created_at | timestamp | not null, auto-generated | `@CreateDateColumn` |
| updated_at | timestamp | not null, auto-generated | `@UpdateDateColumn`; usado pela varredura para idade de rascunhos e de vídeos em `processing` |

O `contentType` enviado no initiate **não** é gravado: a checagem do `ffprobe` no worker continua sendo a fonte da verdade (per `phase-03-videos/TD-15`).

**Relations:** Video → Channel (many-to-one, owning side via `channel_id`); Channel → Video (one-to-many, inverso opcional).
**Indexes:** `(public_id)` — unique; `(channel_id)`; `(status, updated_at)` — varredura horária de rascunhos vencidos e reconciliação de `processing` (per `phase-03-videos/TD-09`, `phase-03-videos/TD-11`).
**Check constraints:** `declared_size_bytes > 0`; `status <> 'failed' OR failure_reason IS NOT NULL`.
**TypeORM notes:** colunas `bigint` voltam como `string` do driver `pg` — usar um `ValueTransformer` para `number` (10 GiB = 10.737.418.240 < `Number.MAX_SAFE_INTEGER`). Enum declarado com `enumName: 'video_status'` para a migration criar o tipo nomeado.

#### Object Storage Layout

Não é tabela; registra as chaves determinísticas, cujos valores ficam gravados em `videos.source_key` e `videos.thumbnail_key` (per `phase-03-videos/TD-05`, `phase-03-videos/TD-11`). Um único bucket privado `S3_BUCKET` (testes usam um bucket próprio, per `phase-03-videos/TD-18`); só o arquivo original é guardado, sem renditions (per `phase-03-videos/TD-05`, `phase-03-videos/TD-15`).

| Object key | Column | Writer | Content | Notes |
|------------|--------|--------|---------|-------|
| `videos/{videoId}/source` | `source_key` (gravada no initiate) | Navegador, via URLs pré-assinadas de `UploadPart` (per `phase-03-videos/TD-07`) | Arquivo original enviado | Multipart com partes fixas de `UPLOAD_PART_SIZE_BYTES` (padrão 64 MiB = 67.108.864 bytes; per `phase-03-videos/TD-08`). Apagado se o `ContentLength` divergir do declarado |
| `videos/{videoId}/thumbnail.jpg` | `thumbnail_key` (gravada pelo worker) | `video-worker` (`PutObject`, per `phase-03-videos/TD-13`) | JPEG, 1280 px de largura, proporção preservada, frame a 10 % da duração (primeiro frame em vídeos muito curtos) | Chave determinística: um retry sobrescreve em vez de duplicar (per `phase-03-videos/TD-11`) |

### API Contracts

> _Backend tier only — `ui_in_scope: deferred` (video UI lands in Phases 04/05), so no BFF tier. The API never carries video bytes: the client sends parts straight to storage over presigned URLs and plays/downloads over presigned GET URLs (per `phase-03-videos/TD-07`, `phase-03-videos/TD-17`). Browser-facing URLs are signed with the **public** S3 client (`S3_PUBLIC_ENDPOINT`), never host-rewritten (per `phase-03-videos/TD-04`). Every endpoint carries the explicit `@nestjs/swagger` decorators (`@ApiOperation`, `@ApiResponse` per status, `@ApiParam`, `@ApiBody`, error responses typed with `ApiErrorEnvelope`) per `openapi-docs-nestjs/TD-01`. Errors use the inherited `{ statusCode, error, message }` envelope (per `phase-02-auth/TD-07`). JSON fields are camelCase, following the field names fixed by the TDs (`sizeBytes`, `contentType`, `title` in `phase-03-videos/TD-10`/`phase-03-videos/TD-15`; `streamUrl`, `downloadUrl`, `thumbnailUrl` in `phase-03-videos/TD-17`) and the `:publicId` path parameter._

#### POST /videos (SI-03.6)

Starts an upload: creates the `draft` row (with its `public_id`, `title` and `source_key`) and the storage multipart upload in the same request, before any byte is sent (per `phase-03-videos/TD-10`, `phase-03-videos/TD-07`, `phase-03-videos/TD-05`). Order: DTO validation → service checks `contentType` allowlist and size limit (no side effect; on failure no multipart is created and no row is written) → generate `id` + `public_id` → `CreateMultipartUpload` at `videos/{videoId}/source` → insert the `draft` row with `title`, `source_key`, `upload_id`, `declared_size_bytes` (per `phase-03-videos/TD-15`, `phase-03-videos/TD-08`).

**Request headers:**
- Authorization: Bearer {access_token}
- Content-Type: application/json

**Request body:**
- title: string, required — trimmed, then 1–100 characters; empty after trim → 400 (per `phase-03-videos/TD-10`)
- sizeBytes: integer, required — ≥ 1; ≤ `UPLOAD_MAX_SIZE_BYTES` (default 10737418240 = 10 GiB), checked in the service because the limit is env-configurable (per `phase-03-videos/TD-08`)
- contentType: string, required — must be exactly `video/mp4`, `video/quicktime` or `video/webm`, checked in the service before `CreateMultipartUpload`; not stored (per `phase-03-videos/TD-15`)

**Response 201:**
- publicId: string — 11-char base64url (per `phase-03-videos/TD-16`)
- title: string — the trimmed, stored title
- status: `"draft"`
- sizeBytes: integer — echo of the declared size
- partSizeBytes: integer — `UPLOAD_PART_SIZE_BYTES` (default 67108864 = 64 MiB; per `phase-03-videos/TD-08`)
- partCount: integer — `ceil(sizeBytes / partSizeBytes)`; every part has `partSizeBytes` except the last

**Error responses:**
- 401 Unauthorized: missing/invalid access token (Nest default body from the inherited `JwtAuthGuard`)
- 422 UNSUPPORTED_FORMAT: `contentType` is not exactly `video/mp4`, `video/quicktime` or `video/webm`; no multipart is created and no row is written (per `phase-03-videos/TD-15`)
- 422 UPLOAD_TOO_LARGE: `sizeBytes` > `UPLOAD_MAX_SIZE_BYTES`
- 400 VALIDATION_ERROR: body fails schema validation — includes `title` missing / not a string / empty after trim / over 100 characters, and `contentType` missing or not a string

---

#### POST /videos/:publicId/upload/part-urls (SI-03.7)

Issues one batch of presigned `UploadPart` URLs; called for the first batch and again for each later batch or after a resume (per `phase-03-videos/TD-08`). The `UploadId` comes from the owner's row, never from the client (per `phase-03-videos/TD-07`).

**Request headers:**
- Authorization: Bearer {access_token}
- Content-Type: application/json

**Request body:**
- partNumbers: integer[], required — 1 to 100 unique items, each in `1..partCount`

**Response 200:**
- parts: `{ partNumber: integer, url: string }[]` — `url` is a presigned `PUT` for that part, signed by the public client, valid `UPLOAD_PART_URL_TTL_SECONDS` (default 3600; per `phase-03-videos/TD-08`). The browser must read the `ETag` response header of each `PUT` (exposed by the bucket CORS, per `phase-03-videos/TD-06`)
- expiresAt: string (ISO-8601) — expiry shared by the whole batch

**Error responses:**
- 401 Unauthorized: missing/invalid access token
- 404 VIDEO_NOT_FOUND: no video with this `publicId`, or the caller does not own it (same response — existence is not revealed)
- 409 VIDEO_NOT_IN_DRAFT: the video is no longer `draft`
- 422 INVALID_UPLOAD_PARTS: a part number is outside `1..partCount`
- 400 VALIDATION_ERROR: body fails schema validation

---

#### GET /videos/:publicId/upload/parts (SI-03.7)

Resume support: lists the parts the storage already holds for the owner's in-progress upload (`ListParts`, per `phase-03-videos/TD-07`).

**Request headers:**
- Authorization: Bearer {access_token}

**Response 200:**
- publicId: string
- partSizeBytes: integer
- partCount: integer
- uploadedParts: `{ partNumber: integer, etag: string, sizeBytes: integer }[]` — ascending by `partNumber`

**Error responses:**
- 401 Unauthorized: missing/invalid access token
- 404 VIDEO_NOT_FOUND: unknown `publicId` or not the owner
- 409 VIDEO_NOT_IN_DRAFT: the video is no longer `draft`
- 409 UPLOAD_EXPIRED: the storage no longer knows the `UploadId` (`NoSuchUpload`); the video is marked `failed` with `failure_reason = 'UPLOAD_EXPIRED'`

---

#### POST /videos/:publicId/upload/complete (SI-03.8)

Finishes the upload, verifies the real size and hands the video to processing (per `phase-03-videos/TD-08`, `phase-03-videos/TD-10`, `phase-03-videos/TD-11`). Order: validate the part list → `CompleteMultipartUpload` on the row's `source_key` → `HeadObject` → size check → conditional `draft → processing` (also sets `size_bytes`, clears `upload_id`) → enqueue `process` with `jobId = videoId`. If the enqueue fails after the commit, the reconciliation sweep re-enqueues (per `phase-03-videos/TD-11`).

**Request headers:**
- Authorization: Bearer {access_token}
- Content-Type: application/json

**Request body:**
- parts: `{ partNumber: integer, etag: string }[]`, required — exactly `partCount` items, part numbers `1..partCount` each once; the service sorts ascending before calling the storage

**Response 202:**
- publicId: string
- status: `"processing"`

**Error responses:**
- 401 Unauthorized: missing/invalid access token
- 404 VIDEO_NOT_FOUND: unknown `publicId` or not the owner
- 409 VIDEO_NOT_IN_DRAFT: the video is no longer `draft` (also a repeated Complete after success)
- 409 UPLOAD_EXPIRED: `NoSuchUpload` from the storage; the video is marked `failed` (`UPLOAD_EXPIRED`)
- 422 INVALID_UPLOAD_PARTS: list does not cover `1..partCount` exactly once, or the storage rejects it (`InvalidPart`, `InvalidPartOrder`, `EntityTooSmall`); the video stays `draft` so the client can retry
- 422 UPLOAD_SIZE_MISMATCH: `HeadObject.ContentLength` ≠ declared `sizeBytes`; the object is deleted and the video is marked `failed` (`UPLOAD_SIZE_MISMATCH`) — presigned part URLs cannot bound bytes on their own (per `phase-03-videos/TD-08`)
- 400 VALIDATION_ERROR: body fails schema validation

---

#### DELETE /videos/:publicId/upload (SI-03.9)

Explicit abort of an in-progress upload, owner-only (per `phase-03-videos/TD-07`). Order: load the owner's `draft` row → `AbortMultipartUpload` with the stored `UploadId` on the row's `source_key` (a `NoSuchUpload` is ignored, so the call is idempotent toward the storage) → conditional `draft → failed` with `failure_reason = 'UPLOAD_ABORTED'`, `upload_id = null`. The row is kept as an audit trail; deleting failed drafts is a Phase 04 management feature (per `phase-03-videos/TD-09`).

**Request headers:**
- Authorization: Bearer {access_token}

**Request body:** none.

**Response 204:** No content.

**Error responses:**
- 401 Unauthorized: missing/invalid access token
- 404 VIDEO_NOT_FOUND: unknown `publicId` or not the owner
- 409 VIDEO_NOT_IN_DRAFT: the video is no longer `draft` (already completed, failed or aborted — a repeated abort returns this)

---

#### GET /videos/:publicId (SI-03.14)

Public playback/download resource. Only `status = ready` videos are reachable, by anyone holding the unique URL, with no authentication and no ownership check; visibility rules stay in Phase 04 (access rule recorded in `phase-03-videos/TD-17`). Returns presigned GET URLs instead of `302` redirects; the storage serves `Range`/`206`, so playback starts without a full download (per `phase-03-videos/TD-17`). The objects are read from the row's `source_key` and `thumbnail_key` (per `phase-03-videos/TD-05`). The storage object carries no reliable Content-Type, so the API sets it per URL with `ResponseContentType`, taken from the pure `container_format` → Content-Type mapping in the videos module (see the table below; per `phase-03-videos/TD-15`, `phase-03-videos/TD-17`).

**Request headers:** none required (route is `@Public()`).

**Response 200:**
- publicId: string
- title: string
- status: `"ready"`
- durationSeconds: number
- width: integer
- height: integer
- videoCodec: string
- audioCodec: string | null
- containerFormat: string — raw ffprobe `format_name`
- sizeBytes: integer
- streamUrl: string — presigned `GET` of `source_key` with `ResponseContentType` = mapped Content-Type (`video/mp4` or `video/webm`), for `<video src={streamUrl}>`
- downloadUrl: string — presigned `GET` of the same object with the same `ResponseContentType` and `ResponseContentDisposition: attachment; filename="{publicId}.{ext}"` (`ext` = `mp4` for `video/mp4`, `webm` for `video/webm`)
- thumbnailUrl: string — presigned `GET` of `thumbnail_key`
- urlsExpireAt: string (ISO-8601) — now + `STREAM_URL_TTL_SECONDS` (default 21600 = 6 h), one TTL for the three URLs. On expiry (a `<video>` error / `403` on a Range request) the client calls this endpoint again and resumes at `currentTime`; a download already started is unaffected (per `phase-03-videos/TD-17`)

**Error responses:**
- 404 VIDEO_NOT_FOUND: unknown `publicId`, malformed `publicId`, or status other than `ready` (drafts, processing and failed videos are not exposed)

**`container_format` → Content-Type mapping** (one pure function in the videos module, per `phase-03-videos/TD-15`):

| ffprobe `format_name` (`container_format`) | Content-Type |
|--------------------------------------------|--------------|
| `mov,mp4,m4a,3gp,3g2,mj2` (MP4 and QuickTime share this value) | `video/mp4` |
| `matroska,webm` | `video/webm` |
| anything else | throws — only these two families can reach `ready` (worker allowlist), so any other value is a bug |

---

#### Validation Rules — Video Upload

- `:publicId` (all routes): must match `^[A-Za-z0-9_-]{11}$`; a malformed value is answered as `404 VIDEO_NOT_FOUND` without a database lookup (it cannot exist).
- `title`: required; trimmed by a `@Transform` (strings only) before validation — the inherited global `ValidationPipe` runs with `transform: true`; then `@IsString`, `@IsNotEmpty` (empty after trim → 400), `@MaxLength(100)` (per `phase-03-videos/TD-10`, `phase-02-auth/TD-06`).
- `sizeBytes`: required, integer (`@IsInt`), `@Min(1)`; upper bound `UPLOAD_MAX_SIZE_BYTES` enforced by the service → `422 UPLOAD_TOO_LARGE`.
- `contentType`: required, `@IsString` (missing or not a string → `400 VALIDATION_ERROR`); the allowlist (`video/mp4`, `video/quicktime`, `video/webm`, exact match) is enforced by the service → `422 UNSUPPORTED_FORMAT` (per `phase-03-videos/TD-15`).
- `partNumbers`: required array, `@ArrayMinSize(1)`, `@ArrayMaxSize(100)`, `@ArrayUnique()`, each `@IsInt` `@Min(1)`; upper bound `partCount` enforced by the service → `422 INVALID_UPLOAD_PARTS`.
- `parts`: required array, `@ArrayMinSize(1)`, `@ArrayMaxSize(10000)` (S3 part limit), nested `@ValidateNested` + `@Type`; `partNumber` `@IsInt` `@Min(1)`; `etag` `@IsString` `@IsNotEmpty` `@MaxLength(128)`. Coverage of `1..partCount` enforced by the service → `422 INVALID_UPLOAD_PARTS`.
- Unknown body properties are rejected by the inherited global `ValidationPipe` settings (`whitelist`, `forbidNonWhitelisted`; `phase-02-auth/TD-06`).

### Authorization Matrix

"Owner" = usuário autenticado cujo canal (`channels.user_id`) é o `channel_id` do vídeo. Rotas de upload usam o `JwtAuthGuard` herdado (per `phase-02-auth/TD-02`); a rota de leitura é `@Public()` (per `phase-03-videos/TD-17`). Para não-donos, as rotas de upload respondem `404 VIDEO_NOT_FOUND` (não revelam existência).

| Endpoint | Anonymous | Authenticated (não dono) | Owner |
|----------|-----------|--------------------------|-------|
| POST /videos | ✗ (401) | ✓ (vira dono do novo rascunho) | — |
| POST /videos/:publicId/upload/part-urls | ✗ (401) | ✗ (404) | ✓ (só em `draft`) |
| GET /videos/:publicId/upload/parts | ✗ (401) | ✗ (404) | ✓ (só em `draft`) |
| POST /videos/:publicId/upload/complete | ✗ (401) | ✗ (404) | ✓ (só em `draft`) |
| DELETE /videos/:publicId/upload | ✗ (401) | ✗ (404) | ✓ (só em `draft`) |
| GET /videos/:publicId | ✓ (só `ready`) | ✓ (só `ready`) | ✓ (só `ready`) |
| Presigned `PUT` de parte (storage) | Quem tiver a URL, até expirar | idem | idem |
| Presigned `GET` stream/download/thumbnail (storage) | Quem tiver a URL, até expirar | idem | idem |

O bucket é totalmente privado (per `phase-03-videos/TD-05`): todo acesso direto à storage passa por URL pré-assinada.

### Error Catalog

**Error response format:** herdado de `phase-02-auth/TD-07` — `{ statusCode: number, error: string, message: string }`, com `error` = código de domínio. Novas exceções estendem `DomainException` (`src/common/exceptions/domain.exception.ts`) e são tratadas pelo `DomainExceptionFilter` existente. Erros de validação seguem `VALIDATION_ERROR` com `message` em array (`ValidationExceptionFilter` existente). O `401` da guarda herdada mantém o corpo padrão do Nest.

**HTTP (API):**

| Code | HTTP | Message | Trigger |
|------|------|---------|---------|
| VIDEO_NOT_FOUND | 404 | Video not found | `publicId` inexistente ou malformado; rota de upload chamada por quem não é dono; `GET /videos/:publicId` com status ≠ `ready` |
| VIDEO_NOT_IN_DRAFT | 409 | Video is not awaiting upload | part-urls / parts / complete / abort (`DELETE /videos/:publicId/upload`) com o vídeo fora de `draft` (inclui Complete ou abort repetidos) |
| UNSUPPORTED_FORMAT | 422 | Unsupported video format | `contentType` do initiate diferente de exatamente `video/mp4`, `video/quicktime` ou `video/webm`; checado no service antes do `CreateMultipartUpload`, nenhuma linha criada (per `phase-03-videos/TD-15`) |
| UPLOAD_TOO_LARGE | 422 | Video exceeds the maximum upload size | `sizeBytes` > `UPLOAD_MAX_SIZE_BYTES` no initiate (per `phase-03-videos/TD-08`) |
| INVALID_UPLOAD_PARTS | 422 | Upload parts are invalid | Part number fora de `1..partCount`; lista do Complete incompleta/duplicada; storage rejeita (`InvalidPart`, `InvalidPartOrder`, `EntityTooSmall`) |
| UPLOAD_SIZE_MISMATCH | 422 | Uploaded size does not match the declared size | `HeadObject.ContentLength` ≠ tamanho declarado no Complete; objeto apagado, vídeo `failed` (per `phase-03-videos/TD-08`) |
| UPLOAD_EXPIRED | 409 | Upload session has expired | Storage responde `NoSuchUpload` em parts/complete; vídeo `failed` |
| VALIDATION_ERROR | 400 | (array de mensagens do class-validator) | Corpo inválido — inclui `title` ausente, vazio após trim ou com mais de 100 caracteres, e `contentType` ausente ou não string (per `phase-03-videos/TD-10`, `phase-03-videos/TD-15`) |

**Motivos de falha persistidos (`videos.failure_reason`, sem resposta HTTP própria):**

| Code | Set by | Trigger |
|------|--------|---------|
| UPLOAD_SIZE_MISMATCH | `VideoUploadService` (Complete) | Ver acima |
| UPLOAD_ABORTED | `VideoUploadService` (abort) | O dono chama `DELETE /videos/:publicId/upload` num rascunho; o multipart é abortado na storage (per `phase-03-videos/TD-07`) |
| UPLOAD_EXPIRED | `VideoUploadService` (parts/complete) ou varredura horária | `NoSuchUpload`, ou rascunho sem Complete há mais de `UPLOAD_DRAFT_TTL_HOURS` (padrão 24 h); o multipart é abortado (per `phase-03-videos/TD-09`) |
| UNSUPPORTED_FORMAT | `VideoProcessor` | `ffprobe` aponta contêiner/codec fora da allowlist reproduzível no navegador, ou o arquivo não é mídia legível; lança `UnrecoverableError` (sem retry, per `phase-03-videos/TD-11`, `phase-03-videos/TD-15`). Mesmo código do 422 do initiate: lá barra o `contentType` declarado, aqui o `ffprobe` é a fonte da verdade |
| PROCESSING_FAILED | Listener `failed` do `VideoProcessor` | Última tentativa esgotada (ffprobe/ffmpeg com erro ou timeout, falha de I/O na storage) ou job travado acima de `maxStalledCount` (per `phase-03-videos/TD-11`) |

### Events/Messages

Fila: BullMQ sobre Redis (`redis:8.12.1`, `--maxmemory-policy noeviction --appendonly yes`), via `@nestjs/bullmq` (per `phase-03-videos/TD-01`). Conexão `REDIS_HOST` (`redis`, nome do serviço Compose) / `REDIS_PORT` (6379); prefixo de chaves `BULLMQ_PREFIX` (padrão `bull`; os testes usam um prefixo próprio para não colidir com o worker de dev, per `phase-03-videos/TD-18`). Todos os consumidores rodam no serviço `video-worker` — mesma imagem, entrypoint próprio com `NestFactory.createApplicationContext` (sem servidor HTTP), concorrência `VIDEO_WORKER_CONCURRENCY` (padrão 1) (per `phase-03-videos/TD-12`). Processadores são singleton (listeners `@OnWorkerEvent` em processadores request-scoped são ignorados).

#### video-processing → `process`

**Payload:**

```json
{ "videoId": "uuid" }
```

**Job options:** `jobId: videoId` (deduplicação), `attempts: 3`, `backoff: { type: 'exponential', delay: 10000 }`, `removeOnComplete: true`, `removeOnFail: { age: 604800 }` (job falho fica 7 dias para diagnóstico).
**Producer:** `VideoUploadService.complete` após o commit `draft → processing`; `VideoMaintenanceProcessor` na reconciliação (per `phase-03-videos/TD-11`).
**Consumer:** `VideoProcessor` (`@Processor('video-processing')`, estende `WorkerHost`) no `video-worker` (per `phase-03-videos/TD-12`).
**Trigger:** upload concluído e tamanho confirmado.
**Processing steps:**
1. Carrega o vídeo; se `status ≠ 'processing'`, encerra sem erro (job repetido é no-op).
2. Assina uma URL `GET` do `source_key` da linha (`videos/{videoId}/source`) com o cliente S3 **interno**, válida `WORKER_SOURCE_URL_TTL_SECONDS` (padrão 900), nova a cada tentativa (per `phase-03-videos/TD-04`, `phase-03-videos/TD-14`, `phase-03-videos/TD-05`).
3. `MediaProbe` (spawn de `ffprobe -v error -print_format json -show_format -show_streams <url>`) → `duration_seconds`, `width`, `height`, `video_codec`, `audio_codec`, `container_format` (`format_name` bruto) (per `phase-03-videos/TD-13`). Contêiner fora das duas famílias da allowlist de `phase-03-videos/TD-15` (`mov,mp4,m4a,3gp,3g2,mj2` e `matroska,webm`), codec fora da allowlist reproduzível no navegador, ou sem stream de vídeo → `UnrecoverableError('UNSUPPORTED_FORMAT')`.
4. `ThumbnailRenderer` (spawn de `ffmpeg -ss <10 % da duração> -i <url> -frames:v 1 -vf scale=1280:-2 -f image2pipe -c:v mjpeg pipe:1`; recai no primeiro frame em vídeos muito curtos) → `PutObject` em `videos/{videoId}/thumbnail.jpg`, `ContentType: image/jpeg` (per `phase-03-videos/TD-13`).
5. Update condicional `processing → ready` gravando os metadados e `thumbnail_key = 'videos/{videoId}/thumbnail.jpg'` (`… WHERE id = :id AND status = 'processing'`, per `phase-03-videos/TD-10`, `phase-03-videos/TD-05`).

Cada processo filho tem timeout `MEDIA_PROCESS_TIMEOUT_SECONDS` (padrão 600), que o schema Joi exige ser menor que `WORKER_SOURCE_URL_TTL_SECONDS`: o ffmpeg faz vários Range requests e cada um precisa começar antes de a URL expirar (per `phase-03-videos/TD-14`). O spawn assíncrono mantém o event loop livre, então a renovação do lock não trava em jobs longos (per `phase-03-videos/TD-11`).
**Failure handling:** `UnrecoverableError` falha o job sem retry; o listener `@OnWorkerEvent('failed')` marca `processing → failed` com `failure_reason = 'UNSUPPORTED_FORMAT'` quando o erro é esse, ou `'PROCESSING_FAILED'` quando `job.attemptsMade >= job.opts.attempts` (tentativas esgotadas ou job travado acima de `maxStalledCount`, padrão 1). Falhas intermediárias apenas reagendam pelo backoff.
**Delivery semantics:** at-least-once; idempotente por `jobId = videoId`, chaves de saída determinísticas e transições condicionais (per `phase-03-videos/TD-11`).

#### video-maintenance → `sweep`

**Payload:**

```json
{}
```

**Scheduler:** `queue.upsertJobScheduler('video-maintenance-sweep', { every: 3600000 }, { name: 'sweep' })`, chamado no boot do `video-worker` (idempotente) (per `phase-03-videos/TD-09`).
**Producer:** o job scheduler do BullMQ.
**Consumer:** `VideoMaintenanceProcessor` (`@Processor('video-maintenance')`) no `video-worker`.
**Trigger:** a cada hora.
**Processing steps (uma varredura compartilhada, per `phase-03-videos/TD-09`, `phase-03-videos/TD-11`):**
1. **Rascunhos abandonados:** vídeos `draft` com `updated_at` mais antigo que `UPLOAD_DRAFT_TTL_HOURS` (padrão 24) → `AbortMultipartUpload` no `source_key` com o `upload_id` da linha (ignorando `NoSuchUpload`) → update condicional `draft → failed`, `failure_reason = 'UPLOAD_EXPIRED'`, `upload_id = null`. Rascunhos falhos não são apagados (exclusão é gestão da Fase 04).
2. **Reconciliação:** vídeos `processing` com `updated_at` mais antigo que `VIDEO_RECONCILE_AFTER_MINUTES` (padrão 15) → `queue.getJob(videoId)`: ausente → reenfileira `process` com `jobId = videoId` (fecha a lacuna commit → enqueue sem outbox); em estado `failed` → marca `failed` com `PROCESSING_FAILED`; demais estados → nada.

**Storage backstop:** o serviço `storage` sobe com `MINIO_API_STALE_UPLOADS_EXPIRY=48h`, maior que o TTL do app, para que a varredura sempre rode antes e registre o estado no banco (per `phase-03-videos/TD-09`).
**Delivery semantics:** at-least-once; cada passo usa updates condicionais e abort idempotente, então uma varredura repetida não causa efeito duplicado.

---

## Dependency Map

```
SI-03.1 (root)
├── SI-03.2 — depends on SI-03.1 (chaves S3_*/REDIS_* no .env)
│   ├── SI-03.3 — depends on SI-03.1 + SI-03.2 (config de storage + serviço storage e bucket de teste)
│   │   └── SI-03.6 — depends on SI-03.3 + SI-03.4 (StorageService + entidade com title/source_key para o rascunho)
│   │       └── SI-03.7 — depends on SI-03.6 (rascunho, exceções e controller)
│   │           ├── SI-03.8 — depends on SI-03.7 + SI-03.5 (fluxo de partes + produtor)
│   │           │   └── SI-03.11 — depends on SI-03.8 + SI-03.5 + SI-03.10 (vídeos em processing + fila + mídia)
│   │           │       ├── SI-03.12 — depends on SI-03.11 (VideoProcessingModule e falha de process)
│   │           │       │   └── SI-03.13 — depends on SI-03.11 + SI-03.12 + SI-03.2 (consumidores + serviços Compose)
│   │           │       └── SI-03.14 — depends on SI-03.11 + SI-03.7 (vídeos ready com thumbnail_key + pipe)
│   │           └── SI-03.9 — depends on SI-03.7 (findOwnedDraft + ParsePublicIdPipe)
│   ├── SI-03.5 — depends on SI-03.1 + SI-03.2 + SI-03.4 (queueConfig + redis + VideosModule)
│   └── SI-03.10 — depends on SI-03.1 + SI-03.2 (timeout em videoConfig + ffmpeg na imagem)
└── SI-03.4 — depends on SI-03.1 (config registrada antes de novos módulos)

SI-03.15 — depends on SI-03.9 + SI-03.13 + SI-03.14 (todas as rotas, WorkerModule e rota de leitura)
```

---

## Deliverables

- [ ] SI-03.1 — Infra: dependências, namespaces de configuração e validação de env
- [ ] SI-03.2 — Infra: serviços Compose `redis`, `storage` e `storage-init` e ffmpeg na imagem
- [ ] SI-03.3 — StorageModule: clientes S3 interno e público e StorageService
- [ ] SI-03.4 — Entidade Video, migration e VideosService
- [ ] SI-03.5 — QueueModule: BullMQ, filas de vídeo e produtor de processamento
- [ ] SI-03.6 — Endpoint POST /videos (pré-cadastro do rascunho e início do upload)
- [ ] SI-03.7 — Endpoints de URLs de parte e retomada do upload
- [ ] SI-03.8 — Endpoint POST /videos/:publicId/upload/complete
- [ ] SI-03.9 — Endpoint DELETE /videos/:publicId/upload (abort explícito)
- [ ] SI-03.10 — Adaptadores de mídia: MediaProbe, ThumbnailRenderer e allowlist de reprodução
- [ ] SI-03.11 — VideoProcessor: processamento automático e geração de thumbnail
- [ ] SI-03.12 — Varredura horária: rascunhos abandonados e reconciliação de processamento
- [ ] SI-03.13 — Entrypoint do worker e serviço Compose `video-worker`
- [ ] SI-03.14 — Endpoint GET /videos/:publicId (streaming, download e thumbnail)
- [ ] SI-03.15 — Fluxo ponta a ponta: upload multipart, processamento, URL única e streaming

**Full test suites:**

- [ ] Backend tests pass (`cd nestjs-project && docker compose exec nestjs-api npm test`)
- [ ] E2E tests pass (`cd nestjs-project && docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation checks pass (`cd nestjs-project && docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`cd nestjs-project && docker compose exec nestjs-api npm run lint`)
- [ ] Project builds successfully (`cd nestjs-project && docker compose exec nestjs-api npm run build`) — emite `dist/main.js` e `dist/worker.js`
