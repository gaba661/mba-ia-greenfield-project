import { Injectable } from '@nestjs/common';
import {
  MEDIA_BINARIES,
  THUMBNAIL_FRAME_RATIO,
  THUMBNAIL_MIN_DURATION_SECONDS,
  THUMBNAIL_WIDTH,
} from './media.constants';
import { MediaProcess } from './media-process';

/** Renders one JPEG frame of a video with `ffmpeg`. */
@Injectable()
export class ThumbnailRenderer {
  constructor(private readonly mediaProcess: MediaProcess) {}

  /**
   * Returns a JPEG of the frame at 10 % of the duration (the first frame for
   * videos under 1 s), 1280 px wide with the original aspect ratio.
   */
  async render(url: string, durationSeconds: number): Promise<Buffer> {
    const seekSeconds =
      durationSeconds < THUMBNAIL_MIN_DURATION_SECONDS
        ? 0
        : durationSeconds * THUMBNAIL_FRAME_RATIO;
    return this.mediaProcess.run(MEDIA_BINARIES.FFMPEG, [
      '-v',
      'error',
      '-ss',
      seekSeconds.toFixed(3),
      '-i',
      url,
      '-frames:v',
      '1',
      '-vf',
      `scale=${THUMBNAIL_WIDTH}:-2`,
      '-f',
      'image2pipe',
      '-c:v',
      'mjpeg',
      'pipe:1',
    ]);
  }
}
