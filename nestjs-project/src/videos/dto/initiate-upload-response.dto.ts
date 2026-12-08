import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../entities/video.entity';

export class InitiateUploadResponseDto {
  @ApiProperty({
    example: 'dQw4w9WgXcQ',
    description: '11-character base64url public id of the video',
  })
  publicId: string;

  @ApiProperty({ example: 'Meu vídeo', description: 'Trimmed, stored title' })
  title: string;

  @ApiProperty({ enum: [VideoStatus.DRAFT], example: VideoStatus.DRAFT })
  status: VideoStatus;

  @ApiProperty({ example: 200000000, description: 'Declared size in bytes' })
  sizeBytes: number;

  @ApiProperty({
    example: 67108864,
    description: 'Size of every part except the last, in bytes',
  })
  partSizeBytes: number;

  @ApiProperty({
    example: 3,
    description: 'Number of parts: ceil(sizeBytes / partSizeBytes)',
  })
  partCount: number;
}
