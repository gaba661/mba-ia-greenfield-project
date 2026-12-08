import { registerAs } from '@nestjs/config';

export default registerAs('upload', () => ({
  partSizeBytes: parseInt(process.env.UPLOAD_PART_SIZE_BYTES || '67108864', 10),
  maxSizeBytes: parseInt(
    process.env.UPLOAD_MAX_SIZE_BYTES || '10737418240',
    10,
  ),
  partUrlTtlSeconds: parseInt(
    process.env.UPLOAD_PART_URL_TTL_SECONDS || '3600',
    10,
  ),
  draftTtlHours: parseInt(process.env.UPLOAD_DRAFT_TTL_HOURS || '24', 10),
}));
