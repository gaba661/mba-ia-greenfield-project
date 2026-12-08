/** Deterministic object keys of a video in the storage bucket. */
export const sourceKey = (videoId: string): string =>
  `videos/${videoId}/source`;

export const thumbnailKey = (videoId: string): string =>
  `videos/${videoId}/thumbnail.jpg`;
