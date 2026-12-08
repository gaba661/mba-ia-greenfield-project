import { spawn } from 'node:child_process';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import videoConfig from '../config/video.config';
import { STDERR_TAIL_BYTES } from './media.constants';
import { MediaProcessError, MediaProcessTimeoutError } from './media.errors';

/**
 * Runs a media binary asynchronously (the event loop stays free) and returns
 * its stdout. The process is killed after `MEDIA_PROCESS_TIMEOUT_SECONDS`.
 */
@Injectable()
export class MediaProcess {
  constructor(
    @Inject(videoConfig.KEY)
    private readonly video: ConfigType<typeof videoConfig>,
  ) {}

  run(command: string, args: string[]): Promise<Buffer> {
    const timeoutSeconds = this.video.mediaProcessTimeoutSeconds;

    return new Promise<Buffer>((resolve, reject) => {
      const child = spawn(command, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const stdout: Buffer[] = [];
      let stderr = Buffer.alloc(0);
      let settled = false;

      const settle = (finish: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        finish();
      };

      const timer = setTimeout(() => {
        settle(() => {
          child.kill('SIGKILL');
          reject(new MediaProcessTimeoutError(command, timeoutSeconds));
        });
      }, timeoutSeconds * 1000);

      child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = Buffer.concat([stderr, chunk]).subarray(-STDERR_TAIL_BYTES);
      });
      child.on('error', (error) => settle(() => reject(error)));
      child.on('close', (code) =>
        settle(() => {
          if (code === 0) {
            resolve(Buffer.concat(stdout));
          } else {
            reject(new MediaProcessError(command, code, stderr.toString()));
          }
        }),
      );
    });
  }
}
