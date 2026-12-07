# DevVault — Incident & Security Response Runbook (`OPS-10`)

**Repository:** `arman080325/DevVault`  
**Production URL:** `https://devvault-nine.vercel.app/`  
**Supabase Project:** `jjzwpydspnhpoxhckeko` (`ap-south-1`)  

> [!NOTE]
> Automated external alerting (Sentry / Better Stack) is **not active** until Phase 09 WS1 & WS2 are merged and owner credentials are configured. Until then, detection relies on Vercel Runtime Logs, Supabase Logs, and user/operator reports.

---

## 1. Severity Classification

| Severity | Definition | Target Response |
| --- | --- | --- |
| **SEV-1 (Critical)** | Complete production outage, cross-account data/RLS breach, or exposed production secret/token | Immediate (< 15 min) |
| **SEV-2 (High)** | Elevated `5xx` errors, broken auth, metadata API outage, or widespread offline sync failure | < 1 hour |
| **SEV-3 (Medium)** | Single-provider metadata degradation, localized browser quota issue, or non-blocking UI error | Next business day |

---

## 2. Incident Playbooks

### A. Production Outage / Elevated `5xx` Errors
- **Detection:** Vercel Runtime Logs showing `500`/`502`/`504`, `/api/health` returning `503` (once WS1 deployed), or Sentry `server.request.unhandled_error` (once WS2 configured).
- **Severity:** SEV-1 (outage) / SEV-2 (partial `5xx`).
- **Containment:** Check Vercel status & recent deployments. If caused by a recent release, execute **Instant Rollback** ([DEPLOYMENT_AND_ROLLBACK_RUNBOOK.md](./DEPLOYMENT_AND_ROLLBACK_RUNBOOK.md)).
- **Investigation:** Inspect Vercel Function Logs for `/api/metadata/extract` and SSR routes; correlate via `X-Request-Id` (once WS2 merged).
- **Recovery & Post-Incident:** Confirm `/api/health` returns `200` and smoke-test login + capture; document root cause.

### B. Supabase Connectivity or Authentication Failure
- **Detection:** Browser console / Supabase Auth errors, `503 AUTH_NOT_CONFIGURED`, or `fetchResources` falling back to local cache.
- **Severity:** SEV-1 / SEV-2.
- **Containment:** Check Supabase Project `jjzwpydspnhpoxhckeko` health in Supabase Dashboard and `status.supabase.com`.
- **Investigation:** Verify `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` in Vercel Production env; remember changes to `NEXT_PUBLIC_*` require a **rebuild/redeploy**. Check Auth redirect URLs (`NEXT_PUBLIC_SITE_URL`).
- **Recovery:** Redeploy if env vars changed, or wait for Supabase region recovery while users continue working via offline queue.

### C. Metadata Extraction Abuse or SSRF Concern
- **Detection:** Unusual spike in `429 RATE_LIMIT_EXCEEDED`, `400 SSRF_DETECTED`, or upstream `TIMEOUT` logs on `POST /api/metadata/extract`.
- **Severity:** SEV-2 (or SEV-1 if active bypass suspected).
- **Containment:** Verify `ALLOW_DEV_METADATA_TEST_AUTH` is unset/false. Remember `metadataRateLimiter` is **process-local** per serverless instance (`30 req / 60s`); if abuse spans instances, enable Vercel Firewall / WAF rate limiting at edge.
- **Investigation:** Review `src/lib/metadata/url-validator.ts` and `safe-fetch.ts` logs (without logging user tokens).
- **Recovery:** Tighten WAF rules or patch SSRF validator and deploy.

### D. RLS or Cross-Account Data Isolation Incident
- **Detection:** Any report of a user viewing, modifying, or deleting another user's resources, collections, tags, or activity events.
- **Severity:** **SEV-1 (Critical)**.
- **Containment:** Immediately disable affected endpoint or pause project in Supabase Dashboard if active cross-tenant leakage is confirmed.
- **Investigation:** Audit `public.*` RLS policies, `create_resource_atomic` / `search_user_resources` (`SECURITY INVOKER`), and `partitionedStorage` key scoping (`devvault-cache-${userId}-*`).
- **Evidence Preservation & Recovery:** Preserve sanitized DB audit logs (no PII/JWTs), deploy fix + migration, and verify with `SMK-09`–`SMK-11`.

### E. Suspected Secret or Token Exposure
- **Detection:** Secret committed to Git, logged in console/telemetry, or leaked in error output.
- **Severity:** **SEV-1 (Critical)**.
- **Immediate Containment:**
  1. **Never paste the exposed credential** into Git issues, PRs, or chat.
  2. Rotate or revoke the affected credential immediately at the provider:
     - `GITHUB_TOKEN` -> GitHub Settings -> Developer settings
     - `YOUTUBE_API_KEY` -> Google Cloud Console
     - `META_APP_TOKEN` / `INSTAGRAM_APP_SECRET` -> Meta Developer Portal
     - `SENTRY_AUTH_TOKEN` -> Sentry Auth Tokens
     - Supabase keys -> Supabase Dashboard -> Settings -> API
  3. Update the rotated value in Vercel Environment Variables and trigger a **fresh production deployment**.
  4. Review recent deployments and access logs; verify the old credential is no longer accepted.

### F. PWA / Offline Queue Data Loss & Browser Storage Quota Failures
- **Detection:** User reports missing offline items or persistent `DegradedStorageBanner` (`memory_fallback` / `quota_exceeded`, once WS3 merged).
- **Severity:** SEV-3 (single user) / SEV-2 (widespread regression).
- **Containment & User Guidance:** Instruct affected user **not** to close the tab while in `memory_fallback`, free browser storage if `quota_exceeded`, use **Export Vault** (`Settings`) if needed, and click **Retry recovery**.
- **Investigation:** Check Service Worker registration (`public/sw.js`) and `offlineQueueDB` promotion logs.

### G. Sentry Event Flood or Telemetry Outage (Once WS2 Configured)
- **Detection:** Sudden spike in Sentry quota consumption or missing error events.
- **Severity:** SEV-3.
- **Containment:** Lower `tracesSampleRate` or temporarily unset `NEXT_PUBLIC_SENTRY_DSN` / `SENTRY_DSN` in Vercel and redeploy (Sentry integration fails safely to no-op when DSN is absent).
- **Investigation:** Verify `classifyOperationalError()` is not classifying expected `4xx` user errors as unexpected exceptions.
