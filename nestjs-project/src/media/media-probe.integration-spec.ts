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
import { MediaProcessError } from './media.errors';
import { MediaModule } from './media.module';
import { MediaProbe } from './media-probe';
import { isPlayable } from './playback-allowlist';

jest.setTimeout(60000);

describe('MediaProbe (integration)', () => {
  let module: TestingModule;
  let probe: MediaProbe;
  let fixtures: MediaFixtures;

  beforeAll(async () => {
    fixtures = await createMediaFixtures();
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [videoConfig] }),
        MediaModule,
      ],
    }).compile();
    probe = module.get(MediaProbe);
  });

  afterAll(async () => {
    await removeMediaFixtures(fixtures);
    await module?.close();
  });

  it('should read duration, size, codecs and container of an MP4', async () => {
    const metadata = await probe.probe(fixtures.mp4);
    const { durationSeconds, ...rest } = metadata;

    expect(rest).toEqual({
      width: FIXTURE_WIDTH,
      height: FIXTURE_HEIGHT,
      videoCodec: 'h264',
      audioCodec: 'aac',
      containerFormat: 'mov,mp4,m4a,3gp,3g2,mj2',
    });
    expect(durationSeconds).toBeCloseTo(2, 0);
    expect(isPlayable(metadata)).toBe(true);
  });

  it('should report the same container format for MOV as for MP4', async () => {
    const mov = await probe.probe(fixtures.mov);

    expect(mov.containerFormat).toBe('mov,mp4,m4a,3gp,3g2,mj2');
    expect(isPlayable(mov)).toBe(true);
  });

  it('should read a WebM as the Matroska/WebM family', async () => {
    const webm = await probe.probe(fixtures.webm);

    expect(webm).toMatchObject({
      videoCodec: 'vp9',
      audioCodec: 'opus',
      containerFormat: 'matroska,webm',
    });
    expect(webm.durationSeconds).toBeCloseTo(2, 0);
    expect(isPlayable(webm)).toBe(true);
  });

  it('should report no audio codec for a file without audio', async () => {
    const metadata = await probe.probe(fixtures.mp4NoAudio);

    expect(metadata.audioCodec).toBeNull();
    expect(isPlayable(metadata)).toBe(true);
  });

  it('should probe a file outside the allowlist, which isPlayable refuses', async () => {
    const metadata = await probe.probe(fixtures.unsupported);

    expect(metadata).toMatchObject({
      videoCodec: 'mpeg4',
      containerFormat: 'avi',
    });
    expect(isPlayable(metadata)).toBe(false);
  });

  it('should fail on a file that is not media', async () => {
    await expect(probe.probe(fixtures.notMedia)).rejects.toBeInstanceOf(
      MediaProcessError,
    );
  });
});
