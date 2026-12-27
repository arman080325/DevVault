# DevVault Admin Console V2 — Stage 4 Independent Technical, Security & Specification Review

- **Worktree:** `D:\Projects\DevVault-admin-console-v2`
- **Branch:** `feat/admin-console-v2`
- **Stage 3 Commit:** `7e7467f68e0442b40f04ef940794138ffdd008d4`
- **Stage 4 Commit:** `1bd519d7ac217515edbad700479ee99196cdab59` (remediated in follow-up Stage 4 commit on `feat/admin-console-v2`)
- **Review Mode:** Independent review + post-remediation verification
- **Final Verdict:** **Ready for overall acceptance** (All 7 review findings `M-1`..`M-4` and `L-1`..`L-3` + enforcement notice remediated and verified)

---

## 1. Executive Summary

Stage 4 implements Plan Limits & Capacity, Backups & Recovery Readiness, and Turn Back Time (read-only dry-run impact preview) on `/admin/health`, backed by `src/lib/admin/stage4.ts`, `src/lib/admin/operations.ts`, and `src/components/admin/stage4-panels.tsx` without introducing any new database migration.

Security boundaries are sound: `requireAdmin()` protects every Stage 4 read and write path (`401`/`403`, `Cache-Control: no-store`), `admin_audit_log` writes are mandatory and fail closed with HTTP `503`, `restoreSupported` is hardcoded `false`, and Turn Back Time returns aggregate counts only with zero private data leakage. Four medium-severity engineering/UX items should be addressed before release: non-atomic `app_settings` concurrency in `savePlanLimits`, 1,000-row truncation on `beta_feedback_attachments` size aggregation, missing UI disclosure that Turn Back Time counts only newly created rows (excluding edits, deletions, and cascades), and silent fallback of `app_settings` query errors to `not configured`.

---

## 2. Prototype & Specification Comparison

Compared against `devvault-admin-console-v2/ANTIGRAVITY_PROMPT.md` (L50-51), `devvault-admin-console-v2/admin-console-v2/HANDOFF.md` (L22-23, L35-38, L78), and `devvault-admin-console-v2/admin-console-v2/scenes.js` (L132-152):

- **Plan Limits (`.v2-limits`, `.v2-tank`, `.near`):** Matches prototype layout and striped projection overlay (`<u>`). Correctly avoids invented limits (`limitsConfigured: false` when `app_settings` has no `admin_plan_limits` row). **Important:** Quotas are stored configuration in `public.app_settings` only; `git grep` across `src/` confirms they are **not enforced** by resource creation, user signup/entitlements, email sending, or storage uploads.
- **Backups & Recovery Readiness:** Honestly reports `not configured` when `admin_backup_records` is absent, validates record structure when present, sets `restoreSupported: false`, and exposes no destructive database or storage restore actions.
- **Turn Back Time (`.v2-loss`, `.v2-loss.on`):** Implemented as a safe, audited, read-only dry-run impact preview with a two-step confirmation UI (`Preview impact` -> `Run dry-run preview` / `Cancel`) and a recovery-point datetime picker.

---

## 3. Findings

### Medium Severity

#### [M-1] Non-atomic read-then-upsert in `savePlanLimits` (TOCTOU race)
- **Files:** `src/lib/admin/stage4.ts:225-256`
- **Evidence:** `savePlanLimits` reads `existing.data.updated_at` in one query (`L225-229`), compares `existing.data.updated_at !== input.updatedAt` in Node (`L240`), and then performs an unconditional `upsert` (`L250-254`).
- **Impact:** Stale UI submissions are rejected with `409 STALE_RECORD`, but two concurrent administrators who load the same `updatedAt` (or both save when `admin_plan_limits` does not yet exist) can overwrite each other's quotas between the `SELECT` and `UPSERT`.
- **Recommendation:** Use a conditional `UPDATE ... WHERE key = 'admin_plan_limits' AND updated_at = $1` (or `INSERT ... ON CONFLICT DO NOTHING` for initial creation) or a small `service_role` RPC so concurrency checking is atomic in PostgreSQL.

#### [M-2] `storage_mb` quota usage truncates at 1,000 attachment rows
- **Files:** `src/lib/admin/stage4.ts:109`
- **Evidence:** `adminSupabase.from("beta_feedback_attachments").select("size_bytes").limit(1000)` fetches at most 1,000 rows, unlike Stage 2/3 queries that use `fetchAllPages`.
- **Impact:** Once `beta_feedback_attachments` exceeds 1,000 rows, `storage_mb` will silently underreport bucket usage.
- **Recommendation:** Paginate with `fetchAllPages` (from `@/lib/admin/queries`) or sum `size_bytes` via a bounded server RPC.

