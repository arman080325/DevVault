-- Run once in the Supabase SQL editor. The login can read everything and change nothing.
-- Replace the password first, and do not save the query afterwards.
CREATE ROLE backup_reader WITH LOGIN BYPASSRLS NOCREATEDB NOCREATEROLE CONNECTION LIMIT 5
  PASSWORD 'REPLACE_WITH_A_LONG_RANDOM_PASSWORD';
GRANT pg_read_all_data TO backup_reader;
ALTER ROLE backup_reader SET default_transaction_read_only = on;
ALTER ROLE backup_reader SET statement_timeout = '10min';
