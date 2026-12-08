import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../entities/video.entity';

export class VideoPlaybackResponseDto {
  @ApiProperty({
    example: 'dQw4w9WgXcQ',
    description: '11-character base64url public id of the video',
  })
  publicId: string;

  @ApiProperty({ example: 'Meu vídeo' })
  title: string;

  @ApiProperty({ enum: [VideoStatus.READY], example: VideoStatus.READY })
  status: VideoStatus;

  @ApiProperty({ example: 212.48, description: 'Duration in seconds' })
  durationSeconds: number;

  @ApiProperty({ example: 1920 })
  width: number;

  @ApiProperty({ example: 1080 })
  height: number;

  @ApiProperty({ example: 'h264', description: 'ffprobe video codec name' })
  videoCodec: string;

  @ApiProperty({
    example: 'aac',
    nullable: true,
    type: String,
    description: 'ffprobe audio codec name; null when there is no audio',
  })
  audioCodec: string | null;

  @ApiProperty({
    example: 'mov,mp4,m4a,3gp,3g2,mj2',
    description: 'Raw ffprobe format_name',
  })
  containerFormat: string;

  @ApiProperty({ example: 200000000, description: 'Stored size in bytes' })
  sizeBytes: number;

  @ApiProperty({
    description:
      'Presigned GET of the video with its playback Content-Type; storage serves Range requests (206), so playback starts without a full download',
  })
  streamUrl: string;

  @ApiProperty({
    description:
      'Presigned GET of the same file, served as an attachment named {publicId}.{mp4|webm}',
  })
  downloadUrl: string;

  @ApiProperty({ description: 'Presigned GET of the JPEG thumbnail' })
  thumbnailUrl: string;

  @ApiProperty({
    example: '2026-12-08T18:00:00.000Z',
    description:
      'When the three URLs expire (ISO-8601). After that, call this endpoint again',
  })
  urlsExpireAt: string;
}
