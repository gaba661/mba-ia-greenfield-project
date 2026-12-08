import { Transform } from 'class-transformer';
import { IsInt, IsNotEmpty, IsString, MaxLength, Min } from 'class-validator';

export class InitiateUploadDto {
  /** Video title; surrounding whitespace is trimmed before validation. */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  title: string;

  /** Size of the file to upload, in bytes. */
  @IsInt()
  @Min(1)
  sizeBytes: number;

  /** MIME type of the file: `video/mp4`, `video/quicktime` or `video/webm`. */
  @IsString()
  contentType: string;
}
