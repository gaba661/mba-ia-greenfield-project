import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import uploadConfig from '../config/upload.config';
import videoConfig from '../config/video.config';
import { QueueModule } from '../queue/queue.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import {
  createMediaFixtures,
  FIXTURE_HEIGHT,
  FIXTURE_WIDTH,
  removeMediaFixtures,
  type MediaFixtures,
} from '../test/media-fixtures';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import { VideoDeliveryService } from './video-delivery.service';
import { sourceKey, thumbnailKey } from './video-object-keys';
import { VideoNotFoundException } from './video.exceptions';
import { VideosModule } from './videos.module';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

const MP4_FAMILY = 'mov,mp4,m4a,3gp,3g2,mj2';
const WEBM_FAMILY = 'matroska,webm';
const THUMBNAIL_BYTES = Buffer.from('thumbnail jpeg bytes');

describe('VideoDeliveryService (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let service: VideoDeliveryService;
  let storage: StorageService;
  let videoRepository: Repository<Video>;
  let fixtures: MediaFixtures;
  let channel: Channel;

  /**
   * Stores `file` as the source and a thumbnail in the test bucket, and
   * inserts a `ready` row pointing at them.
   */
  const readyVideoFrom = async (
    file: string,
    containerFormat: string,
  ): Promise<{ video: Video; bytes: Buffer }> => {
    const id = randomUUID();
    const bytes = await readFile(file);
    await storage.putObject(sourceKey(id), bytes, 'application/octet-stream');
    await storage.putObject(thumbnailKey(id), THUMBNAIL_BYTES, 'image/jpeg');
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
      video_codec: containerFormat === WEBM_FAMILY ? 'vp9' : 'h264',
      audio_codec: containerFormat === WEBM_FAMILY ? 'opus' : 'aac',
      container_format: containerFormat,
    });
    return { video, bytes };
  };

  const rangeOf = (url: string): Promise<Response> =>
    fetch(url, { headers: { Range: 'bytes=0-1023' } });

  beforeAll(async () => {
    fixtures = await createMediaFixtures();
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [queueConfig, storageConfig, uploadConfig, videoConfig],
        }),
        QueueModule,
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        VideosModule,
      ],
    }).compile();
    service = module.get(VideoDeliveryService);
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const suffix = randomUUID().slice(0, 8);
    const user = await dataSource.getRepository(User).save({
      email: `viewer-${suffix}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'Uploader',
      nickname: `uploader-${suffix}`,
      user_id: user.id,
    });
  });

  afterEach(async () => {
    for (const video of await videoRepository.find()) {
      await storage.deleteObject(video.source_key);
      if (video.thumbnail_key) {
        await storage.deleteObject(video.thumbnail_key);
      }
    }
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await module.close();
    await removeMediaFixtures(fixtures);
  });

  it.each([
    ['MP4', 'mp4', MP4_FAMILY, 'video/mp4'],
    ['MOV', 'mov', MP4_FAMILY, 'video/mp4'],
    ['WebM', 'webm', WEBM_FAMILY, 'video/webm'],
  ] as const)(
    'should serve a Range request on the stream URL of a %s source as 206 with the mapped Content-Type',
    async (_label, fixture, containerFormat, contentType) => {
      const { video } = await readyVideoFrom(
        fixtures[fixture],
        containerFormat,
      );

      const { streamUrl } = await service.getPlayable(video.public_id);
      const res = await rangeOf(streamUrl);

      expect(res.status).toBe(206);
      expect(res.headers.get('content-type')).toBe(contentType);
      expect((await res.arrayBuffer()).byteLength).toBe(1024);
    },
  );

  it('should serve the whole file on the download URL as an attachment named {publicId}.mp4', async () => {
    const { video, bytes } = await readyVideoFrom(fixtures.mp4, MP4_FAMILY);

    const { downloadUrl } = await service.getPlayable(video.public_id);
    const res = await fetch(downloadUrl);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="${video.public_id}.mp4"`,
    );
    expect(res.headers.get('content-type')).toBe('video/mp4');
    expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
  });

  it('should name the download of a WebM source {publicId}.webm', async () => {
    const { video } = await readyVideoFrom(fixtures.webm, WEBM_FAMILY);

    const { downloadUrl } = await service.getPlayable(video.public_id);
    const res = await fetch(downloadUrl);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="${video.public_id}.webm"`,
    );
    expect(res.headers.get('content-type')).toBe('video/webm');
  });

  it('should serve the thumbnail URL as image/jpeg', async () => {
    const { video } = await readyVideoFrom(fixtures.mp4, MP4_FAMILY);

    const { thumbnailUrl } = await service.getPlayable(video.public_id);
    const res = await fetch(thumbnailUrl);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await res.arrayBuffer()).equals(THUMBNAIL_BYTES)).toBe(
      true,
    );
  });

  it('should not expose a video read from the database in a status other than ready', async () => {
    const { video } = await readyVideoFrom(fixtures.mp4, MP4_FAMILY);
    await videoRepository.update(
      { id: video.id },
      { status: VideoStatus.PROCESSING },
    );

    await expect(service.getPlayable(video.public_id)).rejects.toBeInstanceOf(
      VideoNotFoundException,
    );
  });
});
