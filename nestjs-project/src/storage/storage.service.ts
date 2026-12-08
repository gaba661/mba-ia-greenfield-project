import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import storageConfig from '../config/storage.config';
import {
  INTERNAL_S3_CLIENT,
  PUBLIC_S3_CLIENT,
  S3_ERROR_CODES,
  STORAGE_SIGNERS,
} from './storage.constants';
import {
  StorageInvalidPartsError,
  StorageUploadNotFoundError,
} from './storage.errors';
import type {
  CompletedPart,
  PresignGetObjectOptions,
  StoredPart,
} from './storage.types';

const INVALID_PARTS_CODES: ReadonlySet<string> = new Set([
  S3_ERROR_CODES.INVALID_PART,
  S3_ERROR_CODES.INVALID_PART_ORDER,
  S3_ERROR_CODES.ENTITY_TOO_SMALL,
]);

const isS3Error = (error: unknown, codes: ReadonlySet<string>): boolean =>
  error instanceof S3ServiceException && codes.has(error.name);

const NO_SUCH_UPLOAD: ReadonlySet<string> = new Set([
  S3_ERROR_CODES.NO_SUCH_UPLOAD,
]);

/**
 * Domain-agnostic adapter over the S3-compatible storage. Server-side I/O goes
 * through the internal client; URLs for the browser are signed with the public
 * client so their host is the one the browser reaches.
 */
@Injectable()
export class StorageService implements OnModuleDestroy {
  private readonly bucket: string;

  constructor(
    @Inject(INTERNAL_S3_CLIENT) private readonly internalClient: S3Client,
    @Inject(PUBLIC_S3_CLIENT) private readonly publicClient: S3Client,
    @Inject(storageConfig.KEY) storage: ConfigType<typeof storageConfig>,
  ) {
    this.bucket = storage.bucket;
  }

  onModuleDestroy(): void {
    this.internalClient.destroy();
    this.publicClient.destroy();
  }

  async createMultipartUpload(key: string): Promise<string> {
    const { UploadId } = await this.internalClient.send(
      new CreateMultipartUploadCommand({ Bucket: this.bucket, Key: key }),
    );
    if (!UploadId) {
      throw new Error(`Storage returned no UploadId for ${key}`);
    }
    return UploadId;
  }

  async presignUploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
    expiresIn: number,
  ): Promise<string> {
    return getSignedUrl(
      this.publicClient,
      new UploadPartCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      { expiresIn },
    );
  }

  async listParts(key: string, uploadId: string): Promise<StoredPart[]> {
    const parts: StoredPart[] = [];
    let marker: string | undefined;
    try {
      do {
        const page = await this.internalClient.send(
          new ListPartsCommand({
            Bucket: this.bucket,
            Key: key,
            UploadId: uploadId,
            PartNumberMarker: marker,
          }),
        );
        for (const part of page.Parts ?? []) {
          parts.push({
            partNumber: part.PartNumber!,
            etag: part.ETag!,
            size: part.Size ?? 0,
          });
        }
        marker = page.IsTruncated ? page.NextPartNumberMarker : undefined;
      } while (marker);
    } catch (error) {
      throw this.translateError(error, key, uploadId);
    }
    return parts;
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: CompletedPart[],
  ): Promise<void> {
    const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
    try {
      await this.internalClient.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: {
            Parts: sorted.map((part) => ({
              PartNumber: part.partNumber,
              ETag: part.etag,
            })),
          },
        }),
      );
    } catch (error) {
      throw this.translateError(error, key, uploadId);
    }
  }

  /** Idempotent: aborting an upload that no longer exists is a no-op. */
  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    try {
      await this.internalClient.send(
        new AbortMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
        }),
      );
    } catch (error) {
      if (isS3Error(error, NO_SUCH_UPLOAD)) {
        return;
      }
      throw error;
    }
  }

  async headObject(key: string): Promise<number> {
    const { ContentLength } = await this.internalClient.send(
      new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    return ContentLength ?? 0;
  }

  async deleteObject(key: string): Promise<void> {
    await this.internalClient.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
  }

  async putObject(
    key: string,
    body: Buffer | Uint8Array | string,
    contentType: string,
  ): Promise<void> {
    await this.internalClient.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  async presignGetObject(
    key: string,
    options: PresignGetObjectOptions,
  ): Promise<string> {
    const client =
      options.signer === STORAGE_SIGNERS.INTERNAL
        ? this.internalClient
        : this.publicClient;
    return getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentType: options.responseContentType,
        ResponseContentDisposition: options.responseContentDisposition,
      }),
      { expiresIn: options.expiresIn },
    );
  }

  private translateError(
    error: unknown,
    key: string,
    uploadId: string,
  ): unknown {
    if (isS3Error(error, NO_SUCH_UPLOAD)) {
      return new StorageUploadNotFoundError(key, uploadId);
    }
    if (isS3Error(error, INVALID_PARTS_CODES)) {
      return new StorageInvalidPartsError(
        key,
        uploadId,
        (error as S3ServiceException).name,
      );
    }
    return error;
  }
}
