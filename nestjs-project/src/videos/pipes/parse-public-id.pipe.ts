import { Injectable, PipeTransform } from '@nestjs/common';
import { PUBLIC_ID_PATTERN } from '../public-id.util';
import { VideoNotFoundException } from '../video.exceptions';

/**
 * A malformed public id cannot exist, so it is answered as not found without
 * a database lookup.
 */
@Injectable()
export class ParsePublicIdPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (typeof value !== 'string' || !PUBLIC_ID_PATTERN.test(value)) {
      throw new VideoNotFoundException();
    }
    return value;
  }
}
