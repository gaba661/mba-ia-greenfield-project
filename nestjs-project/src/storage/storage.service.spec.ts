import { ConfigModule, type ConfigType } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { STORAGE_SIGNERS } from './storage.constants';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

// Distinct hosts so the test can tell which client signed each URL. Presigning
// is local (no request is sent), so these hosts never need to resolve.
const testStorageConfig: ConfigType<typeof storageConfig> = {
  endpoint: 'http://storage-internal.test:9000',
  publicEndpoint: 'http://storage-public.test:19000',
  region: 'us-east-1',
  accessKeyId: 'test-access-key',
  secretAccessKey: 'test-secret-key',
  bucket: 'test-bucket',
};

describe('StorageService (presign)', () => {
  let module: TestingModule;
  let service: StorageService;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    })
      .overrideProvider(storageConfig.KEY)
      .useValue(testStorageConfig)
      .compile();
    service = module.get(StorageService);
  });

  afterAll(async () => {
    await module.close();
  });

  describe('presignUploadPart', () => {
    it('should sign the part URL with the public endpoint host, path-style', async () => {
      const url = await service.presignUploadPart(
        'videos/a/source',
        'up-1',
        3,
        600,
      );

      expect(
        url.startsWith(
          `${testStorageConfig.publicEndpoint}/test-bucket/videos/a/source?`,
        ),
      ).toBe(true);
      const params = new URL(url).searchParams;
      expect(params.get('partNumber')).toBe('3');
      expect(params.get('uploadId')).toBe('up-1');
    });

    it('should set X-Amz-Expires to the requested expiresIn', async () => {
      const url = await service.presignUploadPart('k', 'up-1', 1, 1234);

      expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('1234');
    });

    it('should not sign any checksum parameter into the part URL', async () => {
      const url = await service.presignUploadPart('k', 'up-1', 1, 600);

      const names = [...new URL(url).searchParams.keys()].map((name) =>
        name.toLowerCase(),
      );
      expect(names.filter((name) => name.includes('checksum'))).toEqual([]);
      const signedHeaders =
        new URL(url).searchParams.get('X-Amz-SignedHeaders') ?? '';
      expect(signedHeaders).not.toContain('checksum');
    });
  });

  describe('presignGetObject', () => {
    it('should sign with the public endpoint host when signer is public', async () => {
      const url = await service.presignGetObject('videos/a/source', {
        signer: STORAGE_SIGNERS.PUBLIC,
        expiresIn: 21600,
      });

      expect(url.startsWith(`${testStorageConfig.publicEndpoint}/`)).toBe(true);
      expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('21600');
    });

    it('should sign with the internal endpoint host when signer is internal', async () => {
      const url = await service.presignGetObject('videos/a/source', {
        signer: STORAGE_SIGNERS.INTERNAL,
        expiresIn: 900,
      });

      expect(url.startsWith(`${testStorageConfig.endpoint}/`)).toBe(true);
      expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('900');
    });

    it('should sign response-content-type and response-content-disposition when given', async () => {
      const url = await service.presignGetObject('k', {
        signer: STORAGE_SIGNERS.PUBLIC,
        expiresIn: 60,
        responseContentType: 'video/webm',
        responseContentDisposition: 'attachment; filename="x.webm"',
      });

      const params = new URL(url).searchParams;
      expect(params.get('response-content-type')).toBe('video/webm');
      expect(params.get('response-content-disposition')).toBe(
        'attachment; filename="x.webm"',
      );
    });

    it('should not add response overrides when they are not given', async () => {
      const url = await service.presignGetObject('k', {
        signer: STORAGE_SIGNERS.PUBLIC,
        expiresIn: 60,
      });

      const params = new URL(url).searchParams;
      expect(params.has('response-content-type')).toBe(false);
      expect(params.has('response-content-disposition')).toBe(false);
    });
  });
});
