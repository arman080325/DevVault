# DevVault Admin Console V2 — Stage 3 Local Migration & Live Telemetry Report

**Worktree:** `D:\Projects\DevVault-admin-console-v2`
**Branch:** `feat/admin-console-v2`
**Migration:** `supabase/migrations/20261227010000_create_admin_stage3_telemetry.sql`
**Local Target:** `127.0.0.1:54322` (Local Supabase API `http://127.0.0.1:54321`, `linked_project: null`)

---

## 1. Local Target Confirmation
- Confirmed working directory `D:\Projects\DevVault-admin-console-v2` and branch `feat/admin-console-v2`.
- Confirmed `npx supabase migration list --local` targeted `{"kind":"local","host":"127.0.0.1","port":54322}` with `linked_project: null`, Stage 2 (`20261227000000`) already applied, and `20261227010000` as the only pending migration.

## 2. Migration Application & History Status
- Applied via `npx supabase migration up --local`.
- Confirmed `20261227010000` is recorded as applied in `npx supabase migration list --local` (all 26 migrations `local === remote`).

## 3. Table, Index, RLS & Grant Verification
- **`public.email_events`:** `id` (identity PK), `provider_event_id` (unique), `message_id`, `workflow`, `event` CHECK (`accepted`, `delivered`, `bounced`, `complained`, `failed`), `recipient_hash` (nullable), `created_at` (`now()`), `idx_email_events_created_at`, RLS enabled (`t`), 0 policies. Rolled-back duplicate `provider_event_id` insert rejected with `email_events_provider_event_id_key`.
- **`public.page_vitals`:** `id` (identity PK), `route`, `device` CHECK (`phone`, `desktop`), `metric` CHECK (`FCP`, `LCP`, `INP`, `CLS`), `value` (`>= 0`), `created_at` (`now()`), `idx_page_vitals_created_at` + `idx_page_vitals_route_device_metric_created`, RLS enabled (`t`), 0 policies.
- **`public.service_checks`:** `id` (identity PK), `service` CHECK (`database`, `storage`, `auth`, `resend`), `ok`, `duration_ms` (`>= 0`), `created_at` (`now()`), `idx_service_checks_service_created`, RLS enabled (`t`), 0 policies. Rolled-back `'invalid_svc'` insert rejected with `service_checks_service_check`.
- **Privileges:** `PUBLIC`, `anon`, and `authenticated` have `SELECT = false` on all 3 tables; `service_role` has `SELECT = true` and `INSERT = true`.

## 4. Retention Function Verification (Not Executed)
- Inspected `public.prune_admin_telemetry(integer)`:
  - `prosecdef = false` (`SECURITY INVOKER`)
  - `proconfig = {"search_path=\"\""}`
  - Validates `p_keep_days BETWEEN 7 AND 365` (`22023`) and uses fully qualified `public.*` / `pg_catalog.*` references.
  - `has_function_privilege`: `public = false`, `anon = false`, `authenticated = false`, `service_role = true`.
- **Not invoked:** Per instructions, `prune_admin_telemetry` was not executed. Retention is a **manually callable RPC**, not an automatically scheduled job.

## 5. Telemetry Persistence Tests
- **Web Vitals (`POST /api/ops/vitals`):**
  - Valid `FCP` (`640`), `LCP` (`1420`), `INP` (`85`), `CLS` (`0.04`) on `/library` all returned HTTP `201`; confirmed `4` rows persisted in `public.page_vitals`.
  - Invalid `bad_route` (`/admin`), `bad_device` (`tablet`), `bad_metric` (`TTFB`), `negative` (`-5`), `cls_over_25` (`26`), and `over_limit` (`70000`) all returned HTTP `400`.
- **Service Checks (`/admin/health`):**
  - Visiting `/admin/health` as `admin-v2-qa@example.test` recorded `database` and `storage` heartbeats in `public.service_checks` and displayed live probe latencies (`10 ms`, `21 ms`).
- **Resend Events:**
  - No external emails or production webhooks were invoked. Verified via `verify-admin-stage3.js` (`[4]`) and `verify-resend-emails.js` (`11/11`), plus rolled-back unique `provider_event_id` DB constraint check (`23505`). Plaintext recipient addresses are never stored.

## 6. Privacy & Authorization Checks
- Direct PostgREST queries to `email_events`, `page_vitals`, and `service_checks` using `anon` and authenticated non-admin (`user-v2-qa@example.test`) JWTs were denied with SQLSTATE `42501`.
- `/api/admin/health` returned `401` (signed-out), `403` (non-admin), and `200` (admin), all with `Cache-Control: no-store`.

## 7. Browser QA Results (`/admin/health` on `http://127.0.0.1:3045`)
- Email delivery (30d), Service heartbeats, and Page speed (p75, 30d) all rendered **`live`** badges (zero `migration pending` placeholders) with real DB-backed heartbeats and `/library` Web Vitals.
- Verified light mode (`stage3-health-live-light-1440.png`), dark mode (`stage3-health-live-dark-1440.png`), reduced motion, and viewports `320px`, `390px`, `820px`, `1440px`, `1920px`: **`0` horizontal overflows**, **`0` pageErrors**, **`0` consoleErrors**.

## 8. Regression Results
- `npm run build`: **PASS** (exit `0`)
- `npm run type-check`: **PASS** (exit `0`)
- `npm run lint`: **PASS** (exit `0`, 0 warnings/errors)
- `node scripts/verify-admin-phase4.js`: **PASS — 21 passed, 0 failed**
- `node scripts/verify-admin-stage2.js`: **PASS — 6 passed, 0 failed**
- `node scripts/verify-admin-stage3.js`: **PASS — 4 passed, 0 failed**
- `node scripts/verify-resend-emails.js`: **PASS — 11 passed, 0 failed**
- `node scripts/verify-auth-review-regressions.js`: **PASS — ALL PASSED (8/8)**
- `git diff --check` on Stage 3 files: **PASS**

## 9. Limitations & Outstanding Items
- Local Stage 3 changes (review fixes, Stage 3 migration, and reports) are uncommitted in `D:\Projects\DevVault-admin-console-v2` awaiting Arman's review.
- `prune_admin_telemetry` is a callable function, not an automatically scheduled job.
- Production Supabase was **not** modified.
