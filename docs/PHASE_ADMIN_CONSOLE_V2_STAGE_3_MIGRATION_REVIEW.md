# DevVault Admin Console V2 — Stage 3 Technical & Security Review (Second Review)

**Worktree:** `D:\Projects\DevVault-admin-console-v2`
**Branch:** `feat/admin-console-v2`
**Migration Reviewed:** `supabase/migrations/20261227010000_create_admin_stage3_telemetry.sql` (NOT executed)
**Verdict:** **Ready for local application** (with documented operational limitations below)

---

## 1. Original Findings & Verified Corrections

### Finding 1 — Vitals Rate Limiting, Trusted Proxy IP, and `CLS` Bounds
- **Original Issue:** Unbounded process-local `rateBuckets` `Map`, client-spoofable `x-forwarded-for` priority, and `60000` upper bound applied to `CLS`.
- **Verified Correction:**
  - `src/lib/admin/vitals.ts` (lines 12–73) enforces `MAX_RATE_BUCKETS = 2000` with expired-entry then oldest-entry eviction, `CLS <= 25` via `VitalsSchema.superRefine`, finite non-negative numbers (`>= 0`, `<= 60000` for `FCP`/`LCP`/`INP`), and `resolveTrustedClientIp` (`x-vercel-forwarded-for` → `x-real-ip` → `x-forwarded-for`).
  - `src/app/api/ops/vitals/route.ts` exports only `runtime`, `dynamic`, and `POST`.
- **Evidence:** `scripts/verify-admin-stage3.js` test `[2]` verifies `CLS = 30` returns `400`, `x-real-ip` preference over `x-forwarded-for`, and inserting `2050` distinct IPs keeps `rateBuckets.size <= 2000`.
- **Remaining Limitation:** Rate limiting is **bounded process-local** (per serverless instance), **not distributed** across Vercel instances; outside Vercel Edge, `x-vercel-forwarded-for` / `x-real-ip` depend on the upstream reverse proxy overwriting them.

### Finding 2 — 1,000-Row PostgREST Truncation in `handleAdminHealth`
- **Original Issue:** `email_events` and `page_vitals` queries used `.limit(1000)`.
- **Verified Correction:** `src/lib/admin/operations.ts` (lines 87–178) now uses `fetchAllPages` (`src/lib/admin/queries.ts` lines 142–160, `PAGE_SIZE = 1000`, `MAX_ADMIN_SCAN_PAGES = 50` → 50,000-row cap), and computes `p75` across the full retrieved dataset.
- **Evidence:** `scripts/verify-admin-stage3.js` test `[3]` simulates `1200` `email_events` rows across 2 pages and confirms `counts.delivered === 1200`.
- **Remaining Limitations (Low):**
  1. `fetchAllPages` stops silently at `50,000` rows (`MAX_ADMIN_SCAN_PAGES = 50`) rather than surfacing an explicit `truncated` / `incomplete` error flag if a 30-day window ever exceeds 50,000 rows.
  2. `email_events` and `page_vitals` `.range()` queries order by `created_at DESC` without a secondary `.order("id", { ascending: false })` tie-breaker.

### Finding 3 — Independent `migration_pending` vs. Genuine DB Error Classification
- **Original Issue:** Any error in `handleAdminHealth` telemetry panels fell through to `migration_pending`.
- **Verified Correction:** `src/lib/admin/operations.ts` (lines 84–180) and `src/app/admin/health/page.tsx` check `isMissingRelationError()` independently for `emailEvents`, `heartbeats`, and `pageVitals`, returning `"ready"`, `"migration_pending"`, or `"error"` per panel.
- **Evidence:** `scripts/verify-admin-stage3.js` test `[3]` confirms `emailEvents: "ready"`, `heartbeats: "migration_pending"` (`42P01`), and `pageVitals: "error"` (`57014` statement timeout) in the same response.

### Finding 4 — `page_vitals` Timestamp Index, `service_checks` Constraint, and 90-Day Retention
- **Original Issue:** No standalone `created_at` index on `page_vitals`, unconstrained `service_checks.service`, and no retention mechanism.
- **Verified Correction:** `supabase/migrations/20261227010000_create_admin_stage3_telemetry.sql` adds `idx_page_vitals_created_at`, `CHECK (service IN ('database', 'storage', 'auth', 'resend'))`, and `public.prune_admin_telemetry(p_keep_days integer DEFAULT 90)` (`SECURITY INVOKER`, `SET search_path = ''`, validates `7..365`, `REVOKE ALL` from `PUBLIC`/`anon`/`authenticated`, `GRANT EXECUTE` to `service_role`).
- **Evidence:** `scripts/verify-admin-stage3.js` test `[1]` verifies all SQL constructs.
- **Remaining Limitation:** `prune_admin_telemetry` is a **callable RPC function**, **not an automatically scheduled job** (no `pg_cron` or Vercel Cron job is configured yet).

### Finding 5 — Keyed HMAC-SHA256 `recipient_hash` & Workflow Attribution
- **Original Issue:** `recipient_hash` was always `null` and `workflow` hardcoded `"resend_webhook"`.
- **Verified Correction:** `src/lib/email/webhook.ts` (lines 116–180) adds `computeKeyedRecipientHash()` (keyed HMAC-SHA256 using `RESEND_WEBHOOK_SECRET` / `EMAIL_HASH_SECRET`, returning `null` if no key is configured, normalizing email trim/lowercase) and `resolveWebhookWorkflow()` (validated against an explicit 6-value allowlist). Existing `resend.webhooks.verify()` and `app_settings` durable deduplication remain unchanged.
- **Evidence:** `scripts/verify-admin-stage3.js` test `[4]` verifies `workflow === "beta_invitation"` and `recipient_hash` matches `^hmac_[0-9a-f]{32}$` with no plaintext domain.

---

## 2. Verification Status

- **Independently rerun in this second review:**
  - `node scripts/verify-admin-stage3.js`: **PASS (4 passed, 0 failed)**
- **Previously run after final source edit (`task-7896`, not re-run in this read-only review):**
  - `npm run build`, `npm run type-check`, `npm run lint`: **PASS**
  - `node scripts/verify-admin-phase4.js`: **PASS (21 passed, 0 failed)**
  - `node scripts/verify-admin-stage2.js`: **PASS (6 passed, 0 failed)**
  - `node scripts/verify-resend-emails.js`: **PASS (11 passed, 0 failed)**
  - `node scripts/verify-auth-review-regressions.js`: **PASS (8 passed, 0 failed)**

---

## 3. Verdict

**Ready for local application** — all 5 findings have verified code/SQL/test fixes, security and privacy boundaries are intact, and the remaining operational notes (process-local rate limit, callable vs. scheduled `prune_admin_telemetry`, and 50,000-row `fetchAllPages` cap) are documented clearly.