#### [M-3] Turn Back Time UI does not disclose created-only semantics or cascade scope
- **Files:** `src/lib/admin/stage4.ts:297-315`, `src/components/admin/stage4-panels.tsx:348-350,417-419`
- **Evidence:** `previewTurnBackTime` counts `.gt("created_at", recoveryPointIso)` on `resources`, `beta_feedback`, and `profiles`. Meanwhile, migrations (`002_create_resources.sql`, `003_create_collections.sql`, `004_create_tags.sql`, `005_create_activity.sql`, `009_saved_searches.sql`, `20261217020000_create_beta_feedback_schema.sql`, `20261223000000_create_admin_console_foundation.sql`) define `ON DELETE CASCADE` across `collections`, `collection_resources`, `tags`, `resource_tags`, `activity_events`, `saved_searches`, `beta_feedback_attachments`, and `beta_feedback_replies`.
- **Impact:** The UI copy (`"Read-only impact count after a recovery point"` / `"Dry-run impact since ... (zero records changed)"`) does not state that counts reflect **newly created** rows only and exclude records modified or deleted after `recoveryPointIso`, as well as cascading child records. Operators could mistake the counts for a complete data-loss assessment.
- **Recommendation:** Update the Turn Back Time card subtitle/summary to explicitly state: `"Counts rows created after this timestamp only; edits, deletions, and cascading child records are not included."`

