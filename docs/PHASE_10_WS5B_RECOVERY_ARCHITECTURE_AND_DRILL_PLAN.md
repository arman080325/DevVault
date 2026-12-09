# DevVault — Phase 10, Workstream 5B: Recovery Architecture & Restore-Drill Preparation

**Repository:** `arman080325/DevVault`  
**Main Baseline (`origin/main`):** `d0a98a1ba1e641eddc450b0381053c5e961804e0`  
**Supabase Production Project:** `DevVault` (`jjzwpydspnhpoxhckeko`, `ap-south-1`, Free Plan)  
**Documentation Branch:** `docs/phase-10-ws5b-recovery-architecture` (`D:\Projects\DevVault-phase10-ws5b`)  
**Mode:** Read-Only Architecture & Drill Preparation (zero production exports, writes, or project creations performed)

---

## 1. Backup Architecture & `supabase db dump` Requirements (WS5-B1)

Verified via `npx supabase --version` (`3.5.0`) and `supabase db dump --help`:
- Default `supabase db dump` dumps **schema only** (`public` and user schemas), **excluding** `auth`, `storage`, row data, and cluster roles.
- A complete logical backup requires explicit multi-part exports plus separate Storage binary export:

| Asset | Export Method | Restoration Method | Verification Method |
| --- | --- | --- | --- |
| **Custom Roles & Grants** | `supabase db dump --remote --role-only -f roles.sql` | `psql -f roles.sql` (filter Supabase-managed superuser/system roles) | Inspect `\du` and `information_schema.role_table_grants` |
| **Public Schema, RPCs, Triggers, Indexes, RLS** | `supabase db dump --remote -f schema.sql` (or clean-room replay of authoritative migrations) | `psql -f schema.sql` on target DB | Verify `pg_proc`, `pg_policies`, `pg_indexes`, `pg_trigger` |
| **Public Application Data** | `supabase db dump --remote --data-only --use-copy -f data.sql` | `psql -f data.sql` (with `profiles` FK dependency satisfied after `auth.users`) | Compare `COUNT(*)` across all 8 `public.*` tables |
| **Auth Users & Identities** | `supabase db dump --remote -s auth --data-only -f auth_data.sql` (or Dashboard managed backup on Pro+) | Restore `auth.users` & `auth.identities` before `public.profiles` (or recreate disposable test users for isolated drills) | Verify `COUNT(*)` on `auth.users` & `auth.identities` |
| **Storage Bucket & Policies** | Covered by `20261122000000` migration + `supabase db dump -s storage --data-only` (metadata) | Apply `20261122000000` (creates `avatars` bucket & 5 `storage.objects` policies) | Query `storage.buckets` & `pg_policies` on `storage.objects` |
| **Storage Binary Objects (`avatars`)** | Authenticated Storage API / S3-compatible export preserving exact `<userId>/<filename>` paths | Upload binaries to target `avatars` bucket preserving exact object keys | Compare object count & path set against `storage.objects` |

---

## 2. Auth Recovery Coverage (WS5-B2)

Verified live on `jjzwpydspnhpoxhckeko`:
- **Database Components:** `auth.users` (`5` rows), `auth.identities` (`5` rows), trigger `on_auth_user_created` -> `public.handle_new_user()` (`SECURITY DEFINER`, `search_path=""`).
- **Foreign-Key Dependency:** `public.profiles.id` references `auth.users(id) ON DELETE CASCADE`. Restoring `public.profiles` requires `auth.users` rows to exist first.
- **Dashboard-Only Settings (Not in SQL Dumps):** OAuth provider client IDs/secrets, SMTP configuration, Site URL / Redirect URLs, and project JWT secret must be reconfigured via Supabase Dashboard / Management API if restoring into a new project.
- **Security Rule:** Never export or log password hashes, JWT secrets, or OAuth client secrets. For isolated non-production drills, prefer disposable test accounts rather than copying production user credentials.

---

## 3. Storage Recovery Coverage (WS5-B3)

