import { S3Client } from '@aws-sdk/client-s3';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { INTERNAL_S3_CLIENT, PUBLIC_S3_CLIENT } from './storage.constants';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

describe('StorageModule', () => {
  it('should compile and resolve both S3 clients and the StorageService', async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();

    const internal = module.get<S3Client>(INTERNAL_S3_CLIENT);
    const external = module.get<S3Client>(PUBLIC_S3_CLIENT);

    expect(internal).toBeInstanceOf(S3Client);
    expect(external).toBeInstanceOf(S3Client);
    expect(internal).not.toBe(external);
    expect(module.get(StorageService)).toBeInstanceOf(StorageService);
    await module.close();
  });
});
