import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Paths of media files generated on demand with `ffmpeg -f lavfi`. */
export interface MediaFixtures {
  dir: string;
  /** MP4, H.264/AAC, 2 s, 640x360. */
  mp4: string;
  /** QuickTime MOV, H.264/AAC, 2 s, 640x360. */
  mov: string;
  /** WebM, VP9/Opus, 2 s, 640x360. */
  webm: string;
  /** MP4, H.264, 2 s, 640x360, no audio stream. */
  mp4NoAudio: string;
  /** MP4, H.264/AAC, 0.5 s, 640x360. */
  shortClip: string;
  /** AVI with MPEG-4 Part 2 video: outside the playback allowlist. */
  unsupported: string;
  /** A text file that is not media at all. */
  notMedia: string;
}

export const FIXTURE_WIDTH = 640;
export const FIXTURE_HEIGHT = 360;

const videoInput = (seconds: number): string[] => [
  '-f',
  'lavfi',
  '-i',
  `testsrc=size=${FIXTURE_WIDTH}x${FIXTURE_HEIGHT}:rate=25:duration=${seconds}`,
];

const audioInput = (seconds: number): string[] => [
  '-f',
  'lavfi',
  '-i',
  `sine=frequency=440:duration=${seconds}`,
];

const H264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];

const ffmpeg = async (args: string[]): Promise<void> => {
  await run('ffmpeg', ['-v', 'error', '-y', ...args]);
};

/**
 * Generates every fixture in a fresh temporary directory. Call
 * `removeMediaFixtures` in `afterAll`.
 */
export const createMediaFixtures = async (): Promise<MediaFixtures> => {
  const dir = await mkdtemp(join(tmpdir(), 'media-fixtures-'));
  const path = (name: string): string => join(dir, name);
  const fixtures: MediaFixtures = {
    dir,
    mp4: path('h264-aac.mp4'),
    mov: path('h264-aac.mov'),
    webm: path('vp9-opus.webm'),
    mp4NoAudio: path('h264-no-audio.mp4'),
    shortClip: path('short-clip.mp4'),
    unsupported: path('mpeg4.avi'),
    notMedia: path('not-media.txt'),
  };

  await Promise.all([
    ffmpeg([
      ...videoInput(2),
      ...audioInput(2),
      ...H264,
      '-c:a',
      'aac',
      fixtures.mp4,
    ]),
    ffmpeg([
      ...videoInput(2),
      ...audioInput(2),
      ...H264,
      '-c:a',
      'aac',
      fixtures.mov,
    ]),
    ffmpeg([
      ...videoInput(2),
      ...audioInput(2),
      '-c:v',
      'libvpx-vp9',
      '-deadline',
      'realtime',
      '-cpu-used',
      '8',
      '-c:a',
      'libopus',
      fixtures.webm,
    ]),
    ffmpeg([...videoInput(2), ...H264, '-an', fixtures.mp4NoAudio]),
    ffmpeg([
      ...videoInput(0.5),
      ...audioInput(0.5),
      ...H264,
      '-c:a',
      'aac',
      fixtures.shortClip,
    ]),
    ffmpeg([...videoInput(2), '-c:v', 'mpeg4', '-an', fixtures.unsupported]),
    writeFile(fixtures.notMedia, 'this is not a video\n'),
  ]);

  return fixtures;
};

/**
 * Writes a multi-MiB MP4 (H.264/AAC, 4 s, 1280x720, about 15 MiB) to `path`.
 * Per-frame noise and a fixed 30 Mbit/s bitrate keep the encoder from
 * compressing it down, so it spans several 5 MiB upload parts. Separate from
 * `createMediaFixtures` so suites that only need small files do not pay for it.
 */
export const createMultiPartMp4 = async (path: string): Promise<void> => {
  await ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=1280x720:rate=25:duration=4,noise=alls=60:allf=t',
    ...audioInput(4),
    ...H264,
    '-b:v',
    '30M',
    '-minrate',
    '30M',
    '-maxrate',
    '30M',
    '-bufsize',
    '30M',
    '-c:a',
    'aac',
    path,
  ]);
};

export const removeMediaFixtures = async (
  fixtures: MediaFixtures | undefined,
): Promise<void> => {
  if (fixtures) {
    await rm(fixtures.dir, { recursive: true, force: true });
  }
};
