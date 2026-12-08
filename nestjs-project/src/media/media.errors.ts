/** A media binary exited with a non-zero code (or was killed by a signal). */
export class MediaProcessError extends Error {
  constructor(
    readonly command: string,
    readonly exitCode: number | null,
    readonly stderrTail: string,
  ) {
    super(
      `${command} exited with code ${exitCode ?? 'null'}: ${stderrTail.trim()}`,
    );
    this.name = 'MediaProcessError';
  }
}

/** A media binary ran longer than the configured timeout and was killed. */
export class MediaProcessTimeoutError extends Error {
  constructor(
    readonly command: string,
    readonly timeoutSeconds: number,
  ) {
    super(`${command} timed out after ${timeoutSeconds}s`);
    this.name = 'MediaProcessTimeoutError';
  }
}

/** The file was probed but has no video stream. */
export class MediaNoVideoStreamError extends Error {
  constructor() {
    super('The file has no video stream');
    this.name = 'MediaNoVideoStreamError';
  }
}
