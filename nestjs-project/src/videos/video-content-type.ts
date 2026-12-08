/**
 * Content-Type served for a playable video, by ffprobe `format_name`
 * (phase-03-videos/TD-15). MP4 and QuickTime share one `format_name`, and both
 * play as `video/mp4`.
 */
const CONTENT_TYPE_BY_CONTAINER: ReadonlyMap<string, PlaybackContentType> =
  new Map([
    ['mov,mp4,m4a,3gp,3g2,mj2', 'video/mp4'],
    ['matroska,webm', 'video/webm'],
  ]);

const EXTENSION_BY_CONTENT_TYPE = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
} as const;

export type PlaybackContentType = keyof typeof EXTENSION_BY_CONTENT_TYPE;

export type PlaybackExtension =
  (typeof EXTENSION_BY_CONTENT_TYPE)[PlaybackContentType];

/**
 * Only the two playable families reach `ready` (worker allowlist), so any
 * other value is a bug and throws.
 */
export const contentTypeFor = (
  containerFormat: string | null,
): PlaybackContentType => {
  const contentType =
    containerFormat === null
      ? undefined
      : CONTENT_TYPE_BY_CONTAINER.get(containerFormat);
  if (!contentType) {
    throw new Error(
      `No playback Content-Type for container format "${containerFormat}"`,
    );
  }
  return contentType;
};

export const extensionFor = (
  contentType: PlaybackContentType,
): PlaybackExtension => EXTENSION_BY_CONTENT_TYPE[contentType];
