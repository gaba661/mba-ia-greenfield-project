#!/bin/sh
# One-shot provisioning for the `storage` service (SILO, S3-compatible).
# Idempotent: runs on every `docker compose up` and leaves existing buckets and
# objects untouched. Buckets stay private; access goes through presigned URLs.
set -eu

: "${S3_ACCESS_KEY_ID:?S3_ACCESS_KEY_ID is required}"
: "${S3_SECRET_ACCESS_KEY:?S3_SECRET_ACCESS_KEY is required}"
: "${S3_BUCKET:?S3_BUCKET is required}"
: "${S3_TEST_BUCKET:?S3_TEST_BUCKET is required}"
STORAGE_URL="${STORAGE_URL:-http://storage:9000}"
CORS_ORIGINS="${STORAGE_CORS_ALLOWED_ORIGINS:-http://localhost:3001}"

CORS_FILE="$(mktemp)"
trap 'rm -f "$CORS_FILE"' EXIT

# Browser uploads parts with PUT and must read each part's ETag to complete the
# multipart upload; playback and thumbnails use GET/HEAD.
{
  printf '<CORSConfiguration>\n  <CORSRule>\n'
  OLD_IFS="$IFS"
  IFS=','
  for origin in $CORS_ORIGINS; do
    printf '    <AllowedOrigin>%s</AllowedOrigin>\n' "$origin"
  done
  IFS="$OLD_IFS"
  printf '    <AllowedMethod>GET</AllowedMethod>\n'
  printf '    <AllowedMethod>PUT</AllowedMethod>\n'
  printf '    <AllowedMethod>HEAD</AllowedMethod>\n'
  printf '    <AllowedHeader>*</AllowedHeader>\n'
  printf '    <ExposeHeader>ETag</ExposeHeader>\n'
  printf '  </CORSRule>\n</CORSConfiguration>\n'
} > "$CORS_FILE"

mcli alias set local "$STORAGE_URL" "$S3_ACCESS_KEY_ID" "$S3_SECRET_ACCESS_KEY"

for bucket in "$S3_BUCKET" "$S3_TEST_BUCKET"; do
  mcli mb --ignore-existing "local/$bucket"
  mcli cors set "local/$bucket" "$CORS_FILE"
done

echo "storage-init: buckets $S3_BUCKET and $S3_TEST_BUCKET ready (CORS: $CORS_ORIGINS)"
