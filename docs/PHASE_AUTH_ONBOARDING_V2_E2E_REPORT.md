# DevVault — Auth Onboarding V2 Phase 1.3.2 & 1.3.3: Complete Local E2E Report

## 1. Environment & Isolation Summary
- **Repository:** `arman080325/DevVault`
- **Worktree:** `D:\Projects\DevVault-auth-onboarding-v2`
- **Branch:** `feat/auth-onboarding-v2`
- **Latest Commit:** `bcbf113a6d8c94ca26c74699f7dde6a5a008f1c8` (`test(csp): allow explicitly configured local Supabase origin`)
- **Local App URL:** `http://127.0.0.1:3030` (`next start -p 3030 -H 127.0.0.1`)
- **Local Supabase API:** `http://127.0.0.1:54321` | **Mailpit:** `http://127.0.0.1:54324` | **Studio:** `http://127.0.0.1:54323`
- **Production Isolation:** `0` requests to `supabase.co`; `0` CSP `securitypolicyviolation` events; `0` uncaught `pageerror`s. Only local Supabase (`127.0.0.1`) and disposable `example.test` accounts were used.

## 2. End-to-End Test Results

| Test | Result | Evidence |
|---|---|---|
| Account A registration | **PASS** | `Step 1 of 3` -> `Step 2 of 3` -> `Back` preserved email -> `Step 3 of 3`; `POST /auth/v1/signup` returned HTTP `200`, `prodRequests=0`; `auth-v2-a-2a6a3a@example.test` (`b9e9fd82-6104-4c3c-945b-b7363be2dd65`) created with `1` row in `public.profiles`. |
| Email confirmation | **PASS** | Confirmation email received in Mailpit, opened in same browser context, `email_confirmed_at` set (`confirmed=t`), authenticated session established. |
| Welcome onboarding | **PASS** | Reached `Welcome, Ada`, Dark theme + `instrument` typeface selected, `Back` preserved `dark=true, font=instrument`, completed without reappearing on reload or subsequent sign-in (`Subsequent sign-in skipped welcome=true`). |
| Theme/typeface persistence | **PASS** | Dark theme applied immediately; after full reload `dark=true`, `font=instrument`, `welcomeReappeared=false`. |
| First-link capture | **PASS** | Submitted `https://github.com/vercel/next.js` -> vault door opened onto dashboard; visible in Library; persisted in local `public.resources` (`id=50051437-4bbf-4b31-b90b-2201870d03c4`, `title='vercel/next.js'`, `user_id='b9e9fd82-6104-4c3c-945b-b7363be2dd65'`). |
| Account B skip flow | **PASS** | `auth-v2-b-2a6a3a@example.test` (`46ed85fd-0436-483e-9106-3efe6faa312d`) confirmed via Mailpit (`1` row in `public.profiles`), reached `Welcome, Grace`, clicked `Skip to my vault` -> dashboard; welcome stayed dismissed on reload (`true`) and subsequent sign-in (`true`). |
| Account isolation | **PASS** | Account A's `vercel/next.js` resource was not visible in Account B's Library (`Account A resource isolated from Account B=true`); local `public.resources` has `0` rows for Account B. |
| Password recovery | **PASS** | Reset email requested (`POST /auth/v1/recover` HTTP `200`), fresh recovery link opened from Mailpit into `data-step="update-password"`, new password saved (`PUT /auth/v1/user` HTTP `200`), signed out cleanly, signed in with the **new** password (`welcomeReappeared=false`), and Account A's `vercel/next.js` remained intact in Library. |
| GitHub & Google OAuth | **NOT TESTED** | Providers not configured in local/production Supabase. |

## 3. Password Recovery Root Cause Investigation (Phase 1.3.3)
- **Why `data-step="look"` appeared in the fresh recovery context:** In `src/components/auth/auth-modal.tsx:493-495`, `step === "update-password"` calls `await authService.updatePassword(password)` and `await finish(true)`, which closes the modal (`onClose()`) and clears `isPasswordRecoveryActiveRef.current` on `USER_UPDATED`. In a brand-new Playwright browser context with empty `localStorage` and a newly created (<2 min old) account, `src/app/page.tsx:859` (`needsWelcome(authUser)`) evaluates to `true` and re-opens `AuthModal` in `data-step="look"`.
- **Verification:** Network inspection confirmed `PUT /auth/v1/user` returned HTTP `200`, skipping welcome in that fresh context allowed sign-out, and signing back in with the new password succeeded with `welcomeReappeared=false` and `vercel/next.js` intact in Library.
- **Note:** In a separate fresh context, navigating to `/#error=access_denied&error_description=Email+link+is+invalid+or+has+expired` did not open `[role="dialog"]` automatically (`verify-phase-07-ws4.js` Section 2.5 covers `parseRecoveryUrlParams` unit behavior).

