# DevVault — Production Operations Quick Reference

- **Production URL:** https://devvault-nine.vercel.app/
- **Supabase Project Ref:** `jjzwpydspnhpoxhckeko` (Region: Mumbai, `ap-south-1`)
- **Health Endpoint (Once WS1 is merged & deployed):** `GET https://devvault-nine.vercel.app/api/health` (`200` = `ok`, `503` = `degraded`, `Cache-Control: no-store`)

---

## Where to Inspect Operational State

| Area | Location |
| --- | --- |
| **Deployments & Runtime Logs** | Vercel Dashboard -> Project (`devvault`) -> **Deployments** / **Logs** |
| **Application Errors (Once WS2 configured)** | Sentry Dashboard -> DevVault project (filter by `environment: production` and `requestId`) |
| **Database Health & Backups** | Supabase Dashboard -> Project `jjzwpydspnhpoxhckeko` -> **Database -> Backups** & **Reports** |
| **Degraded Offline Storage (Once WS3 merged)** | Persistent `DegradedStorageBanner` (`data-testid="degraded-storage-banner"`) at top of app shell (`memory_fallback`, `quota_exceeded`, `recovery_pending`, `recovered`) |

---

## Full Runbooks

- [PRODUCTION_ENVIRONMENT_REFERENCE.md](./PRODUCTION_ENVIRONMENT_REFERENCE.md) — Complete env-var inventory & Vercel build/runtime rules
- [DEPLOYMENT_AND_ROLLBACK_RUNBOOK.md](./DEPLOYMENT_AND_ROLLBACK_RUNBOOK.md) — Pre-deploy checks, deployment, and Vercel rollback steps
- [SUPABASE_BACKUP_AND_RECOVERY_RUNBOOK.md](./SUPABASE_BACKUP_AND_RECOVERY_RUNBOOK.md) — Backup/PITR verification & controlled restore drill
- [INCIDENT_AND_SECURITY_RESPONSE_RUNBOOK.md](./INCIDENT_AND_SECURITY_RESPONSE_RUNBOOK.md) — Severity triage, outage/SSRF/RLS/secret-exposure playbooks
- [PRODUCTION_SMOKE_TEST_EVIDENCE_REGISTER.md](./PRODUCTION_SMOKE_TEST_EVIDENCE_REGISTER.md) — `SMK-01`–`SMK-11` status & evidence gaps

---

## Escalation Checklist

1. Classify severity (`SEV-1` outage/RLS/secret leak, `SEV-2` elevated `5xx`/auth/sync failure, `SEV-3` localized degradation).
2. If caused by a recent release, execute **Instant Rollback** in Vercel Dashboard -> Deployments.
3. If a secret/token was exposed, **rotate immediately** at the provider and redeploy Vercel (never paste secrets in issues or chat).
4. Record timeline, commit SHA, rollback deployment ID, and follow-up actions.
