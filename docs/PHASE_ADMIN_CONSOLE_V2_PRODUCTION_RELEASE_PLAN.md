# DevVault Admin Console V2 — Production Release Readiness Plan

- **Repository:** `arman080325/DevVault`
- **Worktree:** `D:\Projects\DevVault-admin-console-v2`
- **Source Branch:** `feat/admin-console-v2` (PR #49: https://github.com/arman080325/DevVault/pull/49)
- **Target Branch / Production URL:** `main` -> `https://devvault.site`
- **Target Supabase Project:** `jjzwpydspnhpoxhckeko` (verify before any action)
- **Status:** Pushed to `origin/feat/admin-console-v2` (PR #49 open); **not** merged, migrated in production, or deployed to production.

---

## 1. Production Database Preflight

### 1.1 Target Verification & History Reconciliation
Before running any migration:
1. Confirm the active Supabase project ref is `jjzwpydspnhpoxhckeko` and environment is production (not local `127.0.0.1:54322` and not a staging branch).
2. Follow [DEVAULT_PRODUCTION_MIGRATION_RECONCILIATION.md](DEVAULT_PRODUCTION_MIGRATION_RECONCILIATION.md): **do not run `supabase db push` blindly** because the 24 existing `main` migrations are already present in the live schema (7 recorded under MCP timestamps + 17 pre-tracking core migrations), not under repo filename prefixes. Under the **owner-reviewed schema-parity exception** in that reconciliation plan, those 17 pre-tracking core migrations are verified by read-only catalog inspection in `jjzwpydspnhpoxhckeko` and are **not** treated as unapplied pending migrations once schema parity is confirmed.
3. Confirm **only** the following five PR #49 migrations are pending owner approval:
   1. `20261227000000_create_admin_history_rpc.sql` (Stage 2)
   2. `20261227010000_create_admin_stage3_telemetry.sql` (Stage 3)
   3. `20261229000000_create_admin_remediation_rpcs.sql` — **must execute as one single transaction** so the baseline seeding lock (`beta_feedback_status_history` initial insert) remains held until `trg_beta_feedback_status_history` is installed. Supabase's migration runner wraps each file in `BEGIN ... COMMIT` automatically; if applying manually via `psql` or SQL Editor, wrap the entire script in one explicit `BEGIN; ... COMMIT;` block (do not add nested transaction statements inside the migration file itself). (Remediation: `beta_feedback_status_history` + baseline seed + trigger, updated `admin_history`, atomic `save_admin_plan_limits`)
   4. `20261229010000_add_page_vitals_sample_key.sql` (`page_vitals.sample_key` + `uq_page_vitals_sample_key`)
   5. `20261229020000_upsert_page_vitals_atomic.sql` (`public.upsert_page_vital` atomic max-CLS RPC)

### 1.2 Required Migration Order
Apply strictly in chronological order **before** deploying application code that depends on `sample_key` / `upsert_page_vital`:
1. **`20261227000000_create_admin_history_rpc.sql`**
2. **`20261227010000_create_admin_stage3_telemetry.sql`**
3. **`20261229000000_create_admin_remediation_rpcs.sql`**
4. **`20261229010000_add_page_vitals_sample_key.sql`**
5. **`20261229020000_upsert_page_vitals_atomic.sql`**

### 1.3 Post-Migration Verification Checks (Read-Only SQL)
After applying all five migrations, verify in production SQL:
- **Stage 2 (`20261227000000`) & Remediation (`20261229000000`):**
  - Function `public.admin_history(integer)` exists with `SECURITY INVOKER` (`prosecdef = false`) and empty `search_path`.
  - Execute privileges revoked from `PUBLIC`, `anon`, and `authenticated`; `EXECUTE` granted to `service_role`.
  - Index `idx_resources_created_at_global` exists on `public.resources`.
  - Table `public.beta_feedback_status_history` exists with RLS enabled, revoked from `PUBLIC`/`anon`/`authenticated`, `service_role`-only access, trigger `trg_beta_feedback_status_history`, baseline rows seeded for existing `beta_feedback` rows, and `admin_feedback_history_coverage` in `public.app_settings`.
  - Function `public.save_admin_plan_limits(uuid, text, jsonb, timestamptz)` exists (`SECURITY INVOKER`, `search_path = ''`, `service_role` only).
  - Calling `SELECT public.admin_history(30)` as `service_role` succeeds and returns valid JSONB including `openReportsCoverageStart` and `openReportsPartial`.
- **Stage 3 (`20261227010000`):**
  - Tables `public.email_events`, `public.page_vitals`, and `public.service_checks` exist with `rowsecurity = true` (`ENABLE ROW LEVEL SECURITY`).
  - All privileges revoked from `PUBLIC`, `anon`, and `authenticated`; `ALL` granted to `service_role`.
  - Indexes exist: `idx_email_events_created_at`, `idx_page_vitals_created_at`, `idx_page_vitals_route_device_metric_created`, `idx_service_checks_service_created`.
  - Function `public.prune_admin_telemetry(integer)` exists, revoked from `PUBLIC`, `anon`, and `authenticated`, with `EXECUTE` granted to `service_role`.
- **Web Vitals Upsert (`20261229010000` & `20261229020000`):**
  - Column `public.page_vitals.sample_key` (`text`) and unique index `uq_page_vitals_sample_key` exist.
  - Function `public.upsert_page_vital(text, text, text, double precision, text)` exists (`SECURITY INVOKER`, `search_path = ''`, revoked from `PUBLIC`/`anon`/`authenticated`, `EXECUTE` granted to `service_role`).

### 1.4 Database Stop Conditions
**STOP immediately without applying or proceeding** if:
- Target project ref does not match `jjzwpydspnhpoxhckeko`.
- Migration history has unverified discrepancies outside the reconciled 24 `main` migrations documented in [DEVAULT_PRODUCTION_MIGRATION_RECONCILIATION.md](DEVAULT_PRODUCTION_MIGRATION_RECONCILIATION.md), or any unexpected PR #49/feature migration is pending or missing.
- Backup verification (Section 2) has not been completed and confirmed restorable.
- Either migration fails partway through or post-migration RLS/grant checks fail.

---

### 2.1 Verified Production Backup Evidence (Private R2 Snapshot)
- **Snapshot Location:** Private Cloudflare R2 bucket `devvault-backups`, object `backups/2026-12-27/2026-12-27.7z` (7z AES-256 encrypted).
- **Archive SHA-256:** `903DB504378139301B6F86658880EB944549342FA1CEB684F75B9D8292C0646E`.
- **Checksum & Restore Verification:** Database and Storage files were downloaded and checksummed (6 database checksum entries + 5 Storage object checksum entries verified) and restored into an isolated local Supabase environment.
  - Restored key row counts matched production for `auth.users`, `auth.identities`, `storage.buckets`, `storage.objects`, `public.profiles`, and `public.beta_feedback`.
  - All 5 Storage objects in the private `feedback-attachments` bucket were restored and verified.
  - Foreign-key integrity check passed.
- **Scope Limitations:** The restore drill verified database schema/data/custom objects and Storage payloads; it did **not** verify every provider-level Supabase Dashboard configuration setting or execute the archived `roles.sql` import (skipped because Supabase-managed roles already existed locally). Do **not** assume provider-level PITR, automatic scheduled backups, or complete platform configuration recovery.
- **In-App Backup Metadata:** `admin_backup_records` in `public.app_settings` remains unconfigured (`restoreSupported: false`).

### 2.2 Pre-Release Backup Verification Procedure
Before approving any production migration:
1. Inspect the production Supabase Dashboard (`jjzwpydspnhpoxhckeko`) -> **Database -> Backups**.
2. Record:
   - Backup mechanism (Daily Scheduled Backups vs Point-in-Time Recovery / PITR).
   - Latest successful backup timestamp and status (`Completed` / `Verified`).
   - Retention window (days) and earliest/latest recovery point.
3. Verify storage backup/export policy if storage objects are critical to recovery.

### 2.4 Schema-Only Migration Rehearsal (2026-12-30)

- A separate empty Supabase project, `DevVault-admin-v2-restore-rehearsal` (`wgursxwixwfrelohmivv`, ap-south-1, PostgreSQL 17.12), was created for a schema-only rehearsal.
- Replayed the 24 existing repository migrations to construct the baseline, then applied all five PR #49 migrations in chronological order. The five migration calls completed successfully; `20261229000000_create_admin_remediation_rpcs` was applied as a single Supabase migration transaction.
- Read-only verification confirmed the Stage 2/3/remediation/Web Vitals functions, telemetry and feedback-history tables, RLS enablement, service-role-only grants, required indexes, `page_vitals.sample_key`, and `trg_beta_feedback_status_history`.
- Behavior checks passed: `admin_history(90)` returned 90 UTC day buckets; the CLS upsert stored `0.14` and retained `0.14` after a subsequent `0.00` update for the same sample key.
- Supabase linter reported warnings from the reconstructed baseline, including `handle_new_user()` SECURITY DEFINER execute grants, mutable `handle_updated_at()` search path, RLS init-plan performance notices, and duplicate collection-resource indexes. No additional remediation cycle was started; review these baseline findings separately if desired.
- **This was not a production-data restore.** The rehearsal project started empty and has no copied production data. The encrypted R2 archive was not imported into it; the archive password was unavailable during this session. Therefore the full restore-based rehearsal in Section 2.3 remains a release gate.
- After verification, the rehearsal project was paused (`INACTIVE`). The development project `armans-devspace-final` has been unpaused, but its last observed Supabase status was `COMING_UP`; confirm it reaches `ACTIVE_HEALTHY` before relying on it.

### 2.3 Isolated Restore-Test Procedure
Do **not** test restoration against production:
1. Restore the latest verified production backup into a **separate isolated temporary Supabase project**. A Supabase development branch does not carry production data and is not a restore rehearsal.
2. Confirm schema integrity, row counts (`profiles`, `resources`, `admin_audit_log`, `beta_feedback`), and RLS policies in the restored environment.
3. Run all five PR #49 migrations strictly in order (`20261227000000`, `20261227010000`, `20261229000000`, `20261229010000`, `20261229020000`, with `20261229000000` in one single transaction) against that restored copy to confirm clean migration execution before touching production.

---

## 3. Deployment Procedure

### 3.1 GitHub Push, PR & CI Verification
1. Push `feat/admin-console-v2` to `origin` (normal push only; never force-push).
2. Open a Pull Request from `feat/admin-console-v2` into `main`.
3. Verify GitHub Actions CI passes (`type-check`, `lint`, `build`, and verification scripts) and inspect the Vercel Preview deployment.

### 3.2 Required Production Environment Variables
Verify presence (never log values) in Vercel Production:
- **Core & Auth:** `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SITE_URL` (`https://devvault.site`), `NEXT_PUBLIC_APP_ENV`.
- **Resend & Telemetry:** `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `RESEND_WEBHOOK_SECRET`, `ADMIN_NOTIFICATION_EMAILS`, and optional `EMAIL_HASH_SECRET` (**preferred** HMAC-SHA256 key for `recipient_hash`; falls back to `RESEND_WEBHOOK_SECRET` only when `EMAIL_HASH_SECRET` is unset).
- **Observability (optional):** `SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN`.

### 3.3 Resend Webhook & Independent Telemetry Producer Checks
- Confirm the Resend webhook endpoint is configured to:
  `https://devvault.site/api/webhooks/resend`
- Confirm Svix signing secret matches `RESEND_WEBHOOK_SECRET` and subscribed events include `email.sent`, `email.delivered`, `email.bounced`, `email.complained`, and `email.failed` (Stage 3 persists these into `public.email_events` after signature verification).
- **Important:** Telemetry table readiness (`ready` in `/api/admin/health`) alone does **not** prove that producers are actively persisting events. Run an independent producer smoke test after deploy:
  1. **Web Vitals producer:** Load `/library` in a browser session and confirm `POST /api/ops/vitals` returns `201`, stores `sample_key` in `page_vitals` (with coalesced/upserted CLS), and increments `page_vitals` samples in `/admin/health`.
  2. **Resend webhook producer:** Trigger a controlled test email (or Resend webhook test event) and confirm `POST /api/webhooks/resend` returns `200` and increments `email_events` counts in `/admin/health`.

### 3.4 Migration Timing & Application Rollout Order
1. **Reconcile migration history first** following [DEVAULT_PRODUCTION_MIGRATION_RECONCILIATION.md](DEVAULT_PRODUCTION_MIGRATION_RECONCILIATION.md) (do not run `supabase db push` blindly while the 24 `main` migrations are untracked/mismatched in `schema_migrations`).
2. **Apply all 5 PR #49 migrations strictly in order (before merging/deploying the updated `WebVitalsReporter`):**
   1. `20261227000000_create_admin_history_rpc.sql` (optionally creating `idx_resources_created_at_global` `CONCURRENTLY` outside a transaction first to avoid write locks on `public.resources`)
   2. `20261227010000_create_admin_stage3_telemetry.sql`
   3. `20261229000000_create_admin_remediation_rpcs.sql` — **must execute as one single transaction** so the baseline seeding lock (`beta_feedback_status_history` initial insert) remains held until `trg_beta_feedback_status_history` is installed. Supabase's migration runner wraps each file in `BEGIN ... COMMIT` automatically; if applying manually via `psql` or SQL Editor, wrap the entire script in one explicit `BEGIN; ... COMMIT;` block (do not add nested transaction statements inside the migration file itself).
   4. `20261229010000_add_page_vitals_sample_key.sql`
   5. `20261229020000_upsert_page_vitals_atomic.sql`
3. **Merge PR #49 to `main`** to trigger Vercel Production deployment and verify `READY`.

### 3.5 Post-Deployment Health & Route Checks
1. Confirm unauthenticated `GET https://devvault.site/api/admin/overview` and `GET https://devvault.site/api/admin/health` return `401` (`Cache-Control: no-store`).
2. Confirm an authenticated non-admin receives `403` on `/api/admin/*`.
3. Signed in as an authorized administrator, verify `/api/admin/health` returns `200` with `database: "ok"`, `storage: "ok"`, `emailProvider: "configured"`, Stage 3 panels (`emailEvents`, `heartbeats`, `pageVitals`) showing `ready`, and Stage 4 panels showing honest `not_configured` / `configured` states.
4. Visit all 10 Admin Console V2 routes in production:
   - `/admin` (Overview + Replay)
   - `/admin/project` (Project map)
   - `/admin/feedback` (Feedback triage)
   - `/admin/testers` (Beta testers)
   - `/admin/users` (Users + Orbit + Worth winning back)
   - `/admin/insights` (Library insights — UTC hours & calendar)
   - `/admin/operations` (Flags, announcements, incidents, release checks)
   - `/admin/health` (System health, Stage 3 telemetry, Stage 4 Plan Limits, Backups, Turn Back Time dry-run)
   - `/admin/access` (Admin access)
   - `/admin/audit` (Audit log)

---

## 4. Rollback Strategy

### 4.1 Application Rollback (Vercel)
- If a UI, API, or runtime regression occurs after merge, immediately promote the **previous known-good Vercel Production deployment** (`main` prior to this merge) via Vercel Dashboard / CLI Instant Rollback.
- Because Stage 2 (`admin_history` RPC) and Stage 3 (`email_events`, `page_vitals`, `service_checks`, `prune_admin_telemetry`) are additive, the previous application version remains schema-compatible.

### 4.2 Database Migration Compatibility & Recovery
- **Do NOT blindly reverse already-applied migrations** (`DROP TABLE` / `DROP FUNCTION`) in production once live traffic or webhooks (`email_events`, `page_vitals`, `service_checks`) have written data, as dropping tables permanently destroys newly collected telemetry and can break concurrent requests.
- **Forward-fix strategy:** If a SQL defect is discovered post-deploy, ship an additive forward migration (e.g., `CREATE OR REPLACE FUNCTION`, `ALTER TABLE`, or index fix) rather than destructive `DOWN` scripts.
- **Backup restoration:** Only invoke full PITR / snapshot restore if catastrophic data corruption occurs, under explicit **Owner** approval, using the verified backup from Section 2. Note the RPO window between the backup recovery point and the incident time.

### 4.3 Decision Points & Stop Conditions
- **Rollback app immediately** if any `/admin/*` route returns 500s, auth guards fail, or core vault/auth/feedback flows regress.
- **Freeze & forward-fix** if telemetry ingestion fails without impacting core user flows (Stage 3/4 panels degrade independently without breaking `/library` or `/api/feedback`).

---

## 5. Acceptance Checklist

### Prepared and Verified
- [x] Stages 1–4 implemented, remediated, and pushed to `origin/feat/admin-console-v2` (PR #49).
- [x] `npm run type-check`, `npm run lint`, `npm run build` passed.
- [x] All 27 CI & Admin verification suites passed.
- [x] Read-only production schema & migration reconciliation documented in [DEVAULT_PRODUCTION_MIGRATION_RECONCILIATION.md](DEVAULT_PRODUCTION_MIGRATION_RECONCILIATION.md).
- [x] Private R2 backup (`backups/2026-12-27/2026-12-27.7z`) checksummed and the database/storage snapshot restored into isolated local Supabase. **The combined rehearsal of all five PR #49 migrations against that restored copy is still pending.**
- [x] Local PostgreSQL verification of all 5 PR #49 migrations (`20261227000000`, `20261227010000`, `20261229000000`, `20261229010000`, `20261229020000`) and authenticated browser QA passed.
- [x] Operational limitations (including `admin_feedback_history_coverage` pre-tracking partial history) documented and rendered in UI.

### Must Be Verified Against Production (Pending)
- [ ] Vercel Production environment variables present (`RESEND_*`, `EMAIL_HASH_SECRET` if configured) and Resend webhook URL (`https://devvault.site/api/webhooks/resend`) verified.

### Requires Explicit Owner Approval (Pending)
- [ ] Approval to apply all five PR #49 migrations (`20261227000000_create_admin_history_rpc.sql`, `20261227010000_create_admin_stage3_telemetry.sql`, `20261229000000_create_admin_remediation_rpcs.sql`, `20261229010000_add_page_vitals_sample_key.sql`, `20261229020000_upsert_page_vitals_atomic.sql`) to production Supabase (`jjzwpydspnhpoxhckeko`) before merging/deploying the updated `WebVitalsReporter`.
- [ ] Approval to merge PR #49 into `main` and deploy to Vercel Production.

### Completed After Deployment (Pending)
- [ ] Post-migration RLS, grants, indexes, baseline seeding, and RPC checks passed on production.
- [ ] `401`/`403` auth checks, `/api/admin/health`, and independent Web Vitals + Resend webhook producer smoke tests verified on `https://devvault.site`.
- [ ] All 10 `/admin/*` routes smoke-tested in production with zero console/runtime errors.
- [ ] Optional: schedule `public.prune_admin_telemetry(90)` and configure `admin_plan_limits` in `/admin/health`.

---

## 6. Go / No-Go Decision Criteria

**GO** is granted **only** when all of the following are true:
1. R2 backup evidence (`backups/2026-12-27/2026-12-27.7z`) and migration reconciliation are reviewed and accepted by the owner.
2. Owner explicitly approves applying all five PR #49 migrations (`20261227000000`, `20261227010000`, `20261229000000`, `20261229010000`, `20261229020000`) in strict order and merging PR #49 to `main`.
3. CI and Vercel Preview checks pass on the latest PR #49 head with zero regressions.
4. Production environment variables and Resend webhook URL are confirmed configured.
5. All five migrations apply cleanly in production (before deploying code depending on `sample_key` / `upsert_page_vital`) and pass all Section 1.3 SQL checks.

**NO-GO** (halt release) if any item above is unverified or fails.
