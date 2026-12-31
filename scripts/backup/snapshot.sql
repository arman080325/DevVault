-- The dump and the row counts share one snapshot, so they describe the same moment.
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
\pset fieldsep '\t'
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT pg_export_snapshot() AS snapshot \gset
\setenv SNAPSHOT :snapshot
\! pg_dump "$BACKUP_DB_URL" --snapshot="$SNAPSHOT" --format=custom --schema=public --schema=auth --schema=storage --schema=supabase_migrations --file="$WORK/pack/database.dump" 2>"$WORK/dump.log"
\if :SHELL_ERROR
  \quit 3
\endif
\o :counts_file
\i :counts_sql
\o :roles_file
SELECT quote_ident(rolname) FROM pg_roles WHERE rolname !~ '^pg_' AND rolname <> 'postgres';
\o
COMMIT;
