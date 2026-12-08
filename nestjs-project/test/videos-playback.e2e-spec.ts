import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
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
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import {
  createMediaFixtures,
  FIXTURE_HEIGHT,
  FIXTURE_WIDTH,
  removeMediaFixtures,
  type MediaFixtures,
} from '../src/test/media-fixtures';
import { User } from '../src/users/entities/user.entity';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import { generatePublicId } from '../src/videos/public-id.util';
import { sourceKey, thumbnailKey } from '../src/videos/video-object-keys';

interface PlaybackBody {
  publicId: string;
  title: string;
  status: string;
  durationSeconds: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string | null;
  containerFormat: string;
  sizeBytes: number;
  streamUrl: string;
  downloadUrl: string;
  thumbnailUrl: string;
  urlsExpireAt: string;
}

const MP4_FAMILY = 'mov,mp4,m4a,3gp,3g2,mj2';
const WEBM_FAMILY = 'matroska,webm';
const STREAM_URL_TTL_SECONDS = 21600;
const THUMBNAIL_BYTES = Buffer.from('thumbnail jpeg bytes');

describe('videos-playback', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let fixtures: MediaFixtures;
  let channel: Channel;

  const http = () => request(app.getHttpServer());
  const getVideo = (publicId: string) => http().get(`/videos/${publicId}`);
  const errorOf = (res: request.Response): string | undefined =>
    (res.body as { error?: string }).error;
  const bodyOf = (res: request.Response): PlaybackBody =>
    res.body as PlaybackBody;

  /** A user with its channel, created straight in the database. */
  const createChannel = async (): Promise<Channel> => {
    const suffix = randomUUID().slice(0, 8);
    const user = await dataSource.getRepository(User).save({
      email: `playback-${suffix}@example.com`,
      password: 'hashed',
    });
    return dataSource.getRepository(Channel).save({
      name: 'Uploader',
      nickname: `playback-${suffix}`,
      user_id: user.id,
    });
  };

  /** A `ready` row whose source and thumbnail are in the test bucket. */
  const insertReadyVideo = async (
    file: string,
    containerFormat: string,
  ): Promise<{ video: Video; bytes: Buffer }> => {
    const id = randomUUID();
    const bytes = await readFile(file);
    await storage.putObject(sourceKey(id), bytes, 'application/octet-stream');
    await storage.putObject(thumbnailKey(id), THUMBNAIL_BYTES, 'image/jpeg');
    const isWebm = containerFormat === WEBM_FAMILY;
    const video = await videoRepository.save({
      id,
      public_id: generatePublicId(),
      channel_id: channel.id,
      title: 'Trip to the coast',
      status: VideoStatus.READY,
      source_key: sourceKey(id),
      thumbnail_key: thumbnailKey(id),
      declared_size_bytes: bytes.length,
      size_bytes: bytes.length,
      duration_seconds: 2,
      width: FIXTURE_WIDTH,
      height: FIXTURE_HEIGHT,
      video_codec: isWebm ? 'vp9' : 'h264',
      audio_codec: isWebm ? 'opus' : 'aac',
      container_format: containerFormat,
    });
    return { video, bytes };
  };

  /** A row in a non-ready status; its objects are never read. */
  const insertVideoIn = async (status: VideoStatus): Promise<Video> => {
    const id = randomUUID();
    return videoRepository.save({
      id,
      public_id: generatePublicId(),
      channel_id: channel.id,
      title: `A ${status} video`,
      status,
      source_key: sourceKey(id),
      upload_id: status === VideoStatus.DRAFT ? 'upload-id' : null,
      declared_size_bytes: 1000,
      failure_reason:
        status === VideoStatus.FAILED ? 'PROCESSING_FAILED' : null,
    });
  };

  const playbackOf = async (publicId: string): Promise<PlaybackBody> => {
    const res = await getVideo(publicId).expect(200);
    return bodyOf(res);
  };

  const rangeOf = (url: string): Promise<Response> =>
    fetch(url, { headers: { Range: 'bytes=0-1023' } });

  beforeAll(async () => {
    fixtures = await createMediaFixtures();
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
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
    channel = await createChannel();
  });

  afterEach(async () => {
    for (const video of await videoRepository.find()) {
      if (video.status !== VideoStatus.READY) continue;
      await storage.deleteObject(video.source_key);
      if (video.thumbnail_key) {
        await storage.deleteObject(video.thumbnail_key);
      }
    }
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await app.close();
    await removeMediaFixtures(fixtures);
  });

  // 1. GET /videos/:publicId — streaming, download e thumbnail

  test('video-ready-anonimo-retorna-metadados-e-urls', async () => {
    const { video } = await insertReadyVideo(fixtures.mp4, MP4_FAMILY);
    const requestedAt = Date.now();

    const res = await getVideo(video.public_id);

    expect(res.status).toBe(200);
    const body = bodyOf(res);
    expect(body).toMatchObject({
      publicId: video.public_id,
      title: video.title,
      status: 'ready',
      durationSeconds: video.duration_seconds,
      width: video.width,
      height: video.height,
      videoCodec: video.video_codec,
      audioCodec: video.audio_codec,
      containerFormat: video.container_format,
      sizeBytes: video.size_bytes,
    });
    for (const url of [body.streamUrl, body.downloadUrl, body.thumbnailUrl]) {
      expect(typeof url).toBe('string');
      expect(url.length).toBeGreaterThan(0);
      expect(new URL(url).host).toBe(
        new URL(process.env.S3_PUBLIC_ENDPOINT!).host,
      );
    }
    const expiresAt = Date.parse(body.urlsExpireAt);
    expect(new Date(expiresAt).toISOString()).toBe(body.urlsExpireAt);
    const expectedAt = requestedAt + STREAM_URL_TTL_SECONDS * 1000;
    expect(Math.abs(expiresAt - expectedAt)).toBeLessThan(10_000);
  });

  test('stream-url-atende-range-com-content-type-mapeado', async () => {
    const cases = [
      { file: fixtures.mp4, family: MP4_FAMILY, contentType: 'video/mp4' },
      { file: fixtures.mov, family: MP4_FAMILY, contentType: 'video/mp4' },
      { file: fixtures.webm, family: WEBM_FAMILY, contentType: 'video/webm' },
    ];

    for (const { file, family, contentType } of cases) {
      const { video } = await insertReadyVideo(file, family);
      const { streamUrl } = await playbackOf(video.public_id);

      const res = await rangeOf(streamUrl);

      expect(res.status).toBe(206);
      expect(res.headers.get('content-type')).toBe(contentType);
      expect((await res.arrayBuffer()).byteLength).toBe(1024);
    }
  });

  test('download-url-entrega-arquivo-como-anexo', async () => {
    const mp4 = await insertReadyVideo(fixtures.mp4, MP4_FAMILY);
    const mp4Playback = await playbackOf(mp4.video.public_id);
    const mp4StreamType = (await rangeOf(mp4Playback.streamUrl)).headers.get(
      'content-type',
    );

    const mp4Res = await fetch(mp4Playback.downloadUrl);

    expect(mp4Res.status).toBe(200);
    expect(mp4Res.headers.get('content-disposition')).toBe(
      `attachment; filename="${mp4.video.public_id}.mp4"`,
    );
    expect(mp4Res.headers.get('content-type')).toBe('video/mp4');
    expect(mp4Res.headers.get('content-type')).toBe(mp4StreamType);
    expect((await mp4Res.arrayBuffer()).byteLength).toBe(mp4.bytes.length);

    const webm = await insertReadyVideo(fixtures.webm, WEBM_FAMILY);
    const { downloadUrl } = await playbackOf(webm.video.public_id);

    const webmRes = await fetch(downloadUrl);

    expect(webmRes.status).toBe(200);
    expect(webmRes.headers.get('content-disposition')).toBe(
      `attachment; filename="${webm.video.public_id}.webm"`,
    );
    expect(webmRes.headers.get('content-type')).toBe('video/webm');
    expect((await webmRes.arrayBuffer()).byteLength).toBe(webm.bytes.length);
  });

  test('thumbnail-url-entrega-jpeg', async () => {
    const { video } = await insertReadyVideo(fixtures.mp4, MP4_FAMILY);
    const { thumbnailUrl } = await playbackOf(video.public_id);

    const res = await fetch(thumbnailUrl);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
  });

  // 2. GET /videos/:publicId — vídeos não expostos

  test('video-nao-ready-inexistente-ou-malformado-retorna-404', async () => {
    const hidden = await Promise.all([
      insertVideoIn(VideoStatus.DRAFT),
      insertVideoIn(VideoStatus.PROCESSING),
      insertVideoIn(VideoStatus.FAILED),
    ]);

    for (const video of hidden) {
      const res = await getVideo(video.public_id);
      expect(res.status).toBe(404);
      expect(errorOf(res)).toBe('VIDEO_NOT_FOUND');
    }

    const unknown = await getVideo(generatePublicId());
    expect(unknown.status).toBe(404);
    expect(errorOf(unknown)).toBe('VIDEO_NOT_FOUND');

    const malformed = await getVideo('abc');
    expect(malformed.status).toBe(404);
    expect(errorOf(malformed)).toBe('VIDEO_NOT_FOUND');
  });
});