## 4. Automated Verification Results
- `AUTH_QA_URL=http://127.0.0.1:3030 node scripts/verify-phase-02-1-auth.js`: **PASS** (`27/27 assertions passed`, exit `0`)
- `node scripts/verify-local-supabase-csp.js`: **PASS** (`13/13`, exit `0`, run in Phase 1.3.1)
- `node scripts/verify-phase-07-ws4.js`: **PASS** (`25/25`, exit `0`, run in Phase 1.3.1)
- `npx tsc --noEmit`, `npm run lint`, `npm run build`, `git diff --check`: **PASS** (exit `0`, run in Phase 1.3.1; no application code modified since).

## 5. Phase 1.3.4 Read-Only Audit Findings

### A. Cross-Context Welcome Persistence (`needsWelcome` & `markWelcomed`)
- **Finding:** **Real product defect** for accounts created within the last 24 hours when used across multiple browser contexts/devices or after password recovery in a fresh context.
- **Root Cause & Source Locations:**
  - `src/lib/auth/first-visit.ts:4-25`: `markWelcomed(userId)` stores completion exclusively in browser `localStorage` (`devvault-welcomed:${userId}`), and `needsWelcome(user)` checks `age < 24h` and `localStorage.getItem(key(user.id)) === null`. It is not persisted on the authenticated Supabase account (`user_metadata` or `public.profiles`).
  - `src/app/page.tsx:345-356` & `857-864`: When `USER_UPDATED` fires after `update-password` in a fresh browser context (empty `localStorage`), `isPasswordRecoveryActiveRef.current` resets to `false` and `finish(true)` closes `AuthModal`, causing the `useEffect` at `page.tsx:857` to see `needsWelcome(authUser) === true` and re-open `AuthModal` in `data-step="look"`.
- **Security Note:** Welcome completion is strictly a UI onboarding flag and is not used as an authorization mechanism.
- **Recommended Smallest Fix (not yet implemented):**
  1. Persist welcome completion on the authenticated account (e.g., `auth.updateUser({ data: { welcomed_at: ... } })` or a `welcomed_at` column in `public.profiles`), and have `needsWelcome(user)` return `false` whenever the account-level flag is set, keeping `localStorage` as a fast local cache.
  2. Suppress `needsWelcome` / call `markWelcomed` when completing `update-password` (`src/components/auth/auth-modal.tsx:493-495` / `src/app/page.tsx:345-356`) so password recovery is never interrupted by welcome onboarding.

### B. Expired / Invalid Recovery Link Handling
- **Finding:** **Real product defect** — navigating to `/#error=access_denied&error_description=Email+link+is+invalid+or+has+expired` does not open the authentication dialog or display a visible error in the browser.
- **Root Cause & Source Locations:**
  - `src/services/auth-service.ts:217-265` and `src/app/page.tsx:455-473`: `page.tsx` calls `authService.parseRecoveryUrlParams()` inside `useEffect` *after* `@supabase/supabase-js` client initialization has already processed `window.location.hash` (`detectSessionInUrl` default) and stripped the `#error=...` fragment from the URL. Because `onAuthStateChange` only emits `INITIAL_SESSION` with `null` session and no error, `recoveryParams.error` is `null` by the time `useEffect` runs.
  - `verify-phase-07-ws4.js` Section 2.5 passed only because it unit-tested `parseRecoveryUrlParams` directly with a synthetic hash before Supabase stripped it.
- **Recommended Smallest Fix (not yet implemented):**
  - Capture `window.location.hash` / `window.location.search` recovery error parameters synchronously at module/component initialization (or before `supabase` client initializes / clears the URL) into a module-level or ref snapshot, and consume that snapshot inside `page.tsx:455-473` to display the safe error toast and open `AuthModal` in `"reset"` mode with a clear route back to sign-in or requesting a new link (without exposing raw tokens).

