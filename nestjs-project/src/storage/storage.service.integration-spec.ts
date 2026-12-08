import { randomBytes, randomUUID } from 'node:crypto';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { STORAGE_SIGNERS } from './storage.constants';
import {
  StorageInvalidPartsError,
  StorageUploadNotFoundError,
} from './storage.errors';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';
import type { CompletedPart } from './storage.types';

// S3 requires every part except the last to be at least 5 MiB.
const MIN_PART_SIZE = 5 * 1024 * 1024;
const URL_TTL_SECONDS = 300;

const putPart = async (url: string, body: Buffer): Promise<string> => {
  const response = await fetch(url, {
    method: 'PUT',
    body: new Uint8Array(body),
  });
  expect(response.status).toBe(200);
  const etag = response.headers.get('etag');
  expect(etag).toBeTruthy();
  return etag!;
};

describe('StorageService (storage I/O)', () => {
  let module: TestingModule;
  let service: StorageService;
  const prefix = `storage-it/${randomUUID()}`;
  const createdKeys: string[] = [];
  const openUploads: { key: string; uploadId: string }[] = [];

  const newKey = (name: string): string => {
    const key = `${prefix}/${name}`;
    createdKeys.push(key);
    return key;
  };

  const startUpload = async (key: string): Promise<string> => {
    const uploadId = await service.createMultipartUpload(key);
    openUploads.push({ key, uploadId });
    return uploadId;
  };

  const uploadParts = async (
    key: string,
    uploadId: string,
    bodies: Buffer[],
  ): Promise<CompletedPart[]> => {
    const parts: CompletedPart[] = [];
    for (const [index, body] of bodies.entries()) {
      const partNumber = index + 1;
      const url = await service.presignUploadPart(
        key,
        uploadId,
        partNumber,
        URL_TTL_SECONDS,
      );
      parts.push({ partNumber, etag: await putPart(url, body) });
    }
    return parts;
  };

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    service = module.get(StorageService);
  });

  afterAll(async () => {
    for (const { key, uploadId } of openUploads) {
      await service.abortMultipartUpload(key, uploadId);
    }
    for (const key of createdKeys) {
      await service.deleteObject(key);
    }
    await module.close();
  });

  it('should use the test bucket', () => {
    expect(process.env.S3_BUCKET).toBe(process.env.S3_TEST_BUCKET);
  });

  describe('multipart roundtrip', () => {
    it('should assemble two presigned-PUT parts into one object of the summed size', async () => {
      const key = newKey('roundtrip.bin');
      const bodies = [randomBytes(MIN_PART_SIZE), randomBytes(1234)];
      const uploadId = await startUpload(key);

      const parts = await uploadParts(key, uploadId, bodies);
      const listed = await service.listParts(key, uploadId);
      // Sent out of order: the service sorts by part number before completing.
      await service.completeMultipartUpload(
        key,
        uploadId,
        [...parts].reverse(),
      );

      expect(listed.map((part) => part.partNumber)).toEqual([1, 2]);
      expect(listed.map((part) => part.etag)).toEqual(
        parts.map((part) => part.etag),
      );
      expect(listed.map((part) => part.size)).toEqual([MIN_PART_SIZE, 1234]);
      expect(await service.headObject(key)).toBe(MIN_PART_SIZE + 1234);
    });

    it('should raise StorageInvalidPartsError for a wrong ETag and keep the upload listable', async () => {
      const key = newKey('wrong-etag.bin');
      const uploadId = await startUpload(key);
      await uploadParts(key, uploadId, [randomBytes(1024)]);

      const completing = service.completeMultipartUpload(key, uploadId, [
        { partNumber: 1, etag: '"00000000000000000000000000000000"' },
      ]);

      await expect(completing).rejects.toBeInstanceOf(StorageInvalidPartsError);
      const listed = await service.listParts(key, uploadId);
      expect(listed).toHaveLength(1);
    });

    it('should not throw when the same upload is aborted twice', async () => {
      const key = newKey('abort-twice.bin');
      const uploadId = await service.createMultipartUpload(key);

      await service.abortMultipartUpload(key, uploadId);

      await expect(
        service.abortMultipartUpload(key, uploadId),
      ).resolves.toBeUndefined();
    });

    it('should raise StorageUploadNotFoundError when listing an aborted upload', async () => {
      const key = newKey('aborted-list.bin');
      const uploadId = await service.createMultipartUpload(key);
      await service.abortMultipartUpload(key, uploadId);

      await expect(service.listParts(key, uploadId)).rejects.toBeInstanceOf(
        StorageUploadNotFoundError,
      );
    });
  });

  describe('objects and presigned GET', () => {
    const content = randomBytes(4096);
    let key: string;

    beforeAll(async () => {
      key = newKey('object.bin');
      await service.putObject(key, content, 'application/octet-stream');
    });

    it('should answer a Range request on a presigned GET with 206 and the requested bytes', async () => {
      const url = await service.presignGetObject(key, {
        signer: STORAGE_SIGNERS.PUBLIC,
        expiresIn: URL_TTL_SECONDS,
      });

      const response = await fetch(url, { headers: { Range: 'bytes=0-99' } });
      const body = Buffer.from(await response.arrayBuffer());

      expect(response.status).toBe(206);
      expect(body).toHaveLength(100);
      expect(body.equals(content.subarray(0, 100))).toBe(true);
    });

    it('should serve the signed Content-Type and Content-Disposition overrides', async () => {
      const url = await service.presignGetObject(key, {
        signer: STORAGE_SIGNERS.INTERNAL,
        expiresIn: URL_TTL_SECONDS,
        responseContentType: 'video/webm',
        responseContentDisposition: 'attachment; filename="x.webm"',
      });

      const response = await fetch(url);
      await response.arrayBuffer();

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('video/webm');
      expect(response.headers.get('content-disposition')).toBe(
        'attachment; filename="x.webm"',
      );
    });

    it('should report the stored size and stop serving the object after delete', async () => {
      const tempKey = newKey('to-delete.bin');
      await service.putObject(tempKey, content, 'image/jpeg');
      expect(await service.headObject(tempKey)).toBe(content.length);

      await service.deleteObject(tempKey);

      await expect(service.headObject(tempKey)).rejects.toThrow();
    });
  });
});
