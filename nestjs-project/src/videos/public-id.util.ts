import { randomBytes } from 'node:crypto';

/** Public video ids are 11 base64url characters (8 random bytes, 64 bits). */
export const PUBLIC_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

const PUBLIC_ID_BYTES = 8;

export function generatePublicId(): string {
  return randomBytes(PUBLIC_ID_BYTES).toString('base64url');
}
