import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { Test } from '@nestjs/testing';
import videoConfig from '../config/video.config';
import { STDERR_TAIL_BYTES } from './media.constants';
import { MediaProcessError, MediaProcessTimeoutError } from './media.errors';
import { MediaProcess } from './media-process';

jest.mock('node:child_process', () => ({ spawn: jest.fn() }));

class FakeChild extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly kill = jest.fn<boolean, [NodeJS.Signals?]>(() => true);
}

const TIMEOUT_SECONDS = 5;

describe('MediaProcess', () => {
  const spawnMock = spawn as unknown as jest.Mock<FakeChild, unknown[]>;
  let mediaProcess: MediaProcess;
  let child: FakeChild;

  beforeEach(async () => {
    jest.useFakeTimers();
    child = new FakeChild();
    spawnMock.mockReset().mockReturnValue(child);
    const module = await Test.createTestingModule({
      providers: [
        MediaProcess,
        {
          provide: videoConfig.KEY,
          useValue: { mediaProcessTimeoutSeconds: TIMEOUT_SECONDS },
        },
      ],
    }).compile();
    mediaProcess = module.get(MediaProcess);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('should spawn the command with its arguments and resolve with the whole stdout', async () => {
    const result = mediaProcess.run('ffprobe', ['-v', 'error', 'file.mp4']);
    child.stdout.emit('data', Buffer.from('{"a":'));
    child.stdout.emit('data', Buffer.from('1}'));
    child.emit('close', 0);

    await expect(result).resolves.toEqual(Buffer.from('{"a":1}'));
    expect(spawnMock).toHaveBeenCalledWith(
      'ffprobe',
      ['-v', 'error', 'file.mp4'],
      expect.objectContaining({ stdio: ['ignore', 'pipe', 'pipe'] }),
    );
  });

  it('should reject with the exit code and the stderr when the process fails', async () => {
    const result = mediaProcess.run('ffprobe', ['bad.mp4']);
    child.stderr.emit('data', Buffer.from('bad.mp4: Invalid data found'));
    child.emit('close', 1);

    const error = await result.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MediaProcessError);
    expect(error).toMatchObject({
      command: 'ffprobe',
      exitCode: 1,
      stderrTail: 'bad.mp4: Invalid data found',
    });
    expect((error as Error).message).toContain('Invalid data found');
  });

  it('should keep only the end of a long stderr', async () => {
    const result = mediaProcess.run('ffmpeg', []);
    child.stderr.emit('data', Buffer.from('x'.repeat(STDERR_TAIL_BYTES)));
    child.stderr.emit('data', Buffer.from('the real cause'));
    child.emit('close', 1);

    const error = (await result.catch((e: unknown) => e)) as MediaProcessError;
    expect(error.stderrTail).toHaveLength(STDERR_TAIL_BYTES);
    expect(error.stderrTail.endsWith('the real cause')).toBe(true);
  });

  it('should kill the process and reject with a timeout once the limit passes', async () => {
    const result = mediaProcess.run('ffmpeg', ['-i', 'slow.mp4']);
    const outcome = result.catch((e: unknown) => e);

    jest.advanceTimersByTime(TIMEOUT_SECONDS * 1000 - 1);
    expect(child.kill).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    const error = await outcome;
    expect(error).toBeInstanceOf(MediaProcessTimeoutError);
    expect(error).toMatchObject({
      command: 'ffmpeg',
      timeoutSeconds: TIMEOUT_SECONDS,
    });

    // The close that follows the kill does not change the outcome.
    child.emit('close', null);
    await expect(result).rejects.toBeInstanceOf(MediaProcessTimeoutError);
  });

  it('should not kill a process that finished in time', async () => {
    const result = mediaProcess.run('ffprobe', []);
    child.emit('close', 0);
    await result;

    jest.advanceTimersByTime(TIMEOUT_SECONDS * 1000);

    expect(child.kill).not.toHaveBeenCalled();
  });

  it('should reject when the binary cannot be started', async () => {
    const result = mediaProcess.run('missing-binary', []);
    const failure = Object.assign(new Error('spawn missing-binary ENOENT'), {
      code: 'ENOENT',
    });
    child.emit('error', failure);

    await expect(result).rejects.toBe(failure);
  });
});
