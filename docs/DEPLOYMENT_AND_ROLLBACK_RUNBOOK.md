# DevVault — Deployment & Rollback Runbook (`OPS-10`)

**Repository:** `arman080325/DevVault`  
**Production URL:** `https://devvault-nine.vercel.app/`  
**Supabase Project:** `jjzwpydspnhpoxhckeko` (`ap-south-1`, Mumbai)  

---

## 1. Pre-Deployment Checklist

1. **Branch & PR Readiness (Repository-Documented):**
   - Changes reside on a feature branch branched from `origin/main`.
   - Local quality gates pass:
     ```bash
     npm run type-check
     npm run lint
     npm run build
     ```
   - Applicable deterministic verification suites (`scripts/verify-phase-*.js`) pass with `0` failures.
2. **CI Quality Gates (Pending WS1 Merge / Owner GitHub Settings):**
   - Once WS1 (`.github/workflows/ci.yml`) is merged, confirm the `quality-gates` GitHub Actions workflow is green on the PR.
   - *Owner Configuration Required:* Verify GitHub Branch Protection on `main` requires PR reviews and the `quality-gates` check.
3. **Environment Variable Check (Owner Vercel Confirmation Required):**
   - Confirm `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are set for **Production** (and **Preview** if testing PRs) *before* triggering build.
   - Confirm `ALLOW_DEV_METADATA_TEST_AUTH` is unset or `false`.
4. **Supabase Migration Review & Authorization (If PR Includes SQL Changes):**
   - Inspect new files under `supabase/migrations/`.
   - Run read-only preflight checks (e.g., duplicate-row checks) before applying migrations.
   - Obtain explicit owner sign-off and confirm a recent backup/snapshot exists before applying any migration to `jjzwpydspnhpoxhckeko`.
   - Apply migrations **before** deploying application code that depends on new RPC signatures or columns.

---

## 2. Production Deployment Procedure

- **Standard Flow (Vercel Git Integration — Owner Confirmed):**
  1. Merge the reviewed PR into `main` (never force-push `main`).
  2. Vercel automatically builds and deploys `main` to `https://devvault-nine.vercel.app/` *(Owner Verification Required: confirm Vercel Production Branch is `main` in Project Settings -> Git)*.
  3. Monitor build logs in **Vercel Dashboard -> Deployments** until status is **Ready**.
- **Optional CLI Flow (Requires Vercel CLI Auth & Production Access):**
  ```bash
  vercel --prod
  ```

---

## 3. Post-Deployment Verification (Requires Production Access)

1. **Health Endpoint (Once WS1 is Merged & Deployed):**
   ```bash
   curl -i https://devvault-nine.vercel.app/api/health
   ```
   Expected: HTTP `200`, `Cache-Control: no-store`, body `"status": "ok"`, `"configuration": "ok"`.
2. **Security Headers (Once WS1 is Merged & Deployed):**
   ```bash
   curl -I https://devvault-nine.vercel.app/
   ```
   Verify `Content-Security-Policy`, `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, and `Permissions-Policy`.
3. **Application Smoke Checks:**
   - Sign in with dedicated Test Account A.
   - Capture a URL via Quick Capture (`/api/metadata/extract` returns `200`).
   - Verify Library search, offline indicator, and zero console/CSP errors in browser DevTools.

---

## 4. Rollback Decision Criteria

Initiate an immediate rollback if any of the following occur after deployment:
- `GET /api/health` returns `503` or `5xx` (once deployed).
- Elevated `5xx` errors on `/api/metadata/extract` or SSR routes.
- Authentication/login flow broken for valid users.
- Client-side JavaScript crash or CSP blocking Supabase Auth/Storage/PWA Service Worker.
- Data integrity or cross-account isolation regression detected.

> **Important:** A Vercel deployment rollback reverts **application code only**. It does **not** automatically revert Supabase SQL migrations. If a breaking migration was applied, follow [SUPABASE_BACKUP_AND_RECOVERY_RUNBOOK.md](./SUPABASE_BACKUP_AND_RECOVERY_RUNBOOK.md) or apply a forward-fix migration.

---

## 5. Vercel Rollback Procedure

### Option A — Vercel Dashboard (Fastest, Recommended)
1. Open **Vercel Dashboard -> Project (`devvault`) -> Deployments**.
2. Locate the last known-good **Production** deployment prior to the incident.
3. Click the `...` menu on that deployment and select **Instant Rollback** (or **Promote to Production**).
4. Confirm the rollback and wait for status to return to **Ready**.

### Option B — Vercel CLI (Requires Production Access)
1. List recent production deployments:
   ```bash
   vercel ls --prod
   ```
2. Roll back to a specific deployment URL or ID:
   ```bash
   vercel rollback <deployment-url-or-id>
   ```

---

## 6. Post-Rollback Verification & Incident Recording

1. Re-run health check (`GET /api/health`), unauthenticated metadata check (`SMK-01`), and browser login + capture check.
2. Verify `NEXT_PUBLIC_SUPABASE_*` env vars were not accidentally modified.
3. Record timeline, culprit commit SHA, rollback deployment ID, user impact, and follow-up actions in an incident note (never include tokens, cookies, or secrets).
