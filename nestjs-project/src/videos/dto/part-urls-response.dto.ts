import { ApiProperty } from '@nestjs/swagger';

export class PartUrlDto {
  @ApiProperty({ example: 1 })
  partNumber: number;

  @ApiProperty({
    description:
      'Presigned PUT URL for this part. Read the ETag response header of the PUT to complete the upload.',
    example:
      'http://localhost:9000/streamtube-videos/videos/3f0c…/source?partNumber=1&uploadId=…',
  })
  url: string;
}

export class PartUrlsResponseDto {
  @ApiProperty({ type: [PartUrlDto] })
  parts: PartUrlDto[];

  @ApiProperty({
    format: 'date-time',
    example: '2026-12-08T13:00:00.000Z',
    description: 'Expiry shared by every URL of the batch',
  })
  expiresAt: string;
}
