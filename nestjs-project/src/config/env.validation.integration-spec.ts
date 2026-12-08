import { envValidationSchema } from './env.validation';

const requiredEnv = {
  DB_USERNAME: 'user',
  DB_PASSWORD: 'pass',
  DB_NAME: 'db',
  JWT_SECRET: 'secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  S3_ENDPOINT: 'http://storage:9000',
  S3_PUBLIC_ENDPOINT: 'http://localhost:9000',
  S3_REGION: 'us-east-1',
  S3_ACCESS_KEY_ID: 'access-key',
  S3_SECRET_ACCESS_KEY: 'secret-key',
  S3_BUCKET: 'bucket',
};

const validate = (
  env: Record<string, string | undefined>,
): { value: Record<string, unknown>; error?: Error } =>
  envValidationSchema.validate(
    { ...requiredEnv, ...env },
    { allowUnknown: true, abortEarly: false },
  );

describe('envValidationSchema — SWAGGER_ENABLED', () => {
  it('should reject SWAGGER_ENABLED with an invalid value', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'invalid' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('SWAGGER_ENABLED');
  });

  it('should accept SWAGGER_ENABLED=true', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'true' });
    expect(error).toBeUndefined();
  });

  it('should accept SWAGGER_ENABLED=false', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'false' });
    expect(error).toBeUndefined();
  });

  it('should apply default false when SWAGGER_ENABLED is not set', () => {
    const { value, error } = validate({});
    expect(error).toBeUndefined();
    expect(value.SWAGGER_ENABLED).toBe('false');
  });
});

describe('envValidationSchema — storage, queue, upload and video keys', () => {
  it('should apply the phase 03 defaults when only the required keys are set', () => {
    const { value, error } = validate({});
    expect(error).toBeUndefined();
    expect(value).toMatchObject({
      REDIS_HOST: 'redis',
      REDIS_PORT: 6379,
      BULLMQ_PREFIX: 'bull',
      UPLOAD_MAX_SIZE_BYTES: 10737418240,
      UPLOAD_PART_SIZE_BYTES: 67108864,
      UPLOAD_PART_URL_TTL_SECONDS: 3600,
      UPLOAD_DRAFT_TTL_HOURS: 24,
      STREAM_URL_TTL_SECONDS: 21600,
      WORKER_SOURCE_URL_TTL_SECONDS: 900,
      MEDIA_PROCESS_TIMEOUT_SECONDS: 600,
      VIDEO_WORKER_CONCURRENCY: 1,
      VIDEO_RECONCILE_AFTER_MINUTES: 15,
    });
  });

  it.each([
    'S3_ENDPOINT',
    'S3_PUBLIC_ENDPOINT',
    'S3_REGION',
    'S3_ACCESS_KEY_ID',
    'S3_SECRET_ACCESS_KEY',
    'S3_BUCKET',
  ])('should reject the env when %s is missing', (key) => {
    const { error } = validate({ [key]: undefined });
    expect(error).toBeDefined();
    expect(error!.message).toContain(key);
  });

  it('should reject an S3_ENDPOINT that is not a URI', () => {
    const { error } = validate({ S3_ENDPOINT: 'storage' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('S3_ENDPOINT');
  });

  it('should reject UPLOAD_PART_SIZE_BYTES below the 5 MiB S3 minimum', () => {
    const { error } = validate({ UPLOAD_PART_SIZE_BYTES: '5242879' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('UPLOAD_PART_SIZE_BYTES');
  });

  it('should accept UPLOAD_PART_SIZE_BYTES equal to 5 MiB', () => {
    const { error } = validate({ UPLOAD_PART_SIZE_BYTES: '5242880' });
    expect(error).toBeUndefined();
  });

  it('should reject STREAM_URL_TTL_SECONDS above the 7-day SigV4 limit', () => {
    const { error } = validate({ STREAM_URL_TTL_SECONDS: '604801' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('STREAM_URL_TTL_SECONDS');
  });

  it('should reject MEDIA_PROCESS_TIMEOUT_SECONDS equal to WORKER_SOURCE_URL_TTL_SECONDS', () => {
    const { error } = validate({
      MEDIA_PROCESS_TIMEOUT_SECONDS: '900',
      WORKER_SOURCE_URL_TTL_SECONDS: '900',
    });
    expect(error).toBeDefined();
    expect(error!.message).toContain('MEDIA_PROCESS_TIMEOUT_SECONDS');
  });

  it('should accept MEDIA_PROCESS_TIMEOUT_SECONDS below WORKER_SOURCE_URL_TTL_SECONDS', () => {
    const { error } = validate({
      MEDIA_PROCESS_TIMEOUT_SECONDS: '899',
      WORKER_SOURCE_URL_TTL_SECONDS: '900',
    });
    expect(error).toBeUndefined();
  });
});

describe('test process env (src/test/test-env.ts)', () => {
  it('should point S3_BUCKET at S3_TEST_BUCKET', () => {
    expect(process.env.S3_TEST_BUCKET).toBeTruthy();
    expect(process.env.S3_BUCKET).toBe(process.env.S3_TEST_BUCKET);
  });

  it('should isolate BullMQ keys under the test prefix', () => {
    expect(process.env.BULLMQ_PREFIX).toBe('test');
  });

  it('should sign public URLs with the internal storage host and use 5 MiB parts', () => {
    expect(process.env.S3_PUBLIC_ENDPOINT).toBe(process.env.S3_ENDPOINT);
    expect(process.env.UPLOAD_PART_SIZE_BYTES).toBe('5242880');
  });
});