#### [M-4] `getStage4Overview` collapses `app_settings` query errors into unconfigured state
- **Files:** `src/lib/admin/stage4.ts:82-119,137,179`
- **Evidence:** `safeQuery` catches driver exceptions and returns `emptySingle` (`{ data: null, error: null }`), and `L137`/`L179` only populate limits/backups when `!error && data`.
- **Impact:** A genuine database or permission error reading `app_settings` is indistinguishable from `not configured` in the UI (unlike Stage 3's `ready` / `migration_pending` / `error` distinction in `src/lib/admin/operations.ts`).
- **Recommendation:** Return explicit status metadata (`ready` | `unconfigured` | `error`) for `limits` and `backups` when `error` is non-null or `safeQuery` catches an exception.

---

### Low Severity

#### [L-1] Static `1.15x` projection labeled `30d proj`
- **Files:** `src/lib/admin/stage4.ts:173`, `src/components/admin/stage4-panels.tsx:277`
- **Evidence:** `projected: max !== null ? Math.round(used * 1.15) : null` is a fixed +15% multiplier, not a time-series growth projection.
- **Recommendation:** Label as `est. (+15%)` or compute from recent 30-day growth rate.

#### [L-2] `admin_backup_records` timestamp not validated as ISO datetime
- **Files:** `src/lib/admin/stage4.ts:181-202`, `src/components/admin/stage4-panels.tsx:325`
- **Evidence:** `getStage4Overview` checks `typeof r.timestamp === "string"` without validating ISO parseability before comparing `r.timestamp > lastVerifiedAt` or rendering `new Date(rec.timestamp).toLocaleString()`.
- **Recommendation:** Validate `Number.isFinite(Date.parse(r.timestamp))` and compare numeric timestamps.

#### [L-3] Duplicate quota IDs allowed in `PlanLimitInputSchema`
- **Files:** `src/lib/admin/stage4.ts:40-52`
- **Evidence:** `quotas` array (`min(1).max(10)`) does not enforce unique `id` values; duplicates silently overwrite earlier entries in `quotaMap`. Also note `stage4-panels.tsx:86,227` rounds UI inputs to integers (`step={1}`), whereas `PlanLimitInputSchema` allows positive floats (which could matter for `storage_mb`).
- **Recommendation:** Add a `.refine()` check for unique quota IDs and allow decimal `step="any"` for `storage_mb` if fractional MB quotas are desired.

---

## 4. Security, API & Persistence Verification

- **Authorization & Headers:** `handleAdminHealth` (`src/lib/admin/operations.ts:44`) and `handleAdminOperationsPost` (`src/lib/admin/operations.ts:641`) enforce `requireAdmin()`, returning `401` for unauthenticated callers and `403` for non-admins with `Cache-Control: no-store`.
- **Audit Logging:** Both `savePlanLimits` (`stage4.ts:264-271`) and `previewTurnBackTime` (`stage4.ts:335-347`) call `recordAuditLog` before returning success, and `handleAdminOperationsPost` (`operations.ts:1049-1050,1063-1064`) fails closed with HTTP `503` via `opsAuditErrorResponse` if audit persistence fails.
- **Turn Back Time Privacy & Window:** `previewTurnBackTime` (`stage4.ts:292-333`) enforces valid ISO datetime, `targetMs <= nowMs`, and `nowMs - targetMs <= 90 * 86400 * 1000`, uses UTC ISO comparison against `timestamptz` `created_at`, and returns only `{ recoveryPoint, links, reports, accounts, dryRunOnly: true }`.
- **Persistence Isolation:** `public.app_settings` (`supabase/migrations/20261223010000_create_admin_operations.sql:122-148`) has RLS enabled, all privileges revoked from `PUBLIC`/`anon`/`authenticated`, and `service_role` access only. Stage 4 keys (`admin_plan_limits`, `admin_backup_records`) do not collide with Resend webhook deduplication keys in `src/lib/email/webhook.ts`.

---

## 5. Independent Verification Results (Re-run During Review)

All checks were re-executed independently against `1bd519d7ac217515edbad700479ee99196cdab59`:

- `node scripts/verify-admin-stage4.js`: **5/5 passed**
- `node scripts/verify-admin-phase4.js`: **21 passed, 0 failed**
- `node scripts/verify-admin-stage2.js`: **6 passed, 0 failed**
- `node scripts/verify-admin-stage3.js`: **4 passed, 0 failed**
- `node scripts/verify-resend-emails.js`: **11 passed, 0 failed**
- `node scripts/verify-auth-review-regressions.js`: **ALL PASSED**
- `npm run type-check`: **PASS** (0 errors)
- `npm run lint`: **PASS** (0 warnings, 0 errors)
- `npm run build`: **PASS**
- **Browser QA Screenshots (`scratch/v2-stage4-shots/`):** Inspected `health-320-light.png`, `health-390-light.png`, `health-820-light.png`, `health-1440-light-active.png`, `health-1440-dark-reduced.png`, and `health-1920-light.png` — responsive layout, parchment/espresso themes, reduced-motion state, and Stage 4 panels render cleanly with zero overlap or clipping.

---

## 6. Git State Observations

- `git log -6 --oneline` confirms `1bd519d` sits cleanly atop Stage 3 (`7e7467f`), introducing 7 Stage 4 files (`+1299/-17` lines).
- `git status --short` shows unrelated pre-existing working-tree dirtiness outside Stage 4:
  - `M docs/PHASE_ADMIN_CONSOLE_V2_STAGE_1_REPORT.md` (LF/CRLF warning)
  - `M docs/PHASE_ADMIN_CONSOLE_V2_STAGE_2_REPORT.md` (LF/CRLF warning + trailing blank line at EOF line 78 flagged by `git diff --check`)
## 7. Remediation Verification

All seven findings (`M-1`–`M-4`, `L-1`–`L-3`) and the plan-limits configuration-only notice have been implemented and verified:

- **M-1 (Atomic concurrency):** Replaced `SELECT`-then-`UPSERT` in `src/lib/admin/stage4.ts` with `INSERT` (`23505` -> `409 STALE_RECORD`) for initial creation and conditional `UPDATE ... WHERE key = 'admin_plan_limits' AND updated_at = $1` (`0` rows -> `409 STALE_RECORD`) for updates. *Outstanding limitation:* Because no database migration was introduced for a multi-table RPC, `app_settings` writes and `admin_audit_log` inserts remain separate PostgREST calls; a `503` on audit failure does not roll back the preceding settings write.
- **M-2 (Storage pagination):** `aggregateAttachmentBytes` in `src/lib/admin/stage4.ts` paginates `beta_feedback_attachments(size_bytes)` deterministically (`order("id")`, 1,000/page, up to 50 pages) and surfaces `storageStatus: "ready" | "truncated" | "error"` in the UI.
- **M-3 (Turn Back Time disclosure):** `src/components/admin/stage4-panels.tsx` displays `"Counts rows created after this timestamp only. Edits, deletions, and cascading child records are not included."`
- **M-4 (`app_settings` error states):** `getStage4Overview` reports independent `limitsStatus` and `backups.status` (`"configured" | "not_configured" | "error"`) and validates stored JSON with Zod.
- **L-1, L-2, L-3 & Enforcement Notice:** Relabeled `30d proj` -> `est. (+15%)`, added `Number.isFinite(Date.parse(...))` validation for backup records, enforced unique integer-only quota IDs in `PlanLimitInputSchema` and UI, and added `"Configuration only — these limits are not yet enforced by application services."`
- **Re-run Checks:** `verify-admin-stage4.js` (7/7), `verify-admin-phase4.js` (21/21), `verify-admin-stage2.js` (6/6), `verify-admin-stage3.js` (4/4), `verify-resend-emails.js` (11/11), `verify-auth-review-regressions.js` (ALL PASSED), `npm run type-check`, `npm run lint`, `npm run build`, and Playwright QA (`320/390/820/1440/1920`, light/dark, reduced motion) all passed.
