/** S3 client for server-side I/O, bound to `S3_ENDPOINT` (Compose network). */
export const INTERNAL_S3_CLIENT = 'INTERNAL_S3_CLIENT' as const;

/**
 * S3 client used only to sign URLs handed to the browser, bound to
 * `S3_PUBLIC_ENDPOINT`. It never sends requests itself.
 */
export const PUBLIC_S3_CLIENT = 'PUBLIC_S3_CLIENT' as const;

export const STORAGE_SIGNERS = {
  INTERNAL: 'internal',
  PUBLIC: 'public',
} as const;

export type StorageSigner =
  (typeof STORAGE_SIGNERS)[keyof typeof STORAGE_SIGNERS];

/** S3 error codes translated into typed storage errors. */
export const S3_ERROR_CODES = {
  NO_SUCH_UPLOAD: 'NoSuchUpload',
  INVALID_PART: 'InvalidPart',
  INVALID_PART_ORDER: 'InvalidPartOrder',
  ENTITY_TOO_SMALL: 'EntityTooSmall',
} as const;
