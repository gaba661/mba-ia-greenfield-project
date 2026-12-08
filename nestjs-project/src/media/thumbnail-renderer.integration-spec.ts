import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import videoConfig from '../config/video.config';
import {
  createMediaFixtures,
  FIXTURE_HEIGHT,
  FIXTURE_WIDTH,
  removeMediaFixtures,
  type MediaFixtures,
} from '../test/media-fixtures';
import { THUMBNAIL_WIDTH } from './media.constants';
import { MediaModule } from './media.module';
import { MediaProbe } from './media-probe';
import { ThumbnailRenderer } from './thumbnail-renderer';

jest.setTimeout(60000);

const JPEG_MAGIC = Buffer.from([0xff, 0xd8]);

describe('ThumbnailRenderer (integration)', () => {
  let module: TestingModule;
  let renderer: ThumbnailRenderer;
  let probe: MediaProbe;
  let fixtures: MediaFixtures;

  /** Saves the JPEG and reads its dimensions back with ffprobe. */
  const imageSize = async (
    jpeg: Buffer,
    name: string,
  ): Promise<{ width: number; height: number }> => {
    const path = join(fixtures.dir, name);
    await writeFile(path, jpeg);
    const { width, height } = await probe.probe(path);
    return { width, height };
  };

  beforeAll(async () => {
    fixtures = await createMediaFixtures();
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [videoConfig] }),
        MediaModule,
      ],
    }).compile();
    renderer = module.get(ThumbnailRenderer);
    probe = module.get(MediaProbe);
  });

  afterAll(async () => {
    await removeMediaFixtures(fixtures);
    await module?.close();
  });

  it('should render a 1280 px wide JPEG keeping the aspect ratio', async () => {
    const jpeg = await renderer.render(fixtures.mp4, 2);

    expect(jpeg.subarray(0, 2)).toEqual(JPEG_MAGIC);
    expect(await imageSize(jpeg, 'mp4-thumb.jpg')).toEqual({
      width: THUMBNAIL_WIDTH,
      height: (THUMBNAIL_WIDTH * FIXTURE_HEIGHT) / FIXTURE_WIDTH,
    });
  });

  it('should render a thumbnail for a clip shorter than one second', async () => {
    const jpeg = await renderer.render(fixtures.shortClip, 0.5);

    expect(jpeg.subarray(0, 2)).toEqual(JPEG_MAGIC);
    expect((await imageSize(jpeg, 'short-thumb.jpg')).width).toBe(
      THUMBNAIL_WIDTH,
    );
  });

  it('should render a thumbnail for a WebM', async () => {
    const jpeg = await renderer.render(fixtures.webm, 2);

    expect(jpeg.subarray(0, 2)).toEqual(JPEG_MAGIC);
  });
});
