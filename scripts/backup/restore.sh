#!/usr/bin/env bash
# Restores an opened backup into a NEW, EMPTY Supabase project. See docs/BACKUPS.md.
#
#   TARGET_DB_URL='postgresql://...' bash restore.sh <folder with the opened backup>
#
# It never touches production and stops if the target already holds accounts, tables or files.
set -Eeuo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PG_BIN="${PG_BIN:-/usr/lib/postgresql/17/bin}"
export PATH="$PG_BIN:$PATH"
PRODUCTION_REF=jjzwpydspnhpoxhckeko

fail() { echo "Restore stopped: $*" >&2; exit 1; }
pack="${1:-}"
[ -f "$pack/database.dump" ] || fail "database.dump is not in that folder."
[ -n "${TARGET_DB_URL:-}" ] || fail "TARGET_DB_URL is not set."
case "$TARGET_DB_URL" in *"$PRODUCTION_REF"*) fail "the target is the production project." ;; esac

# Saved avatar addresses name the project they came from
target_ref="$(sed -nE 's#.*(//postgres\.|@db\.)([a-z]{20})[:.].*#\2#p' <<<"$TARGET_DB_URL")"
[ -n "$target_ref" ] || echo "No project name in TARGET_DB_URL, so avatar addresses keep pointing at production."

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
(cd "$pack" && sha256sum --quiet -c SHA256SUMS) || fail "the files do not match their checksums."

db() { psql "$TARGET_DB_URL" -X -q -v ON_ERROR_STOP=1 "$@"; }
[ "$(db -A -t -c "SELECT (SELECT count(*) FROM auth.users) + (SELECT count(*) FROM pg_tables WHERE schemaname = 'public')
  + (SELECT count(*) FROM storage.buckets) + (SELECT count(*) FROM storage.objects)")" = 0 ] \
  || fail "the target is not empty."

# A new Supabase project already has the auth and storage tables, so only their rows are
# restored, plus the triggers and policies DevVault added to them.
pg_restore -l "$pack/database.dump" >"$work/all.list"
section() { pg_restore --no-owner -f - "$@" "$pack/database.dump"; }
grep -vE ' (SCHEMA - public|COMMENT - SCHEMA public|ACL - SCHEMA public|DEFAULT ACL .* supabase_admin)( |$)' "$work/all.list" >"$work/own.list"
grep -E ' (TRIGGER auth |POLICY storage )' "$work/all.list" >"$work/extras.list" || true

{
  echo 'BEGIN; CREATE SCHEMA IF NOT EXISTS supabase_migrations;'
  # A new project lets visitors use every new table and function. Clear that first, or the
  # restored ones would be open to them. The backup puts DevVault's own defaults back.
  for kind in TABLES SEQUENCES FUNCTIONS; do
    echo "ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON $kind FROM anon, authenticated, service_role;"
  done
  section --section=pre-data -L "$work/own.list" --schema=public --schema=supabase_migrations
  echo 'SET LOCAL session_replication_role = replica;'
  # Old refresh tokens are left out: everyone signs in again, and their numbers would clash with
  # the ones a new project gives out from 1.
  section --section=data --schema=auth -L <(grep -vE ' (TABLE DATA|SEQUENCE SET) auth (schema_migrations|refresh_tokens|.*_seq)' "$work/all.list")
  section --section=data --schema=storage -L <(grep -E ' TABLE DATA storage (buckets|objects) ' "$work/all.list")
  section --section=data --schema=public --schema=supabase_migrations
  if [ -n "$target_ref" ]; then
    echo "UPDATE public.profiles SET avatar_url = replace(avatar_url, '//$PRODUCTION_REF.supabase.co/', '//$target_ref.supabase.co/');"
  fi
  section --section=post-data -L "$work/own.list" --schema=public --schema=supabase_migrations
  section -L "$work/extras.list"
  echo 'COMMIT;'
} >"$work/restore.sql"
db -f "$work/restore.sql" >/dev/null

db -A -t -F $'\t' -f "$here/table-counts.sql" >"$work/after.tsv"
grep -E '^(public\.|supabase_migrations\.|auth\.(users|identities)|storage\.(buckets|objects))' "$pack/row-counts.tsv" >"$work/want.tsv"
grep -E '^(public\.|supabase_migrations\.|auth\.(users|identities)|storage\.(buckets|objects))' "$work/after.tsv" >"$work/have.tsv"
cmp -s "$work/want.tsv" "$work/have.tsv" || fail "the row counts differ from the backup."
echo "Database restored: every table matches the backup."
echo "Next, upload the files as docs/BACKUPS.md shows."
