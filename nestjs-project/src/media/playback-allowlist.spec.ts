import { isPlayable } from './playback-allowlist';

const MP4_FAMILY = 'mov,mp4,m4a,3gp,3g2,mj2';
const WEBM_FAMILY = 'matroska,webm';

describe('isPlayable', () => {
  it.each([
    [MP4_FAMILY, 'h264', 'aac'],
    [MP4_FAMILY, 'h264', 'mp3'],
    [MP4_FAMILY, 'av1', null],
    [WEBM_FAMILY, 'vp9', 'opus'],
    [WEBM_FAMILY, 'vp8', 'vorbis'],
    [WEBM_FAMILY, 'av1', 'opus'],
  ])(
    'should accept container %s with video %s and audio %s',
    (containerFormat, videoCodec, audioCodec) => {
      expect(isPlayable({ containerFormat, videoCodec, audioCodec })).toBe(
        true,
      );
    },
  );

  it.each([
    { container: 'avi', video: 'mpeg4', audio: null, why: 'container' },
    { container: 'flv', video: 'h264', audio: 'aac', why: 'container' },
    { container: 'mp4', video: 'h264', audio: 'aac', why: 'partial name' },
    { container: MP4_FAMILY, video: 'hevc', audio: 'aac', why: 'video codec' },
    { container: MP4_FAMILY, video: 'mpeg4', audio: 'aac', why: 'video codec' },
    { container: MP4_FAMILY, video: 'h264', audio: 'ac3', why: 'audio codec' },
    { container: WEBM_FAMILY, video: 'vp9', audio: 'flac', why: 'audio codec' },
  ])(
    'should refuse $container with video $video and audio $audio ($why)',
    ({ container, video, audio }) => {
      expect(
        isPlayable({
          containerFormat: container,
          videoCodec: video,
          audioCodec: audio,
        }),
      ).toBe(false);
    },
  );
});
