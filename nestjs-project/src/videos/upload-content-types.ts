/**
 * Content types accepted when an upload starts (exact match). The worker's
 * ffprobe check stays the source of truth for the actual file.
 */
export const ACCEPTED_UPLOAD_CONTENT_TYPES: ReadonlySet<string> = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
]);
