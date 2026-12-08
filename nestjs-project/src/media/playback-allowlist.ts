import type { MediaMetadata } from './media.types';

/**
 * Browser-playable allowlist (phase-03-videos/TD-15). ffprobe reports one
 * `format_name` for the whole MP4/MOV family and one for Matroska/WebM.
 */
export const PLAYABLE_CONTAINER_FORMATS: ReadonlySet<string> = new Set([
  'mov,mp4,m4a,3gp,3g2,mj2',
  'matroska,webm',
]);

/** Video H.264 / VP8 / VP9 / AV1 (ffprobe `codec_name`). */
export const PLAYABLE_VIDEO_CODECS: ReadonlySet<string> = new Set([
  'h264',
  'vp8',
  'vp9',
  'av1',
]);

/** Audio AAC / MP3 / Opus / Vorbis, or no audio stream. */
export const PLAYABLE_AUDIO_CODECS: ReadonlySet<string> = new Set([
  'aac',
  'mp3',
  'opus',
  'vorbis',
]);

/** True when browsers can play the file as stored (no transcoding). */
export const isPlayable = (
  metadata: Pick<
    MediaMetadata,
    'containerFormat' | 'videoCodec' | 'audioCodec'
  >,
): boolean =>
  PLAYABLE_CONTAINER_FORMATS.has(metadata.containerFormat) &&
  PLAYABLE_VIDEO_CODECS.has(metadata.videoCodec) &&
  (metadata.audioCodec === null ||
    PLAYABLE_AUDIO_CODECS.has(metadata.audioCodec));
