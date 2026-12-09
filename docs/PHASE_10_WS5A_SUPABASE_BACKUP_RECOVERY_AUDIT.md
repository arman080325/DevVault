# DevVault — Phase 10, Workstream 5A: Supabase Backup & Recovery Audit

**Repository:** `arman080325/DevVault`  
**Main Baseline (`origin/main`):** `d0a98a1ba1e641eddc450b0381053c5e961804e0`  
**Supabase Project:** `DevVault` (`jjzwpydspnhpoxhckeko`)  
**Organization:** `arman's Org` (`vvevrouemvzkdwfursgs`)  
**Region:** Mumbai (`ap-south-1`)  
**Documentation Branch:** `docs/phase-10-ws5a-backup-recovery-audit` (`D:\Projects\DevVault-phase10-ws5a`)  
**Mode:** Strictly Read-Only Audit (no writes, restores, or settings changes performed)

---

## 1. Project Identity & Region

- **Project Ref / Name:** `jjzwpydspnhpoxhckeko` / `DevVault`
- **Status:** `ACTIVE_HEALTHY`
- **Region:** `ap-south-1` (Mumbai)
- **Database Engine:** PostgreSQL `17.12.0.000` (`postgres_engine: 17`, `release_channel: ga`)
- **Created:** `2026-11-18T16:11:25.409247Z`

---

## 2. Backup & PITR Configuration

- **Organization Subscription Plan (`get_organization`):** `plan: "free"` (`tier: "tier_free"`).
- **Daily Automated Backups:** **NOT ENABLED / NOT INCLUDED** on Supabase `free` tier (`tier_free`). Automated daily backups require a Pro+ plan.
- **Point-in-Time Recovery (PITR):** **NOT ENABLED / NOT INCLUDED** on Supabase `free` tier (`tier_free`). PITR requires Pro+ and the PITR add-on.
- **Retention & Recoverable Time Range:** **None** under Supabase managed backups (owner should still confirm in **Supabase Dashboard -> Database -> Backups**).
- **Most Recent Managed Backup Timestamp:** **None available / Unverified** (no managed backup API exists on `tier_free`).

---

## 3. Database Recovery Dependencies (Verified Live)

- **Authoritative Migration Sequence (17 SQL files in `supabase/migrations/`):**
  `001`–`010`, `20261118000000` through `20261201010000`.
  - *Important Finding:* `supabase` `list_migrations` returned `[]` because migrations were applied via Dashboard SQL Editor rather than `supabase db push`. A clean-room schema restore from Git must apply all 17 files in chronological order.
- **Installed Extensions:** `pg_stat_statements`, `pgcrypto`, `plpgsql`, `supabase_vault`, `uuid-ossp`.
- **Database Functions & Triggers:**
  - `public.create_resource_atomic` (`SECURITY INVOKER`, `search_path=public, pg_temp`)
  - `public.search_user_resources` (`SECURITY INVOKER`, `search_path=public, pg_temp`)
  - `public.handle_new_user` (`SECURITY DEFINER`, `search_path=""`)
- **RLS Coverage:** All 8 `public` tables (`profiles`: `5` rows, `resources`: `11`, `collections`: `7`, `collection_resources`: `6`, `tags`: `51`, `resource_tags`: `25`, `activity_events`: `4`, `saved_searches`: `1`) have RLS enabled (`3`–`4` policies each); `storage.objects` has `5` policies.
- **Application Services Required After Restore:** Vercel `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` (build-time inlined, requiring a Vercel redeploy if pointing to a new Supabase project).

---

## 4. Storage & Authentication Recovery Coverage

- **Auth (`auth.users`):** `5` user records exist. `auth` schema tables are included in full PostgreSQL logical/snapshot dumps (`pg_dump`), though external OAuth provider settings and JWT secrets must be reconfigured if restoring into a new project.
- **Storage (`avatars` bucket):** `public: true`, `file_size_limit: 5242880` (5 MB), `3` rows in `storage.objects`.
  - *Critical Gap:* PostgreSQL database backups include `storage.buckets` and `storage.objects` metadata rows, **not** the binary image files stored in Supabase Storage's S3-compatible object store. Binary `avatars` objects require a separate export/sync procedure.

---

## 5. RPO / RTO Recommendations & Qualifications

- **Current Verified Operational Capability (`tier_free`):**
  - **RPO:** **Unbounded** (no automated Supabase backups or PITR; data protection currently relies on manual logical exports or client-side `backup-codec.ts` JSON exports).
  - **RTO:** **Manual** (requires provisioning a target project, applying 17 SQL migrations, and restoring logical data + Storage objects).
- **Recommended Targets (If Upgraded to Pro+):**
  - Pro+ Daily Backups: target RPO `<= 24 hours`.
  - Pro+ with PITR: target RPO `<= 5 minutes` (continuous WAL archiving).

---

## 6. Operational Access Limitations & Restore-Drill Prerequisites

- **Limitations:** No Supabase managed backup/PITR endpoints are available on `tier_free`, and `supabase` MCP has no backup-listing tool.
- **Prerequisites Before WS5-B Restore Drill:**
  1. Either upgrade `vvevrouemvzkdwfursgs` to Pro+ (to enable managed backups/PITR) **OR** have the owner take a manual logical `pg_dump` + `avatars` object export as the drill source.
  2. Obtain explicit owner approval before creating any separate staging/recovery Supabase project for WS5-B.
  3. Never expose service-role keys, DB passwords, or connection strings in repository files or logs.

---

## 7. Final Classification

**`BLOCKED — BACKUP OR RESTORE CAPABILITY UNVERIFIED`**

*Project `jjzwpydspnhpoxhckeko` (`DevVault`, `ap-south-1`) is `ACTIVE_HEALTHY`, but its organization (`vvevrouemvzkdwfursgs`) is on Supabase `free` tier (`tier_free`), where automated daily backups and PITR are not enabled. Confirm Dashboard -> Database -> Backups status and either upgrade to Pro+ or authorize a manual logical backup before proceeding to an isolated WS5-B restore drill.*
