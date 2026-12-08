import { randomUUID } from 'node:crypto';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video, VideoStatus } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const TEN_GIB = 10737418240;

const pgCode = (error: unknown): string | undefined =>
  (error as QueryFailedError & { driverError?: { code?: string } }).driverError
    ?.code;

const PG_NOT_NULL_VIOLATION = '23502';
const PG_FOREIGN_KEY_VIOLATION = '23503';
const PG_UNIQUE_VIOLATION = '23505';
const PG_CHECK_VIOLATION = '23514';
const PG_STRING_TOO_LONG = '22001';

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channel: Channel;

  const createChannel = async (): Promise<Channel> => {
    const suffix = randomUUID().slice(0, 8);
    const user = await dataSource.getRepository(User).save({
      email: `owner-${suffix}@example.com`,
      password: 'hashed',
    });
    return dataSource.getRepository(Channel).save({
      name: 'Owner Channel',
      nickname: `owner-${suffix}`,
      user_id: user.id,
    });
  };

  const videoInput = (overrides: Partial<Video> = {}): Partial<Video> => ({
    public_id: randomUUID().replace(/-/g, '').slice(0, 11),
    channel_id: channel.id,
    title: 'My first video',
    source_key: 'videos/placeholder/source',
    declared_size_bytes: 1024,
    ...overrides,
  });

  const insertError = async (input: Partial<Video>): Promise<unknown> => {
    try {
      await videoRepository.insert(input);
    } catch (error) {
      return error;
    }
    throw new Error('Expected the insert to fail');
  };

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    videoRepository = dataSource.getRepository(Video);
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    channel = await createChannel();
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await dataSource.destroy();
  });

  it('should default status to draft and thumbnail_key to null', async () => {
    const { identifiers } = await videoRepository.insert(videoInput());

    const saved = await videoRepository.findOneByOrFail({
      id: identifiers[0].id as string,
    });
    expect(saved.status).toBe(VideoStatus.DRAFT);
    expect(saved.thumbnail_key).toBeNull();
    expect(saved.upload_id).toBeNull();
    expect(saved.failure_reason).toBeNull();
  });

  it('should return bigint columns as numbers', async () => {
    const { identifiers } = await videoRepository.insert(
      videoInput({ declared_size_bytes: TEN_GIB, size_bytes: TEN_GIB }),
    );

    const saved = await videoRepository.findOneByOrFail({
      id: identifiers[0].id as string,
    });
    expect(saved.declared_size_bytes).toBe(TEN_GIB);
    expect(saved.size_bytes).toBe(TEN_GIB);
  });

  it('should reject a video without title', async () => {
    const error = await insertError(videoInput({ title: undefined }));
    expect(pgCode(error)).toBe(PG_NOT_NULL_VIOLATION);
  });

  it('should reject a video without source_key', async () => {
    const error = await insertError(videoInput({ source_key: undefined }));
    expect(pgCode(error)).toBe(PG_NOT_NULL_VIOLATION);
  });

  it('should reject a title longer than 100 characters', async () => {
    const error = await insertError(videoInput({ title: 'a'.repeat(101) }));
    expect(pgCode(error)).toBe(PG_STRING_TOO_LONG);
  });

  it('should accept a title of exactly 100 characters', async () => {
    await expect(
      videoRepository.insert(videoInput({ title: 'a'.repeat(100) })),
    ).resolves.toBeDefined();
  });

  it('should reject two videos with the same public_id', async () => {
    await videoRepository.insert(videoInput({ public_id: 'AbCdEfGhIjK' }));

    const error = await insertError(videoInput({ public_id: 'AbCdEfGhIjK' }));
    expect(pgCode(error)).toBe(PG_UNIQUE_VIOLATION);
  });

  it('should reject a non-positive declared_size_bytes', async () => {
    const error = await insertError(videoInput({ declared_size_bytes: 0 }));
    expect(pgCode(error)).toBe(PG_CHECK_VIOLATION);
  });

  it('should reject status failed without failure_reason', async () => {
    const error = await insertError(
      videoInput({ status: VideoStatus.FAILED, failure_reason: null }),
    );
    expect(pgCode(error)).toBe(PG_CHECK_VIOLATION);
  });

  it('should accept status failed with a failure_reason', async () => {
    await expect(
      videoRepository.insert(
        videoInput({
          status: VideoStatus.FAILED,
          failure_reason: 'UPLOAD_EXPIRED',
        }),
      ),
    ).resolves.toBeDefined();
  });

  it('should reject a channel_id that does not exist', async () => {
    const error = await insertError(videoInput({ channel_id: randomUUID() }));
    expect(pgCode(error)).toBe(PG_FOREIGN_KEY_VIOLATION);
  });

  it('should delete the videos of a channel when the channel is deleted', async () => {
    await videoRepository.insert(videoInput());
    await videoRepository.insert(videoInput());
    const otherChannel = await createChannel();
    await videoRepository.insert(videoInput({ channel_id: otherChannel.id }));

    await dataSource.getRepository(Channel).delete({ id: channel.id });

    expect(await videoRepository.countBy({ channel_id: channel.id })).toBe(0);
    expect(await videoRepository.countBy({ channel_id: otherChannel.id })).toBe(
      1,
    );
  });
});
