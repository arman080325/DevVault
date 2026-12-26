# DevVault — Auth Onboarding V2 Implementation & Verification Report

## 1. Repository & Patch Summary
- **Repository:** `arman080325/DevVault`
- **Dedicated Worktree:** `D:\Projects\DevVault-auth-onboarding-v2`
- **Branch:** `feat/auth-onboarding-v2`
- **Starting `origin/main` SHA:** `293cf713ea14a84c03f366afb4adad0efca87150`
- **Initial Package Commit:** `4d846c5eea7d76238be46b9cbc93e40731777788` (`feat: install auth onboarding v2`)
- **Selected Patch:** `apply-on-main.patch` (verified on `origin/main` that `src/components/auth/vault-door.tsx` does not exist and no `feat/auth-redesign` branch exists).
- **Patch Application:** Clean (`git apply --check --ignore-whitespace` and `git apply --ignore-whitespace` exited `0` with zero failed hunks).
- **`AuthModalMode` Contract:** Preserved unchanged in `src/components/auth/auth-modal.tsx`:
  `export type AuthModalMode = "sign-in" | "sign-up" | "reset" | "update-password";`
- **Primary Workspace (`D:\Projects\DevVault`):** Untouched.

## 2. Phase 1.1 Accessibility & Regression Hardening
### A. Tab Focus Trap & Focus Restoration
- **Root Cause:** Setting `inert = true` on `document.body.children` prevented tabbing into sibling DOM trees, but did not wrap `Tab` / `Shift+Tab` inside `[role="dialog"]`, allowing focus to escape to `document.body`. Additionally, the `VaultScene` mount effect called `root.current.focus()` before the `inert` effect captured `document.activeElement`, so `previous` evaluated to `root.current` and focus was not restored to the trigger on close.
- **Exact Fix (`src/components/auth/auth-modal.tsx`):**
  - Added a capture-phase `keydown` handler for `Tab` / `Shift+Tab` that queries visible, enabled, non-inert focusables inside `root.current` and wraps `last -> first` and `first -> last`.
  - Captured the trigger element in `previousFocusRef` via `React.useLayoutEffect` before `root.current.focus()` runs, restoring focus (`previous.focus({ preventScroll: true })`) on unmount if `previous.isConnected`.

### B. Escape Dismissal
- **Root Cause:** `close()` returned early whenever `moving` was `true` (blocking `Escape` during the 900ms enter and 1000–1150ms door transitions), and the `window` `keydown` listener did not stop propagation or guard against duplicate close calls.
- **Exact Fix (`src/components/auth/auth-modal.tsx`):**
  - Guarded `close()` with `closingRef` and `busy` (preserving safe in-flight submission blocking while allowing `Escape` and `X` during door transitions) so `leave(true)` / `onClose()` executes at most once.
  - Added `event.preventDefault(); event.stopPropagation();` in the capture-phase `Escape` handler so page-level shortcuts cannot trigger, with proper listener cleanup on unmount.

### C. Nine Original `verify-phase-02-1-auth.js` Failures & Resolutions
1. **Sidebar Sign In trigger present** — Collapsed desktop sidebar renders `.sidebar-profile-compact[aria-label*="Sign in"]` (expanded sidebar renders `.sidebar-signin-btn`). Updated `scripts/verify-phase-02-1-auth.js` Suite 1 selector to accept both.
2. **Sidebar trigger displays 'Sign In'** — Collapsed compact trigger exposes `'Sign in to your vault'` via `aria-label`. Updated Suite 1 text check to read `innerText` or `aria-label` case-insensitively.
3. **Unauthenticated user sees 'Local Vault Active' banner** — On `origin/main`, the unauthenticated notice uses `.vault-sync-toast.local-mode-toast` with `.vault-sync-toast-title` `"Local Vault Active"` (`.vault-migration-banner` is inside Settings). Updated Suite 1 selector accordingly.
4. **Step 1 asks for the email only (Suite 3)** — Caused by a pre-existing stale `D:\Projects\DevVault` server listening on `localhost:3000` (`[::]:3000`) serving the old V0 modal during the initial run. Added `AUTH_QA_URL` support in `scripts/verify-phase-02-1-auth.js` and ran against the dedicated worktree server on `127.0.0.1:3027`; passed (`Create your vault`, `#auth-email` only).
5. **Holds an empty email with an inline message (Suite 4)** — Same stale `localhost:3000` server cause; passed against `127.0.0.1:3027` (`Enter your email address.`).
6. **Detects and warns on password mismatch (Suite 4)** — Same stale `localhost:3000` server cause; passed against `127.0.0.1:3027` (`Passwords do not match.`).
7. **Settings Profile displays Cloud Sync status card (Suite 6)** — Collapsed sidebar Settings button uses `aria-label`/`title` `"Settings"` without visible `innerText`. Updated Suite 6 navigation in `scripts/verify-phase-02-1-auth.js` to match `innerText`, `aria-label`, or `title`; passed (`.profile-cloud-card` found).
8. **Status badge indicates local storage (Suite 6)** — Resolved by Suite 6 Settings navigation fix; passed (`LOCAL VAULT`).
9. **Cloud Sync card offers direct 'Sign In' action (Suite 6)** — Resolved by Suite 6 Settings navigation fix; passed (`Sign In`).

