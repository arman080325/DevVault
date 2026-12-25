# DevVault — Auth Onboarding V2 Phase 1.3 & 1.3.1: Local CSP & E2E Readiness Report

## 1. Environment & Local Deployment Details
- **Repository:** `arman080325/DevVault`
- **Worktree:** `D:\Projects\DevVault-auth-onboarding-v2`
- **Branch:** `feat/auth-onboarding-v2`
- **Local App URL:** `http://127.0.0.1:3030` (`next start -p 3030 -H 127.0.0.1`)
- **Local Supabase API:** `http://127.0.0.1:54321` (healthy)
- **Mailpit:** `http://127.0.0.1:54324` (healthy)
- **Local Supabase Studio:** `http://127.0.0.1:54323` (healthy)
- **Local `.env.local` Status:** Git-ignored (`.gitignore:16:.env*.local`); contains `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `DEVVAULT_LOCAL_SUPABASE_CSP=true`.

## 2. Phase 1.3.1 CSP Root Cause & Guarded Fix
### Root Cause
`buildContentSecurityPolicy` in `src/lib/security/headers.ts` set `connect-src` to `'self' https://*.supabase.co wss://*.supabase.co` (production) or `'self' https://*.supabase.co wss://*.supabase.co ws: wss:` (development), blocking browser `fetch` requests to `http://127.0.0.1:54321` during local Supabase testing.

### Exact Guard Conditions (`resolveLocalSupabaseConnectOrigin`)
The validated local Supabase origin is appended **only** to `connect-src` when ALL 8 conditions hold:
1. `DEVVAULT_LOCAL_SUPABASE_CSP === "true"`
2. `VERCEL !== "1"`
3. `VERCEL_ENV === undefined`
4. `NEXT_PUBLIC_SUPABASE_URL` parses as a valid URL
5. Protocol is `http:`
6. Hostname is `127.0.0.1` or `localhost`
7. Port is `54321`
8. No username, password, query string, or fragment (`?`, `#`, `@` rejected)

### CSP Before / After
- **Production / Preview / Flag Absent (unchanged):** `connect-src 'self' https://*.supabase.co wss://*.supabase.co` (no loopback origin).
- **Explicit Local Testing Only:** `connect-src 'self' https://*.supabase.co wss://*.supabase.co http://127.0.0.1:54321`.
- All other directives (`default-src`, `script-src`, `style-src`, `font-src`, `img-src`, `worker-src`, `manifest-src`, `object-src`, `base-uri`, `form-action`, `frame-ancestors`, `upgrade-insecure-requests`) remain unchanged.

## 3. Production & Preview Denial Verification (`scripts/verify-local-supabase-csp.js`)
- `13/13` scenarios **PASS** (exit `0`):
  - Flag absent -> no loopback origin added
  - Flag `"false"` -> no loopback origin added
  - Valid `http://127.0.0.1:54321` + flag + no Vercel env -> `http://127.0.0.1:54321` added
  - Valid `http://localhost:54321` + flag + no Vercel env -> `http://localhost:54321` added
  - Public HTTP hostname, arbitrary port, HTTPS URL, URL credentials, URL query, URL fragment, `VERCEL=1`, `VERCEL_ENV=production`, `VERCEL_ENV=preview` -> all **rejected** (`null`, unchanged production CSP).

## 4. Browser Connectivity & Automated Suite Results
- **Playwright Browser Connectivity (`127.0.0.1:3030`):** **PASS**
  - `POST http://127.0.0.1:54321/auth/v1/signup`: HTTP `200`
  - Production `supabase.co` requests: `0`
  - CSP `securitypolicyviolation` events: `0`
- `npx tsc --noEmit`: **PASS** (exit `0`)
- `npm run lint`: **PASS** (exit `0`, `No ESLint warnings or errors`)
- `npm run build`: **PASS** (exit `0`)
- `node scripts/verify-local-supabase-csp.js`: **PASS** (`13/13`, exit `0`)
- `node scripts/verify-phase-07-ws4.js`: **PASS** (`25/25`, exit `0`)
- `AUTH_QA_URL=http://127.0.0.1:3030 node scripts/verify-phase-02-1-auth.js`: **PASS** (`27/27`, exit `0`)

## 5. Remaining E2E Scope
- Full Phase 1.3 multi-account E2E (Account A Mailpit confirmation, Welcome theme/typeface persistence, first-link Library capture, Account B skip-to-vault & cross-account isolation, and live password recovery) is now unblocked and ready to execute.
- GitHub / Google OAuth remains **NOT TESTED** (providers not configured).
