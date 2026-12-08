export const MEDIA_BINARIES = {
  FFPROBE: 'ffprobe',
  FFMPEG: 'ffmpeg',
} as const;

/** How much of a failed process's stderr is kept in the error message. */
export const STDERR_TAIL_BYTES = 2048;

export const THUMBNAIL_WIDTH = 1280;

/** The thumbnail frame is taken at this fraction of the duration. */
export const THUMBNAIL_FRAME_RATIO = 0.1;

/** Videos shorter than this use the first frame for the thumbnail. */
export const THUMBNAIL_MIN_DURATION_SECONDS = 1;
