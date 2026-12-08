import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class CompletedPartDto {
  /** Part number, in `1..partCount`. */
  @IsInt()
  @Min(1)
  partNumber: number;

  /** ETag the storage returned for the part's PUT. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  etag: string;
}

export class CompleteUploadDto {
  /** Every uploaded part with its ETag: each of `1..partCount` exactly once. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10000)
  @ValidateNested({ each: true })
  @Type(() => CompletedPartDto)
  parts: CompletedPartDto[];
}
