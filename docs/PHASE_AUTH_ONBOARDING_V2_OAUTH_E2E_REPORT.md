# DevVault — Auth Onboarding V2 Phase 1.5.2: Local GitHub & Google OAuth E2E Report

## 1. Local Configuration & Provider Status
- **Repository / Worktree / Branch:** `arman080325/DevVault` / `D:\Projects\DevVault-auth-onboarding-v2` / `feat/auth-onboarding-v2`
- **Local App Origin:** `http://127.0.0.1:3030`
- **Local Supabase API:** `http://127.0.0.1:54321`
- **Provider Settings (`GET http://127.0.0.1:54321/auth/v1/settings`):**
  - `external.github`: **enabled (`true`)**
  - `external.google`: **enabled (`true`)**
  - `external.email`: **enabled (`true`)**
- **Callback URLs Configured:**
  - **GitHub:** `http://localhost:54321/auth/v1/callback`
  - **Google:** `http://127.0.0.1:54321/auth/v1/callback` (`skip_nonce_check: false`)
- **UI Visibility:** Both **Continue with GitHub** and **Continue with Google** buttons rendered inside `AuthModal` when enabled.

## 2. GitHub OAuth Test Results
- **Initial New-User Flow:** **PASS**
  - Clicked **Continue with GitHub** -> navigated to real GitHub OAuth consent (**"Authorize DevVault Local Testing"**) -> redirected through `http://localhost:54321/auth/v1/callback` back to `http://127.0.0.1:3030/`.
  - Authenticated session established; first-time welcome onboarding appeared (`"Welcome, <name>"`, Step 1 of 2).
  - Selected **Dark** theme and **Modern** heading typeface -> Step 2 of 2 -> saved `https://react.dev` -> opened dashboard (`"Good afternoon, <name>. What have you found?"`, Dark theme active) -> confirmed `https://react.dev` (`React` / `REACT.DEV`) in **Library** (`1-1 OF 1 DISCOVERIES`).
- **Subsequent Fresh-Context Sign-In:** **PASS**
  - Signed out, cleared `localStorage`, reloaded `http://127.0.0.1:3030/`, clicked **Continue with GitHub** -> redirected back to `http://127.0.0.1:3030/`, signed in without welcome onboarding reappearing, and `https://react.dev` remained in Library.

## 3. Google OAuth Test Results
- **Google OAuth Flow:** **PASS** (existing-account identity reuse)
  - Clicked **Continue with Google** -> navigated to `https://accounts.google.com/v3/signin/accountchooser` -> completed account selection and consent -> redirected back to `http://127.0.0.1:3030/`.
  - Because the owner's Google and GitHub accounts share the same verified email, Supabase linked the `google` identity to the existing onboarded local OAuth test user (which already had `welcomed_at` set). Welcome onboarding stayed suppressed, and `https://react.dev` remained in Library.
- **Subsequent Fresh-Context Google Sign-In:** **PASS**
  - Signed out, cleared `localStorage`, reloaded `http://127.0.0.1:3030/`, clicked **Continue with Google** -> redirected back to `http://127.0.0.1:3030/` (`"Signed in with Google — DevVault index updated"`), welcome stayed suppressed, and `https://react.dev` remained in Library.
- **Standalone Brand-New Google-Only Account Welcome:** **NOT TESTED** separately (same verified email linked to the existing GitHub-onboarded account; new-user OAuth welcome path was exercised via GitHub above).

## 4. Identity, Profile & Isolation Integrity
- Local `auth.identities`: `github: 1`, `google: 1`, `email: 16`.
- Local OAuth test user:
  - `has_welcomed_at`: `t`
  - `profile_rows`: `1` (no duplicate profile)
  - `identities`: `2` (`github` and `google`)
  - `resource_rows`: `1` (`https://react.dev` only — isolated from Account A's `vercel/next.js` and Account B's empty library).

## 5. Security & Isolation Checks
- All four OAuth variables exist only in Git-ignored `.env` (`.gitignore:15:.env`).
- `supabase/config.jsonc` uses `env(...)` references only (no Client IDs or Secrets).
- Google `skip_nonce_check` remains `false`.
- No production Supabase project is linked (`supabase/.temp/project-ref` absent), no production endpoints or Vercel variables were modified, no migrations were added (`24` preserved), and no npm dependencies were added.
- No commits, pushes, PRs, merges, or deployments were performed.
