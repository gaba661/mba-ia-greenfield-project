import { Injectable } from '@nestjs/common';
import { MEDIA_BINARIES } from './media.constants';
import { MediaNoVideoStreamError } from './media.errors';
import { MediaProcess } from './media-process';
import type { MediaMetadata } from './media.types';

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { format_name?: string; duration?: string };
}

/** Extracts duration and stream metadata with `ffprobe`. */
@Injectable()
export class MediaProbe {
  constructor(private readonly mediaProcess: MediaProcess) {}

  /**
   * Probes a file path or URL. Throws `MediaNoVideoStreamError` when the file
   * has no video stream, and `MediaProcessError` when ffprobe cannot read it.
   */
  async probe(url: string): Promise<MediaMetadata> {
    const stdout = await this.mediaProcess.run(MEDIA_BINARIES.FFPROBE, [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      url,
    ]);
    const output = JSON.parse(stdout.toString()) as FfprobeOutput;
    const streams = output.streams ?? [];
    const video = streams.find((stream) => stream.codec_type === 'video');
    const audio = streams.find((stream) => stream.codec_type === 'audio');
    if (!video?.codec_name || !video.width || !video.height) {
      throw new MediaNoVideoStreamError();
    }

    return {
      durationSeconds: Number(output.format?.duration ?? 0) || 0,
      width: video.width,
      height: video.height,
      videoCodec: video.codec_name,
      audioCodec: audio?.codec_name ?? null,
      containerFormat: output.format?.format_name ?? '',
    };
  }
}
