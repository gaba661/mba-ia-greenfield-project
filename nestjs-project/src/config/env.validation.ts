import * as Joi from 'joi';

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().port().default(3000),
  DB_HOST: Joi.string().default('localhost'),
  DB_PORT: Joi.number().default(5432),
  DB_USERNAME: Joi.string().required(),
  DB_PASSWORD: Joi.string().required(),
  DB_NAME: Joi.string().required(),
  JWT_SECRET: Joi.string().required(),
  JWT_REFRESH_SECRET: Joi.string().required(),
  JWT_ACCESS_EXPIRATION: Joi.string().default('15m'),
  JWT_REFRESH_EXPIRATION: Joi.string().default('7d'),
  CONFIRMATION_TOKEN_EXPIRATION_HOURS: Joi.number().default(1),
  PASSWORD_RESET_TOKEN_EXPIRATION_HOURS: Joi.number().default(1),
  APP_URL: Joi.string().uri().default('http://localhost:3000'),
  MAIL_HOST: Joi.string().default('mailpit'),
  MAIL_PORT: Joi.number().default(1025),
  MAIL_FROM: Joi.string().default('"StreamTube" <noreply@streamtube.com>'),
  SWAGGER_ENABLED: Joi.string().valid('true', 'false').default('false'),
  S3_ENDPOINT: Joi.string().uri().required(),
  S3_PUBLIC_ENDPOINT: Joi.string().uri().required(),
  S3_REGION: Joi.string().required(),
  S3_ACCESS_KEY_ID: Joi.string().required(),
  S3_SECRET_ACCESS_KEY: Joi.string().required(),
  S3_BUCKET: Joi.string().required(),
  REDIS_HOST: Joi.string().default('redis'),
  REDIS_PORT: Joi.number().port().default(6379),
  BULLMQ_PREFIX: Joi.string().default('bull'),
  // S3 multipart parts (except the last) must be at least 5 MiB.
  UPLOAD_PART_SIZE_BYTES: Joi.number().integer().min(5242880).default(67108864),
  UPLOAD_MAX_SIZE_BYTES: Joi.number().integer().positive().default(10737418240),
  UPLOAD_PART_URL_TTL_SECONDS: Joi.number().integer().positive().default(3600),
  UPLOAD_DRAFT_TTL_HOURS: Joi.number().integer().positive().default(24),
  // SigV4 presigned URLs cannot outlive 7 days.
  STREAM_URL_TTL_SECONDS: Joi.number()
    .integer()
    .positive()
    .max(604800)
    .default(21600),
  WORKER_SOURCE_URL_TTL_SECONDS: Joi.number().integer().positive().default(900),
  // ffmpeg issues several Range requests; each must start before the URL expires.
  MEDIA_PROCESS_TIMEOUT_SECONDS: Joi.number()
    .integer()
    .positive()
    .less(Joi.ref('WORKER_SOURCE_URL_TTL_SECONDS'))
    .default(600),
  VIDEO_WORKER_CONCURRENCY: Joi.number().integer().min(1).default(1),
  VIDEO_RECONCILE_AFTER_MINUTES: Joi.number().integer().positive().default(15),
});
