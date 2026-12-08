/** Stream and container metadata extracted by `MediaProbe`. */
export interface MediaMetadata {
  durationSeconds: number;
  width: number;
  height: number;
  videoCodec: string;
  /** `null` when the file has no audio stream. */
  audioCodec: string | null;
  /** Raw ffprobe `format_name`, e.g. `mov,mp4,m4a,3gp,3g2,mj2`. */
  containerFormat: string;
}