Verified live on `jjzwpydspnhpoxhckeko`:
- **Bucket:** `avatars` (`public: true`, `file_size_limit: 5242880` bytes / 5 MB, `allowed_mime_types: ["image/jpeg", "image/png", "image/webp"]`).
- **Policies (`storage.objects`):** 5 authenticated owner-scoped policies (`INSERT`, `SELECT` x2, `UPDATE`, `DELETE`) plus public avatar read access.
- **Recovery Strategy:** Export binary objects separately from PostgreSQL dumps preserving exact object paths (`<user_id>/<avatar_file>`), restore bucket & RLS via migration `20261122000000`, and upload binaries into the isolated recovery target without touching production objects.

---

## 4. Schema & Migration Reconciliation Findings (WS5-B4)

Inspected all 17 files in `supabase/migrations/` on `origin/main`:
1. **Why `list_migrations` is `[]`:** The project (`created_at: 2026-11-18`) had its migrations applied manually via Supabase Dashboard SQL Editor rather than `supabase db push`, so `supabase_migrations.schema_migrations` has no recorded CLI entries.
2. **Legacy vs. Consolidated Overlap:**
   - `001_create_profiles.sql`–`008_advanced_filtering.sql` were consolidated into `20261118000000_devvault_schema_and_rls.sql`.
   - `006_row_level_security.sql` uses `CREATE POLICY` *without* `DROP POLICY IF EXISTS`. Running `001`–`008` **before** `20261118000000` succeeds (because `20261118000000` drops and recreates policies), whereas running `006` **after** `20261118000000` fails.
   - **Recommended Clean-Room Replay Order:** `20261118000000` -> `009_saved_searches.sql` -> `010_pagination_performance.sql` -> `20261122000000` -> `20261127000000` -> `20261128000000` -> `20261129000000` -> `20261201000000` -> `20261201010000` (all idempotent and verified to match live `create_resource_atomic`, `search_user_resources`, `uq_tags_user_lower_name`, `activity_events` DELETE policy, `handle_new_user`, and `avatars` storage policies).

---

## 5. Isolated Recovery Target Design (WS5-B5)

- **Naming:** `DevVault-Recovery-Drill` (clearly marked non-production).
- **Region:** `ap-south-1` (Mumbai, matching production).
- **Isolation Guarantees:**
  - Zero connection to Vercel production (`devvault`) or `https://devvault-nine.vercel.app`.
  - No production custom domain or production OAuth callback URLs.
  - Separate disposable API keys/DB password; zero automatic background writes.
  - Never promoted directly over production without a separately authorized cutover plan.

---

## 6. Ordered Restore-Drill & Verification Plan (WS5-B6)

1. Obtain owner-approved backup source (manual logical `pg_dump` or Pro+ snapshot).
2. Verify backup file integrity and SHA-256 checksums.
3. Provision isolated recovery target (`DevVault-Recovery-Drill`, `ap-south-1`) after owner approval.
4. Restore schema (via `schema.sql` or clean-room migration replay) and `public` data.
5. Restore supported Auth components (or seed disposable drill users).
6. Configure isolated drill Auth redirect settings (no production OAuth secrets).
7. Verify `avatars` bucket configuration (`public`, 5 MB, MIME types) and 5 RLS policies.
8. Restore Storage binary objects through approved path-preserving export.
9. Verify row counts across all 8 `public.*` tables.
10. Verify `create_resource_atomic`, `search_user_resources`, `handle_new_user`, `on_auth_user_created`, `uq_tags_user_lower_name`, and all RLS policies.
11. Verify Storage object counts and path alignment.
12. Test login, capture, search, and avatar upload using disposable test accounts only.
13. Record actual observed RTO and RPO gap.
14. Tear down or retain the recovery project per owner-approved cleanup decision.

---

## 7. Known Limitations & Required Owner Approvals Before WS5-C

- **Free Plan Limitation:** `jjzwpydspnhpoxhckeko` is on `tier_free`, so no managed daily backups or PITR exist; WS5-C requires either an owner-executed logical `pg_dump` + Storage export or a Pro+ upgrade.
- **Owner Approvals Required Before WS5-C:**
  1. Approval to create an isolated non-production Supabase recovery project (`DevVault-Recovery-Drill`).
  2. Approval of the backup source (owner-supplied `pg_dump` / Storage export or clean-room schema + synthetic drill data).
  3. Confirmation of teardown vs. retention after drill completion.

---

## 8. Final Classification

**`RESTORE DRILL PLAN READY`** *(with documented `tier_free` managed-backup gap requiring owner-supplied logical export or Pro+ upgrade before WS5-C execution).*