## 3. Files Changed
- Initial commit (`4d846c5`): `src/components/auth/auth-modal.tsx`, `src/components/auth/auth-modal.module.css`, `src/components/auth/provider-marks.tsx`, `src/components/auth/vault-scene.ts`, `src/lib/auth/first-visit.ts`, `src/lib/auth/sign-in-method.ts`, `src/services/auth-service.ts`, `src/app/page.tsx`, `scripts/verify-phase-02-1-auth.js`, `docs/PHASE_AUTH_ONBOARDING_V2_IMPLEMENTATION_REPORT.md`
- Phase 1.1 hardening: `src/components/auth/auth-modal.tsx`, `scripts/verify-phase-02-1-auth.js`, `docs/PHASE_AUTH_ONBOARDING_V2_IMPLEMENTATION_REPORT.md`

## 4. Final Verification Outputs
- `npx tsc --noEmit`: exit `0`
- `npm run lint`: exit `0` (`No ESLint warnings or errors`)
- `npm run build`: exit `0` (`/` 148 kB, `/how-it-works` 23.7 kB)
- `node scripts/verify-phase-07-ws4.js`: exit `0` (`25 passed, 0 failed`)
- `AUTH_QA_URL=http://127.0.0.1:3027 node scripts/verify-phase-02-1-auth.js`: exit `0` (`27/27 assertions passed`)
- `git diff --check`: exit `0`

## 5. Playwright Keyboard, Responsive & Fallback QA (`127.0.0.1:3027`, `0` `pageerror`s)
- **Keyboard & Focus:**
  - `Shift+Tab` from first control (`Close`) wrapped to last (`Create My Vault`) inside `[role="dialog"]`.
  - Repeated `Tab` remained trapped inside `[role="dialog"]` (`Tab focus trapped inside dialog=true`).
  - `Escape` closed the dialog (`count=0`).
  - Reopened into `reset` mode; `X` closed the dialog (`count=0`) and restored focus to `.top-signin-btn` (`focus returned to trigger=true`).
- **Sign-up & Validation:** Empty sign-in validation (`2` indicators), 3-step sign-up (`Step 1 of 3` -> `Step 2 of 3` -> `Step 3 of 3`), and `Back` email preservation (`tester@example.com`) passed.
- **Responsive (Light & Dark):** Zero horizontal overflow (`scrollWidth <= innerWidth`) at `320px`, `375px`, `768px`, and `1440px` in both `light` and `dark`.
- **Reduced Motion & WebGL Fallback:** `prefers-reduced-motion: reduce` and WebGL-disabled fallback rendered cleanly with `0` `pageerror`s.

## 6. Remaining NOT TESTED Flows
- Live GitHub/Google OAuth sign-in and new-account welcome: **NOT TESTED** (OAuth providers not configured in Supabase).
- Live new email account registration, email confirmation callback, `"Welcome, <name>"` onboarding, theme/typeface persistence across reload, first-link Library capture, `"Skip to my vault"`, existing-account sign-in without welcome, and live recovery email link: **NOT TESTED** (no local Supabase auth server / disposable test account configured; production accounts untouched).
