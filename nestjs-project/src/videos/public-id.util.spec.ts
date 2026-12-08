import { generatePublicId, PUBLIC_ID_PATTERN } from './public-id.util';

describe('generatePublicId', () => {
  it('should return 11 base64url characters', () => {
    for (let i = 0; i < 1000; i++) {
      expect(generatePublicId()).toMatch(PUBLIC_ID_PATTERN);
    }
  });

  it('should not repeat in a sample of 10,000 ids', () => {
    const ids = new Set(
      Array.from({ length: 10_000 }, () => generatePublicId()),
    );

    expect(ids.size).toBe(10_000);
  });
});
