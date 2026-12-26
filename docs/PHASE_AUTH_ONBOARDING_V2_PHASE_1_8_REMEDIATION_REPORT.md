# DevVault — Auth Onboarding V2 Phase 1.8: PR #45 Review Remediation Report

## 1. Summary
- **Repository:** `arman080325/DevVault`
- **Worktree:** `D:\Projects\DevVault-auth-onboarding-v2`
- **Branch:** `feat/auth-onboarding-v2`
- **PR:** https://github.com/arman080325/DevVault/pull/45
- **Base:** `origin/main` (`293cf713ea14a84c03f366afb4adad0efca87150`)
- **Preserved Existing Commits:** `ed217ea`, `fe38ad9`, `b41336f`, `bcbf113`, `2219607`, `4d846c5`

## 2. Remediated Findings (A–I)

### Commit 1 — `fix(auth): bind welcome completion to authenticated account` (`5b98068`)
- **Finding A (Cross-account welcome completion):**
  - `src/services/auth-service.ts`: `markWelcomeCompleted(expectedUserId?: string)` verifies `supabase.auth.getUser()` and `updateUser()` results match `expectedUserId` before writing metadata or updating `localStorage`.
  - `src/components/auth/auth-modal.tsx`: Tracks `welcomeUserIdRef` and receives `currentUserId` from `src/app/page.tsx`, aborting/refusing `first-link` and closing welcome if the active account changes.
- **Finding B (Re-open loop when remote persistence fails):**
  - `src/app/page.tsx` & `src/components/auth/auth-modal.tsx`: Tracks `dismissedWelcomeUserIdRef` (cleared on account change) via `onDismissWelcome`, preventing welcome from reopening in a loop during the current visit if `markWelcomeCompleted()` fails without suppressing other accounts.
- **Finding D (Stale session metadata reopening welcome):**
  - `src/app/page.tsx`: Welcome `useEffect` verifies the latest server user via `authService.getUser()` (with epoch/mount/user-ID checks) before opening the welcome modal, calling `markWelcomed()` locally when `welcomed_at` is already set on the server.

### Commit 2 — `fix(auth): harden recovery and OAuth callback state` (`80daa6f`)
- **Finding E (Recovery snapshot normalization & single-use cleanup):**
  - `src/app/layout.tsx`: Inline `<head>` script synchronously normalizes recovery error parameters into `{ kind: 'recovery_error', code: safeCode, message: SANITIZED_RECOVERY_ERROR_MESSAGE }` before storing on `window.__devvaultRecoveryError` and `sessionStorage`.
  - `src/lib/auth/recovery-url.ts`: `consumeRecoveryErrorSnapshot()` clears both in-memory `pendingSnapshot` and `sessionStorage["devvault-recovery-error"]` (plus `window.__devvaultRecoveryError`).
- **Finding F (OAuth journey TTL, BFCache cleanup & exchange verification):**
  - `src/lib/auth/sign-in-method.ts`: Stores `{ provider, startedAt, hadSession }` with a 15-minute `PROVIDER_JOURNEY_TTL_MS`, distinguishes `hasError` vs `hasSuccessToken`, and returns `null` for malformed or expired markers.
  - `src/components/auth/auth-modal.tsx`: Calls `clearProviderJourney()` on BFCache `pageshow` (`event.persisted`).
  - `src/app/page.tsx`: Prevents `otp_expired`/`otp_disabled` recovery errors from being misclassified as OAuth failures when a stale provider marker exists, and requires genuine OAuth exchange evidence (`hasSuccessToken || sawSignedInEvent`) before showing `"Signed in with ..."`.

### Commit 3 — `fix(auth): handle durable first-link outcomes and fallback paths` (`435e67a`)
- **Finding C (Durable first-link save outcomes):**
  - `src/services/resource-service.ts`: Marks `created.isMemoryOnlyPending = true` if `offlineQueueDB.enqueue()` throws.
  - `src/lib/auth/first-visit.ts`, `src/app/page.tsx`, `src/components/auth/auth-modal.tsx`: Introduces typed `FirstLinkSaveResult` (`cloud_saved | durably_queued | memory_only | aborted | failed`) via `handleSaveFirstLink`. `AuthModal` only marks welcome complete on `cloud_saved` or `durably_queued`, refusing `memory_only`, `aborted`, and `failed` with clear messages.
- **Finding G (Malformed percent-encoding in link pathname):**
  - `src/lib/auth/first-visit.ts`: Wraps `decodeURIComponent(url.pathname)` in `try/catch` and falls back to raw `url.pathname`.
- **Finding H (WebGL context-loss / flat fallback cleanup):**
  - `src/components/auth/vault-scene.ts`: `goFlat()` resets `this.el.panel.style.transform = ""` and cancels active panel animations via `this.el.panel.getAnimations?.()`.

### Commit 4 — `test(auth): cover onboarding review regressions`
- **Finding I (Deterministic CSP test input):**
  - `scripts/verify-local-supabase-csp.js`: Passes `""` explicitly as `sentryDsn` to `buildContentSecurityPolicy(true, "", c.env)`.
- **Regression Suite:**
  - `scripts/verify-auth-review-regressions.js`: Covers Findings A–I.

## 3. Verification Results
- `npm run type-check`: **PASS** (exit `0`)
- `npm run lint`: **PASS** (exit `0`, no ESLint warnings or errors)
- `npm run build`: **PASS** (exit `0`)
- `node scripts/verify-auth-welcome-persistence.js`: **7/7 passed** (exit `0`)
- `node scripts/verify-auth-recovery-snapshot.js`: **10/10 passed** (exit `0`)
- `node scripts/verify-local-supabase-csp.js` (and with dummy `NEXT_PUBLIC_SENTRY_DSN`): **13/13 passed** (exit `0`)
- `node scripts/verify-auth-review-regressions.js`: **ALL PASSED** (exit `0`)
- `node scripts/verify-phase-07-ws4.js`: **25/25 passed** (exit `0`)
- `AUTH_QA_URL=http://127.0.0.1:3030 node scripts/verify-phase-02-1-auth.js`: **27/27 passed** (exit `0`)
- Local CDP Browser E2E (`http://127.0.0.1:3030`):
  - Recovery consumption & reload: **PASS**
  - Expired recovery link vs stale OAuth marker: **PASS**
  - OAuth cancellation notice: **PASS**
  - Headless CDP welcome-dismissal UI step: **INCOMPLETE** (headless CDP `input` dispatch did not submit the sign-in form; covered by `verify-auth-review-regressions.js` and `verify-auth-welcome-persistence.js`).
