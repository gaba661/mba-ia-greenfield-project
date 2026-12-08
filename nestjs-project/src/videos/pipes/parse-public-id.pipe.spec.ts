import { VideoNotFoundException } from '../video.exceptions';
import { ParsePublicIdPipe } from './parse-public-id.pipe';

describe('ParsePublicIdPipe', () => {
  const pipe = new ParsePublicIdPipe();

  it.each(['dQw4w9WgXcQ', 'AAAAAAAAAAA', 'a-b_c-d_e-f', '0123456789_'])(
    'should accept the 11-character base64url id %p',
    (value) => {
      expect(pipe.transform(value)).toBe(value);
    },
  );

  it.each([
    'abc',
    'dQw4w9WgXc',
    'dQw4w9WgXcQQ',
    'dQw4w9WgXc+',
    'dQw4w9WgXc/',
    'dQw4w9WgXc=',
    'dQw4w9 gXcQ',
    '',
  ])('should reject %p as not found', (value) => {
    expect(() => pipe.transform(value)).toThrow(VideoNotFoundException);
  });
});
