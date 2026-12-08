import { randomBytes, randomUUID } from 'node:crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { User } from '../src/users/entities/user.entity';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';

interface PartUrlsBody {
  parts: { partNumber: number; url: string }[];
  expiresAt: string;
  error?: string;
}

interface UploadedPartsBody {
  publicId: string;
  partSizeBytes: number;
  partCount: number;
  uploadedParts: { partNumber: number; etag: string; sizeBytes: number }[];
  error?: string;
}

const PASSWORD = 'password123';
const PART_SIZE = 5242880;
// Two parts with the 5 MiB part size of the test env.
const DRAFT_SIZE = 10485760;
const PART_URL_TTL_SECONDS = 3600;

describe('videos-upload-parts', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let ownerToken: string;
  let otherToken: string;
  let publicId: string;

  const http = () => request(app.getHttpServer());
  const partUrls = (id: string, token: string, partNumbers: unknown) =>
    http()
      .post(`/videos/${id}/upload/part-urls`)
      .set('Authorization', `Bearer ${token}`)
      .send({ partNumbers });
  const uploadedParts = (id: string, token: string) =>
    http()
      .get(`/videos/${id}/upload/parts`)
      .set('Authorization', `Bearer ${token}`);
  const errorOf = (res: request.Response): string | undefined =>
    (res.body as { error?: string }).error;

  /** Registers a user (which creates its channel), confirms it and logs in. */
  const verifiedUserToken = async (): Promise<string> => {
    const email = `parts-${randomUUID().slice(0, 8)}@example.com`;
    await http()
      .post('/auth/register')
      .send({ email, password: PASSWORD })
      .expect(201);
    await dataSource
      .getRepository(User)
      .update({ email }, { is_confirmed: true });
    const login = await http()
      .post('/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    return (login.body as { access_token: string }).access_token;
  };

  const draftRow = (): Promise<Video> =>
    videoRepository.findOneByOrFail({ public_id: publicId });

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    storage = moduleFixture.get(StorageService);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
    jest
      .spyOn(moduleFixture.get(MailService), 'sendConfirmationEmail')
      .mockResolvedValue(undefined);
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
    ownerToken = await verifiedUserToken();
    otherToken = await verifiedUserToken();
    const draft = await http()
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        title: 'Two parts',
        sizeBytes: DRAFT_SIZE,
        contentType: 'video/mp4',
      })
      .expect(201);
    publicId = (draft.body as { publicId: string }).publicId;
  });

  afterEach(async () => {
    // Abort whatever multipart upload the draft still holds in the test bucket.
    for (const video of await videoRepository.find()) {
      if (video.upload_id) {
        await storage.abortMultipartUpload(video.source_key, video.upload_id);
      }
    }
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await app.close();
  });

  // 1. URLs de parte e retomada do upload

  test('dono-recebe-lote-de-urls-de-parte', async () => {
    const requestedAt = Date.now();

    const res = await partUrls(publicId, ownerToken, [1, 2]);

    expect(res.status).toBe(200);
    const body = res.body as PartUrlsBody;
    expect(body.parts).toHaveLength(2);
    expect(body.parts.map((part) => part.partNumber)).toEqual([1, 2]);
    for (const part of body.parts) {
      expect(part.url).toEqual(expect.any(String));
    }
    expect(body.expiresAt).toBe(new Date(body.expiresAt).toISOString());
    const ahead = Date.parse(body.expiresAt) - requestedAt;
    expect(ahead).toBeGreaterThan((PART_URL_TTL_SECONDS - 60) * 1000);
    expect(ahead).toBeLessThanOrEqual((PART_URL_TTL_SECONDS + 60) * 1000);
  });

  test('put-na-url-de-parte-retorna-etag', async () => {
    const res = await partUrls(publicId, ownerToken, [1]);
    expect(res.status).toBe(200);
    const { url } = (res.body as PartUrlsBody).parts[0];

    const put = await fetch(url, {
      method: 'PUT',
      body: new Uint8Array(randomBytes(PART_SIZE)),
    });

    expect(put.status).toBe(200);
    expect(put.headers.get('etag')).toBeTruthy();
  });

  test('lista-partes-ja-recebidas-para-retomar', async () => {
    const urls = await partUrls(publicId, ownerToken, [1]);
    const put = await fetch((urls.body as PartUrlsBody).parts[0].url, {
      method: 'PUT',
      body: new Uint8Array(randomBytes(PART_SIZE)),
    });
    expect(put.status).toBe(200);
    const etag = put.headers.get('etag');
    expect(etag).toBeTruthy();

    const res = await uploadedParts(publicId, ownerToken);

    expect(res.status).toBe(200);
    const body = res.body as UploadedPartsBody;
    expect(body).toMatchObject({
      publicId,
      partSizeBytes: PART_SIZE,
      partCount: 2,
    });
    expect(body.uploadedParts).toContainEqual({
      partNumber: 1,
      etag,
      sizeBytes: PART_SIZE,
    });
    const numbers = body.uploadedParts.map((part) => part.partNumber);
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
  });

  // 2. URLs de parte e retomada — respostas de erro

  test('numeros-de-parte-invalidos', async () => {
    const outOfRange = await partUrls(publicId, ownerToken, [3]);
    expect(outOfRange.status).toBe(422);
    expect(errorOf(outOfRange)).toBe('INVALID_UPLOAD_PARTS');

    const tooMany = await partUrls(
      publicId,
      ownerToken,
      Array.from({ length: 101 }, (_, i) => i + 1),
    );
    expect(tooMany.status).toBe(400);
    expect(errorOf(tooMany)).toBe('VALIDATION_ERROR');

    const repeated = await partUrls(publicId, ownerToken, [1, 1]);
    expect(repeated.status).toBe(400);
    expect(errorOf(repeated)).toBe('VALIDATION_ERROR');
  });

  test('nao-dono-ou-public-id-malformado-retorna-404', async () => {
    const responses = [
      await partUrls(publicId, otherToken, [1]),
      await uploadedParts(publicId, otherToken),
      await partUrls('abc', ownerToken, [1]),
      await uploadedParts('abc', ownerToken),
    ];

    for (const res of responses) {
      expect(res.status).toBe(404);
      expect(errorOf(res)).toBe('VIDEO_NOT_FOUND');
    }
  });

  test('video-fora-de-draft-retorna-409', async () => {
    const row = await draftRow();
    await videoRepository.update(
      { id: row.id },
      { status: VideoStatus.PROCESSING },
    );
    expect((await draftRow()).status).toBe(VideoStatus.PROCESSING);

    const urls = await partUrls(publicId, ownerToken, [1]);
    expect(urls.status).toBe(409);
    expect(errorOf(urls)).toBe('VIDEO_NOT_IN_DRAFT');

    const parts = await uploadedParts(publicId, ownerToken);
    expect(parts.status).toBe(409);
    expect(errorOf(parts)).toBe('VIDEO_NOT_IN_DRAFT');
  });

  test('upload-abortado-na-storage-retorna-409-expirado', async () => {
    const row = await draftRow();
    await expect(
      storage.abortMultipartUpload(row.source_key, row.upload_id!),
    ).resolves.toBeUndefined();

    const res = await uploadedParts(publicId, ownerToken);

    expect(res.status).toBe(409);
    expect(errorOf(res)).toBe('UPLOAD_EXPIRED');
    const after = await draftRow();
    expect(after.status).toBe(VideoStatus.FAILED);
    expect(after.failure_reason).toBe('UPLOAD_EXPIRED');
    expect(after.upload_id).toBeNull();
  });
});
