import { contentTypeFor, extensionFor } from './video-content-type';

describe('video-content-type', () => {
  describe('contentTypeFor', () => {
    it('should map the MP4/QuickTime family to video/mp4', () => {
      expect(contentTypeFor('mov,mp4,m4a,3gp,3g2,mj2')).toBe('video/mp4');
    });

    it('should map Matroska/WebM to video/webm', () => {
      expect(contentTypeFor('matroska,webm')).toBe('video/webm');
    });

    it.each(['avi', 'mov', 'webm', 'toString', ''])(
      'should throw for the unknown container format "%s"',
      (containerFormat) => {
        expect(() => contentTypeFor(containerFormat)).toThrow(
          /No playback Content-Type/,
        );
      },
    );

    it('should throw when the container format is missing', () => {
      expect(() => contentTypeFor(null)).toThrow(/No playback Content-Type/);
    });
  });

  describe('extensionFor', () => {
    it('should give mp4 for video/mp4 and webm for video/webm', () => {
      expect(extensionFor('video/mp4')).toBe('mp4');
      expect(extensionFor('video/webm')).toBe('webm');
    });
  });
});
