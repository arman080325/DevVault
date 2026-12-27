# DevVault Admin Console V2 — Stage 2 Local Migration & Live Replay Report

**Worktree:** `D:\Projects\DevVault-admin-console-v2`
**Branch:** `feat/admin-console-v2`
**Migration:** `supabase/migrations/20261227000000_create_admin_history_rpc.sql`
**Local Target:** `127.0.0.1:54322` (Local Supabase stack `http://127.0.0.1:54321`, `linked_project: null`)

---

## 1. Local Target Confirmation
- Verified `Get-Location` = `D:\Projects\DevVault-admin-console-v2`.
- Verified `supabase migration list --local` targeted `{"kind":"local","host":"127.0.0.1","port":54322}` with 24 prior migrations applied and `20261227000000` as the only pending migration.

## 2. Migration Application & Runtime SQL Fix
- Applied via `npx supabase migration up --local` (`20261227000000` recorded as applied in `supabase migration list --local`).
- **Runtime SQL fix discovered & applied locally:** PostgreSQL rejected `pg_catalog.coalesce(text, unknown)` (`ERROR: function pg_catalog.coalesce(text, unknown) does not exist`) because `COALESCE` is a built-in SQL syntactic expression rather than a `pg_catalog` function. Replaced `pg_catalog.coalesce(` with `COALESCE(` in `supabase/migrations/20261227000000_create_admin_history_rpc.sql` and updated the local function definition via `psql -v ON_ERROR_STOP=1`.

## 3. Parameter Validation Tests (`public.admin_history`)
- **Valid inputs (`1`, `7`, `30`, `90`):**
  - `1`: `rangeDays=1`, `daysLength=1`, `continuous=true` (`2026-12-27`..`2026-12-27`)
  - `7`: `rangeDays=7`, `daysLength=7`, `continuous=true` (`2026-12-21`..`2026-12-27`)
  - `30`: `rangeDays=30`, `daysLength=30`, `continuous=true` (`2026-11-28`..`2026-12-27`)
  - `90`: `rangeDays=90`, `daysLength=90`, `continuous=true` (`2026-09-29`..`2026-12-27`)
- **Invalid inputs (`0`, `91`, `NULL`):**
  - Each failed with SQLSTATE `22023` (`p_days must be between 1 and 90`).

## 4. Security, Permissions & Privacy Verification
- `pg_proc`: `prosecdef = false` (`SECURITY INVOKER`), `proconfig = {"search_path=\"\""}`.
- `has_function_privilege`: `public = false`, `anon = false`, `authenticated = false`, `service_role = true`.
- PostgREST RPC probe (`http://127.0.0.1:54321`): `anon` denied (`42501`), `authenticated` denied (`42501`), `service_role` succeeded.
- Privacy check: `leaksPrivateVault: false` across all ranges (zero resource titles, URLs, notes, author names, source domains, or individual user IDs).

## 5. Timezone Comparison (`UTC` vs `Asia/Kolkata`)
- `SET TIME ZONE 'UTC'`: `startDate = 2026-11-28`, `endDate = 2026-12-27`, `days` length = `30`.
- `SET TIME ZONE 'Asia/Kolkata'`: `startDate = 2026-11-28`, `endDate = 2026-12-27`, `days` length = `30`.

## 6. Live Overview Replay Browser Verification (`http://127.0.0.1:3045/admin`)
- Verified `migration_pending` banner is gone and `.v2-rp-stage` + `<canvas class="v2-rp-cv">` render real local data (`GitHub 11`, `Example.com 1`, `React.dev 1`, `General 13`, and `Dec 27` incident flag).
- Verified Play → Pause toggle, `2×` speed, `7d`/`30d`/`90d` bar counts (`7`, `30`, `90`), and `ArrowLeft` keyboard scrubbing (`4` → `3`).
- Verified light & dark screenshots (`scratch\v2-stage2-shots\stage2-replay-live-light-1440.png`, `stage2-replay-live-dark-1440.png`), reduced motion (`playButtonDisabled: true`), and `0` horizontal overflows across `320px`, `390px`, `820px`, `1440px`, and `1920px` (`0` pageErrors, `0` consoleErrors).

## 7. Regression Results (after final edit)
- `npm run build`: **PASS** (exit `0`)
- `npm run type-check`: **PASS** (exit `0`)
- `npm run lint`: **PASS** (exit `0`, 0 warnings/errors)
- `node scripts/verify-admin-phase4.js`: **PASS — 21 passed, 0 failed**
- `node scripts/verify-admin-stage2.js`: **PASS — 6 passed, 0 failed**
- `node scripts/verify-resend-emails.js`: **PASS — 11 passed, 0 failed**
- `node scripts/verify-auth-review-regressions.js`: **PASS — ALL PASSED (8/8)**
- `git diff --check -- supabase/migrations/20261227000000_create_admin_history_rpc.sql`: **PASS**

## 8. Limitations / Pending Actions
- `supabase/migrations/20261227000000_create_admin_history_rpc.sql`, `docs/PHASE_ADMIN_CONSOLE_V2_STAGE_2_MIGRATION_REVIEW.md`, and this report (`docs/PHASE_ADMIN_CONSOLE_V2_STAGE_2_LOCAL_MIGRATION_REPORT.md`) have uncommitted local edits ready to commit upon Arman's review.
- Production Supabase was **not** touched.
