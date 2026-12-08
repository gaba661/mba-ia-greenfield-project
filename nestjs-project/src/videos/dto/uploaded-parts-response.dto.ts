import { ApiProperty } from '@nestjs/swagger';

export class UploadedPartDto {
  @ApiProperty({ example: 1 })
  partNumber: number;

  @ApiProperty({ example: '"5d41402abc4b2a76b9719d911017c592"' })
  etag: string;

  @ApiProperty({ example: 67108864 })
  sizeBytes: number;
}

export class UploadedPartsResponseDto {
  @ApiProperty({ example: 'dQw4w9WgXcQ' })
  publicId: string;

  @ApiProperty({ example: 67108864 })
  partSizeBytes: number;

  @ApiProperty({ example: 3 })
  partCount: number;

  @ApiProperty({
    type: [UploadedPartDto],
    description: 'Parts the storage already holds, ascending by partNumber',
  })
  uploadedParts: UploadedPartDto[];
}