## 6. Phase 1.3.5 Fixes & Real-Browser Verification
### Part A — Account-Level Welcome Completion (`b41336f`)
- **Design:** `authService.markWelcomeCompleted()` (`src/services/auth-service.ts`) fetches the authenticated user via `supabase.auth.getUser()`, merges `welcomed_at` (ISO 8601) into existing `user_metadata` via `buildWelcomedUserMetadata()` (`src/lib/auth/first-visit.ts`) preserving `full_name` and all existing fields, and updates `localStorage` (`markWelcomed`) **only** after `supabase.auth.updateUser()` succeeds. `needsWelcome(user)` treats account-level `welcomed_at` as authoritative while keeping `localStorage` + 24-hour rules as fallback.
- **Recovery Suppression:** `recoveryCompletedInSessionRef` in `src/app/page.tsx` prevents `USER_UPDATED` after `update-password` from re-triggering welcome without falsely marking an un-onboarded account as welcomed.
- **Real-Browser & DB Evidence:**
  - `auth-v2-a-2a6a3a@example.test` verified in local `auth.users`: `has_welcomed_at=t`, `full_name='Ada Lovelace'`, `1` profile row.
  - Fresh browser context sign-in to Account A skipped welcome (`0` dialogs) with `vercel/next.js` intact in Library, Library CTA, and `/how-it-works` working.
  - Fresh browser context password recovery (`update-password`) detached cleanly without reopening `data-step="look"`.

### Part B — Expired / Invalid Recovery Link Snapshot
- **Design:** `src/app/layout.tsx` (`<head>` inline script) and `src/lib/auth/recovery-url.ts` capture only `{ error, errorCode }` (no tokens, no full URL, no raw `error_description`) before Supabase JS or Service Worker `controllerchange` reloads strip `#error=...`. `src/lib/supabase/client.ts` invokes `captureRecoveryErrorSnapshot()` before `createBrowserClient()`, `src/app/page.tsx` consumes it once into `AuthModal` `"reset"` mode with `"This password reset link has expired or is invalid. Request a new password reset email to continue."`, and `src/components/auth/auth-modal.tsx` clears the snapshot once rendered in `"reset"` mode.
- **Real-Browser Evidence (`pw-phase-135-acceptance.mjs`):**
  - Navigating to `/#error=access_denied&error_code=otp_expired&error_description=...` survived Service Worker `controllerchange` reload, opened `AuthModal` in `data-step="reset"` with the sanitized message, cleaned `window.location.hash` to `""`, and allowed `Back` to `"sign-in"` (`0` `pageerror`s).

### Final Automated Verification Results
- `node scripts/verify-auth-welcome-persistence.js`: **7/7 passed** (exit `0`)
- `node scripts/verify-auth-recovery-snapshot.js`: **10/10 passed** (exit `0`)
- `node scripts/verify-local-supabase-csp.js`: **13/13 passed** (exit `0`)
- `node scripts/verify-phase-07-ws4.js`: **25/25 passed** (exit `0`)
- `AUTH_QA_URL=http://127.0.0.1:3030 node scripts/verify-phase-02-1-auth.js`: **27/27 passed** (exit `0`)
- `npx tsc --noEmit`, `npm run lint`, `npm run build`, `git diff --check`: all **PASS** (exit `0`)
- **Limitations / Untested:** GitHub & Google OAuth remain **NOT TESTED** (providers not configured).

## 7. Phase 1.8 PR #45 Review Remediation Verification
- **Regression & Unit Suites:**
  - `node scripts/verify-auth-welcome-persistence.js`: **7/7 passed** (exit `0`)
  - `node scripts/verify-auth-recovery-snapshot.js`: **10/10 passed** (exit `0`)
  - `node scripts/verify-local-supabase-csp.js` (including with `NEXT_PUBLIC_SENTRY_DSN` set): **13/13 passed** (exit `0`)
  - `node scripts/verify-auth-review-regressions.js`: **ALL PASSED** (exit `0`)
  - `node scripts/verify-phase-07-ws4.js`: **25/25 passed** (exit `0`)
  - `AUTH_QA_URL=http://127.0.0.1:3030 node scripts/verify-phase-02-1-auth.js`: **27/27 passed** (exit `0`)
- **Build & Static Checks:** `npm run type-check`, `npm run lint`, and `npm run build` all **PASS** (exit `0`).
- **Local Browser E2E (CDP against `http://127.0.0.1:3030` + local Supabase):**
  - Recovery error consumption & reload (`sessionStorage` cleared on consume, modal does not reopen on reload): **PASS**
  - Expired recovery link (`otp_expired`) not misclassified by a stale OAuth marker: **PASS**
  - Genuine OAuth cancellation notice (`?error=access_denied`): **PASS**
  - Headless CDP welcome-dismissal UI step (`E2E 4`): **INCOMPLETE** (headless CDP `input` dispatch did not submit the React sign-in form; server-side `markWelcomeCompleted(expectedUserId)` mismatch rejection and `dismissedWelcomeUserIdRef` loop-suppression are verified via `scripts/verify-auth-review-regressions.js`).
