import { Module } from '@nestjs/common';
import { MediaProbe } from './media-probe';
import { MediaProcess } from './media-process';
import { ThumbnailRenderer } from './thumbnail-renderer';

/**
 * ffprobe/ffmpeg adapters. `isPlayable` is a pure function: import it from
 * `./playback-allowlist`.
 */
@Module({
  providers: [MediaProcess, MediaProbe, ThumbnailRenderer],
  exports: [MediaProbe, ThumbnailRenderer],
})
export class MediaModule {}
