import type { StorageSigner } from './storage.constants';

export interface CompletedPart {
  partNumber: number;
  etag: string;
}

export interface StoredPart extends CompletedPart {
  size: number;
}

export interface PresignGetObjectOptions {
  /** Which client signs the URL; the URL host is always that client's endpoint. */
  signer: StorageSigner;
  expiresIn: number;
  responseContentType?: string;
  responseContentDisposition?: string;
}
