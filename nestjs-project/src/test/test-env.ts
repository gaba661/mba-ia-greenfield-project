// Loaded by Jest right after `dotenv/config`: isolates the test process from
// the dev stack (own bucket, own BullMQ key prefix) and keeps presigned URLs
// reachable from inside the container.
process.env.S3_BUCKET = process.env.S3_TEST_BUCKET;
process.env.BULLMQ_PREFIX = 'test';
process.env.S3_PUBLIC_ENDPOINT = process.env.S3_ENDPOINT;
process.env.UPLOAD_PART_SIZE_BYTES = '5242880';
