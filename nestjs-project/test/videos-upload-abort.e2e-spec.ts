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
import { StorageUploadNotFoundError } from '../src/storage/storage.errors';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { User } from '../src/users/entities/user.entity';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';

interface PartUrlsBody {
  parts: { partNumber: number; url: string }[];
}

const PASSWORD = 'password123';
const PART_SIZE = 5242880;
// Two parts with the 5 MiB part size of the test env.
const DRAFT_SIZE = 10485760;

describe('videos-upload-abort', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let ownerToken: string;
  let otherToken: string;
  let publicId: string;
  let partUrls: Map<number, string>;

  const http = () => request(app.getHttpServer());
  const abort = (id: string, token?: string) => {
    const req = http().delete(`/videos/${id}/upload`);
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  };
  const errorOf = (res: request.Response): string | undefined =>
    (res.body as { error?: string }).error;

  /** Registers a user (which creates its channel), confirms it and logs in. */
  const verifiedUserToken = async (): Promise<string> => {
    const email = `abort-${randomUUID().slice(0, 8)}@example.com`;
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

  const putPart = (partNumber: number): Promise<Response> =>
    fetch(partUrls.get(partNumber)!, {
      method: 'PUT',
      body: new Uint8Array(randomBytes(PART_SIZE)),
    });

  /** Sends part 1, as the abort scenarios start from a draft with parts. */
  const uploadFirstPart = async (): Promise<void> => {
    const put = await putPart(1);
    expect(put.status).toBe(200);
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
    const urls = await http()
      .post(`/videos/${publicId}/upload/part-urls`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ partNumbers: [1, 2] })
      .expect(200);
    partUrls = new Map(
      (urls.body as PartUrlsBody).parts.map((part) => [
        part.partNumber,
        part.url,
      ]),
    );
  });

  afterEach(async () => {
    // Abort whatever multipart upload a draft still holds in the test bucket.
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

  // 1. Abort explícito do upload

  test('abort-pelo-dono-marca-failed', async () => {
    await uploadFirstPart();
    const before = await draftRow();
    expect(before.upload_id).toEqual(expect.any(String));

    const res = await abort(publicId, ownerToken);

    expect(res.status).toBe(204);
    expect(res.text).toBe('');
    const after = await videoRepository.findOneBy({ id: before.id });
    expect(after).not.toBeNull();
    expect(after!.status).toBe(VideoStatus.FAILED);
    expect(after!.failure_reason).toBe('UPLOAD_ABORTED');
    expect(after!.upload_id).toBeNull();
    await expect(
      storage.listParts(before.source_key, before.upload_id!),
    ).rejects.toBeInstanceOf(StorageUploadNotFoundError);
  });

  test('put-em-url-emitida-antes-do-abort-e-rejeitado', async () => {
    await uploadFirstPart();
    const res = await abort(publicId, ownerToken);
    expect(res.status).toBe(204);

    const put = await putPart(2);

    expect(put.status).toBe(404);
    expect(await put.text()).toContain('NoSuchUpload');
  });

  test('abort-repetido-retorna-409', async () => {
    await uploadFirstPart();
    const first = await abort(publicId, ownerToken);
    expect(first.status).toBe(204);

    const again = await abort(publicId, ownerToken);

    expect(again.status).toBe(409);
    expect(errorOf(again)).toBe('VIDEO_NOT_IN_DRAFT');
  });

  // 2. Abort explícito — respostas de erro

  test('nao-dono-retorna-404-e-mantem-draft', async () => {
    const res = await abort(publicId, otherToken);

    expect(res.status).toBe(404);
    expect(errorOf(res)).toBe('VIDEO_NOT_FOUND');
    const row = await draftRow();
    expect(row.status).toBe(VideoStatus.DRAFT);
    expect(row.upload_id).not.toBeNull();
  });

  test('sem-token-retorna-401', async () => {
    const res = await abort(publicId);

    expect(res.status).toBe(401);
    expect((await draftRow()).status).toBe(VideoStatus.DRAFT);
  });
});
