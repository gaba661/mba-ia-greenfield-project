/** The multipart upload no longer exists in the storage (aborted or expired). */
export class StorageUploadNotFoundError extends Error {
  constructor(
    readonly key: string,
    readonly uploadId: string,
  ) {
    super(`Multipart upload ${uploadId} for ${key} not found`);
    this.name = 'StorageUploadNotFoundError';
  }
}

/** The storage rejected the part list sent to complete a multipart upload. */
export class StorageInvalidPartsError extends Error {
  constructor(
    readonly key: string,
    readonly uploadId: string,
    readonly code: string,
  ) {
    super(`Invalid parts for multipart upload ${uploadId} of ${key}: ${code}`);
    this.name = 'StorageInvalidPartsError';
  }
}
