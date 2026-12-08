import { randomUUID } from 'node:crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { Channel } from '../src/channels/entities/channel.entity';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { User } from '../src/users/entities/user.entity';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';

interface InitiateBody {
  publicId: string;
  title: string;
  status: string;
  sizeBytes: number;
  partSizeBytes: number;
  partCount: number;
  error?: string;
}

const PASSWORD = 'password123';
const VALID_BODY = {
  title: 'Meu vídeo',
  sizeBytes: 200000000,
  contentType: 'video/mp4',
};

describe('videos-upload-initiate', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let token: string;
  let channel: Channel;

  const http = () => request(app.getHttpServer());
  const bodyOf = (res: request.Response): InitiateBody =>
    res.body as InitiateBody;
  const initiate = (body: Record<string, unknown>) =>
    http().post('/videos').set('Authorization', `Bearer ${token}`).send(body);

  /** Registers a user (which creates its channel), confirms it and logs in. */
  const createVerifiedUserWithChannel = async (): Promise<void> => {
    const email = `uploader-${randomUUID().slice(0, 8)}@example.com`;
    await http()
      .post('/auth/register')
      .send({ email, password: PASSWORD })
      .expect(201);
    const user = await dataSource
      .getRepository(User)
      .findOneByOrFail({ email });
    await dataSource
      .getRepository(User)
      .update({ id: user.id }, { is_confirmed: true });
    channel = await dataSource
      .getRepository(Channel)
      .findOneByOrFail({ user_id: user.id });
    const login = await http()
      .post('/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    token = (login.body as { access_token: string }).access_token;
  };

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
    await createVerifiedUserWithChannel();
  });

  afterEach(async () => {
    // Abort the multipart uploads the drafts opened in the test bucket.
    for (const draft of await videoRepository.find()) {
      if (draft.upload_id) {
        await storage.abortMultipartUpload(draft.source_key, draft.upload_id);
      }
    }
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await app.close();
  });

  // 1. POST /videos — pré-cadastro do rascunho e início do upload

  test('initiate-cria-rascunho-e-multipart', async () => {
    const res = await initiate({ ...VALID_BODY, title: '  Meu vídeo  ' });

    expect(res.status).toBe(201);
    const body = bodyOf(res);
    expect(body.publicId).toMatch(/^[A-Za-z0-9_-]{11}$/);
    expect(body).toMatchObject({
      title: 'Meu vídeo',
      status: 'draft',
      sizeBytes: 200000000,
      partSizeBytes: 5242880,
      partCount: 39,
    });

    const row = await videoRepository.findOneByOrFail({
      public_id: body.publicId,
    });
    expect(row.title).toBe('Meu vídeo');
    expect(row.status).toBe(VideoStatus.DRAFT);
    expect(row.upload_id).not.toBeNull();
    expect(row.source_key).toBe(`videos/${row.id}/source`);
    expect(row.channel_id).toBe(channel.id);
  });

  test('rascunhos-em-sequencia-tem-public-ids-distintos', async () => {
    const first = await initiate(VALID_BODY);
    const second = await initiate(VALID_BODY);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(bodyOf(first).publicId).not.toBe(bodyOf(second).publicId);
    expect(
      await videoRepository.countBy({
        channel_id: channel.id,
        status: VideoStatus.DRAFT,
      }),
    ).toBe(2);
  });

  // 2. POST /videos — respostas de erro

  test('content-type-fora-da-allowlist-retorna-422', async () => {
    const avi = await initiate({
      ...VALID_BODY,
      contentType: 'video/x-msvideo',
    });
    expect(avi.status).toBe(422);
    expect(bodyOf(avi).error).toBe('UNSUPPORTED_FORMAT');

    const upperCase = await initiate({
      ...VALID_BODY,
      contentType: 'video/MP4',
    });
    expect(upperCase.status).toBe(422);
    expect(bodyOf(upperCase).error).toBe('UNSUPPORTED_FORMAT');

    expect(await videoRepository.count()).toBe(0);
  });

  test('tamanho-acima-do-limite-retorna-422', async () => {
    const res = await initiate({
      title: 'Grande',
      sizeBytes: 10737418241,
      contentType: 'video/mp4',
    });

    expect(res.status).toBe(422);
    expect(bodyOf(res).error).toBe('UPLOAD_TOO_LARGE');
    expect(await videoRepository.count()).toBe(0);
  });

  test('title-invalido-retorna-400', async () => {
    for (const body of [
      { sizeBytes: VALID_BODY.sizeBytes, contentType: VALID_BODY.contentType },
      { ...VALID_BODY, title: '   ' },
      { ...VALID_BODY, title: 'a'.repeat(101) },
    ]) {
      const res = await initiate(body);
      expect(res.status).toBe(400);
      expect(bodyOf(res).error).toBe('VALIDATION_ERROR');
    }
  });

  test('content-type-ausente-ou-nao-string-retorna-400', async () => {
    for (const body of [
      { title: VALID_BODY.title, sizeBytes: VALID_BODY.sizeBytes },
      { ...VALID_BODY, contentType: 42 },
    ]) {
      const res = await initiate(body);
      expect(res.status).toBe(400);
      expect(bodyOf(res).error).toBe('VALIDATION_ERROR');
    }
  });

  test('size-zero-ou-propriedade-desconhecida-retorna-400', async () => {
    for (const body of [
      { ...VALID_BODY, sizeBytes: 0 },
      { ...VALID_BODY, channelId: 'x' },
    ]) {
      const res = await initiate(body);
      expect(res.status).toBe(400);
      expect(bodyOf(res).error).toBe('VALIDATION_ERROR');
    }
  });

  test('sem-token-retorna-401', async () => {
    const res = await http().post('/videos').send(VALID_BODY);

    expect(res.status).toBe(401);
    expect(await videoRepository.count()).toBe(0);
  });
});
