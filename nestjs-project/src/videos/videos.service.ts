import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Video, VideoStatus } from './entities/video.entity';

/** Columns a status transition may write alongside the new status. */
export type VideoTransitionPatch = Partial<
  Pick<
    Video,
    | 'upload_id'
    | 'thumbnail_key'
    | 'size_bytes'
    | 'duration_seconds'
    | 'width'
    | 'height'
    | 'video_codec'
    | 'audio_codec'
    | 'container_format'
    | 'failure_reason'
  >
>;

export interface FindByPublicIdOptions {
  withChannel?: boolean;
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
  ) {}

  async findByPublicId(
    publicId: string,
    options: FindByPublicIdOptions = {},
  ): Promise<Video | null> {
    return this.videoRepository.findOne({
      where: { public_id: publicId },
      relations: options.withChannel ? { channel: true } : undefined,
    });
  }

  async findById(id: string): Promise<Video | null> {
    return this.videoRepository.findOneBy({ id });
  }

  /**
   * Conditional status change: applies only while the row is still in `from`,
   * so concurrent or repeated callers cannot move a video twice. Returns `true`
   * when this call changed the row.
   */
  async transition(
    id: string,
    from: VideoStatus,
    to: VideoStatus,
    patch: VideoTransitionPatch = {},
  ): Promise<boolean> {
    const result = await this.videoRepository
      .createQueryBuilder()
      .update(Video)
      .set({ ...patch, status: to })
      .where('id = :id AND status = :from', { id, from })
      .execute();
    return (result.affected ?? 0) > 0;
  }
}
