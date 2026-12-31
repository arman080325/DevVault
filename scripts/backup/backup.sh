#!/usr/bin/env bash
# Makes one encrypted production backup and stores it in Cloudflare R2.
#
#   1. Dump the database (read only) and count every row in the same snapshot
#   2. Restore the dump into a throwaway database and compare the counts
#   3. Copy the uploaded files and check each one against the database
#   4. Encrypt everything with the public key in recipient.txt
#   5. Upload, download again, and compare checksums
#
# The repository is public, and so are its workflow logs. Never print row counts,
# file names or raw tool output here. This script never deletes anything in R2.
set -Eeuo pipefail
umask 077

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PG_BIN="${PG_BIN:-/usr/lib/postgresql/17/bin}"
export PATH="$PG_BIN:$PATH"
export AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
export AWS_EC2_METADATA_DISABLED=true AWS_PAGER=""

say() { echo "$*"; }
fail() { echo "::error title=Backup failed::$*"; exit 1; }

for name in BACKUP_DB_URL STORAGE_S3_ENDPOINT STORAGE_S3_REGION STORAGE_S3_ACCESS_KEY_ID \
  STORAGE_S3_SECRET_ACCESS_KEY R2_ENDPOINT R2_BUCKET R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY; do
  [ -n "${!name:-}" ] || fail "$name is not set."
done
export BACKUP_DB_URL
RECIPIENT_FILE="${RECIPIENT_FILE:-$here/recipient.txt}"

WORK="$(mktemp -d)"
export WORK
cleanup() {
  [ -f "$WORK/check/postmaster.pid" ] && pg_ctl -D "$WORK/check" -m immediate stop >/dev/null 2>&1
  rm -rf "$WORK"
}
trap cleanup EXIT
trap 'fail "Stopped unexpectedly at line $LINENO."' ERR
mkdir -p "$WORK/pack/files" "$WORK/socket"

storage() {
  AWS_ACCESS_KEY_ID="$STORAGE_S3_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$STORAGE_S3_SECRET_ACCESS_KEY" \
    AWS_DEFAULT_REGION="$STORAGE_S3_REGION" aws --endpoint-url "$STORAGE_S3_ENDPOINT" "$@"
}
r2() {
  AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" \
    AWS_DEFAULT_REGION=auto aws --endpoint-url "$R2_ENDPOINT" "$@"
}

# 1. Database
if ! psql "$BACKUP_DB_URL" -X -q -v counts_file="$WORK/pack/row-counts.tsv" -v roles_file="$WORK/roles.txt" \
  -v counts_sql="$here/table-counts.sql" -f "$here/snapshot.sql" >/dev/null 2>"$WORK/psql.log"; then
  # Only connection and permission messages: they never hold rows.
  grep -hoiE 'password authentication failed|could not translate host name|connection refused|timeout expired|tenant or user not found|permission denied for (table|schema|sequence) [a-z_]+|server version mismatch' \
    "$WORK/psql.log" "$WORK/dump.log" 2>/dev/null | sort -u | head -5 || true
  fail "The database could not be dumped."
fi
[ -s "$WORK/pack/database.dump" ] || fail "The database dump is empty."
say "Database dumped."

# 2. Restore check
initdb -D "$WORK/check" -U postgres -A trust -E UTF8 --locale=C.UTF-8 >/dev/null
pg_ctl -D "$WORK/check" -w -o "-c listen_addresses='' -c unix_socket_directories='$WORK/socket' -c fsync=off" \
  -l "$WORK/check.log" start >/dev/null
check() { psql -h "$WORK/socket" -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 "$@"; }
{
  sed 's/^/CREATE ROLE /; s/$/ NOLOGIN;/' "$WORK/roles.txt"
  echo 'DROP SCHEMA public; CREATE SCHEMA extensions;'
  echo 'CREATE EXTENSION pgcrypto SCHEMA extensions; CREATE EXTENSION "uuid-ossp" SCHEMA extensions;'
} | check >/dev/null 2>"$WORK/setup.log" || fail "The throwaway database could not be prepared."
pg_restore -h "$WORK/socket" -U postgres -d postgres --exit-on-error --no-owner --no-privileges \
  "$WORK/pack/database.dump" >/dev/null 2>"$WORK/restore.log" || fail "The dump could not be restored."
check -A -t -F $'\t' -f "$here/table-counts.sql" >"$WORK/restored-counts.tsv"
cmp -s "$WORK/pack/row-counts.tsv" "$WORK/restored-counts.tsv" || fail "The restored rows do not match production."
[ "$(check -A -t -c 'SELECT (SELECT count(*) > 0 FROM auth.users) AND (SELECT count(*) > 0 FROM public.profiles)')" = t ] \
  || fail "The dump holds no accounts."
say "Restore check passed: every table has the same number of rows."

# 3. Uploaded files
check -A -t -c 'SELECT id FROM storage.buckets ORDER BY id' >"$WORK/buckets.txt"
while IFS= read -r bucket; do
  [ -n "$bucket" ] || continue
  mkdir -p "$WORK/pack/files/$bucket"
  storage s3 sync "s3://$bucket" "$WORK/pack/files/$bucket" --only-show-errors </dev/null >"$WORK/files.log" 2>&1 \
    || fail "The uploaded files could not be copied."
done <"$WORK/buckets.txt"
check -A -t -F $'\t' -c "SELECT metadata->>'size', bucket_id || '/' || name FROM storage.objects WHERE metadata IS NOT NULL" \
  >"$WORK/objects.tsv"
while IFS=$'\t' read -r size path; do
  [ -n "$path" ] || continue
  [ "$(stat -c %s -- "$WORK/pack/files/$path" 2>/dev/null)" = "$size" ] \
    || fail "An uploaded file is missing or has the wrong size."
done <"$WORK/objects.tsv"
say "Uploaded files copied and checked."

# 4. Encrypt
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
printf '{"createdAt":"%s","commit":"%s","postgres":"%s"}\n' "$stamp" "${GITHUB_SHA:-local}" "$(pg_dump --version)" \
  >"$WORK/pack/manifest.json"
(cd "$WORK/pack" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum >SHA256SUMS)
archive="devvault-$stamp.tar.gz.age"
tar -C "$WORK/pack" -czf - . | age -R "$RECIPIENT_FILE" -o "$WORK/$archive"
[ "$(head -c 21 "$WORK/$archive")" = "age-encryption.org/v1" ] || fail "The archive is not encrypted."
say "Archive encrypted."

# 5. Upload and read back
key="daily/${stamp:0:4}/${stamp:4:2}/$archive"
r2 s3api put-object --bucket "$R2_BUCKET" --key "$key" --body "$WORK/$archive" \
  --content-type application/octet-stream >/dev/null 2>"$WORK/upload.log" || {
  grep -oE '\((AccessDenied|NoSuchBucket|InvalidAccessKeyId|SignatureDoesNotMatch|Unauthorized|40[0-9]|50[0-9])\)' "$WORK/upload.log" | head -1 || true
  fail "The archive could not be uploaded to R2."
}
r2 s3api get-object --bucket "$R2_BUCKET" --key "$key" "$WORK/readback" >/dev/null 2>>"$WORK/upload.log" \
  || fail "The archive could not be read back from R2."
cmp -s "$WORK/$archive" "$WORK/readback" || fail "The copy in R2 differs from the archive."
say "Stored in R2 and read back: $key"
[ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "Backup stored and verified: \`$key\`" >>"$GITHUB_STEP_SUMMARY"
