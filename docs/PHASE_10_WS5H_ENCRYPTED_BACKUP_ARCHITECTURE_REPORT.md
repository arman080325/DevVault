# DevVault Phase 10 — WS5-H: Encrypted Off-Site Backup Architecture & Automation Design

**Date:** 2026-12-10  
**Workstream:** Phase 10 — WS5-H (Encrypted Off-Site Backup Architecture & Automation Design)  
**Mode:** Design & Implementation Planning Only (no live DB connections, no production exports, no buckets/credentials/workflows created)  
**Production Reference:** `DevVault` (`jjzwpydspnhpoxhckeko`, `ap-south-1`, Supabase Free tier)  
**Recovery Reference:** `DevVault-Recovery-Drill` (`zsjrkwcdyxtbnbbkeleo`, `ap-south-1`, Supabase Free tier)  
**Baseline Commit:** `d0a98a1ba1e641eddc450b0381053c5e961804e0` (`origin/main`)  
**Documentation Branch:** `docs/phase-10-ws5h-backup-architecture`

---

## 1. Executive Summary & Recommended Architecture

Because DevVault remains on **Supabase Free tier (`tier_free`)**, Supabase provides **no automated daily database backups, no Point-in-Time Recovery (PITR), and no automated Storage binary backups**. To close this gap without paid Supabase upgrades, this design establishes an **automated, client-side encrypted off-site backup pipeline**:

- **PostgreSQL Logical Export:** Multi-part `supabase db dump` / `pg_dump` export capturing custom roles, `public` schema/functions/RLS, `public` data, and `auth.users` / `auth.identities` (excluding Supabase-managed internal runtime schemas).
- **Separate Storage Binary Sync:** Authenticated Storage API export of the `avatars` bucket preserving exact `<user-id>/<filename>` paths, MIME types, and per-object SHA-256 checksums.
- **Client-Side Encryption (`age`):** All sensitive artifacts are encrypted locally before upload using an asymmetric `age` public key (`AGE_PUBLIC_KEY`); the private decryption key (`AGE_SECRET_KEY`) is **never** stored in CI, Git, or the off-site bucket.
- **Off-Site Destination (Recommended: Cloudflare R2):** S3-compatible object storage with 10 GB/month free storage, `$0` egress fees, lifecycle retention rules, and separate write-only/prefix-scoped credentials.
- **Integrity & Freshness:** Deterministic `manifest.json` + SHA-256 checksums written atomically as the final step, paired with backup freshness alerting.

---

## 2. Backup Architecture Components

### 2.1 PostgreSQL Backup Scope & Auth Dependencies

A default `supabase db dump` exports only `public` schema DDL and excludes row data, `auth`, `storage`, and roles. The backup pipeline must therefore execute explicit, scoped exports:

| Component | Command / Method | Included | Excluded / Notes |
| --- | --- | --- | --- |
| **Roles & Grants** | `supabase db dump --role-only` | Non-system application role grants | Filter out Supabase-managed superuser/internal roles before replay. |
| **Application Schema** | `supabase db dump -s public` + Git `supabase/migrations/` | `public` tables, indexes (`uq_tags_user_lower_name`), triggers, RLS policies, `create_resource_atomic`, `search_user_resources`, `handle_new_user` | Clean-room restore uses the verified 11-step migration sequence (`20261118000000`, `009`, `007`, `008`, `010`, `20261122000000`..`20261201010000`). |
| **Application Data (`public`)** | `supabase db dump --data-only --use-copy -s public` | `profiles`, `collections`, `resources`, `tags`, `resource_tags`, `collection_resources`, `saved_searches`, `activity_events` | Restored in FK dependency order after `auth.users`. |
| **Auth Dependencies** | `pg_dump --data-only -t auth.users -t auth.identities` | `auth.users` and `auth.identities` rows required to satisfy `public.profiles(id) REFERENCES auth.users(id)` | **Never** blindly dump/restore entire `auth`, `storage`, `realtime`, `pgsodium`, or `supabase_functions` internal runtime schemas. |
| **Storage Metadata** | `20261122000000` migration + `pg_dump --data-only -t storage.buckets -t storage.objects` | Bucket config (`avatars`) and object path/MIME metadata | Metadata only; **does not** contain image binaries. |

**Critical Dependency Chain:**  
`auth.users` → (`on_auth_user_created` → `public.handle_new_user()`) → `public.profiles` → `collections`, `resources`, `tags`, `saved_searches`, `activity_events` → `collection_resources`, `resource_tags`.  
During a data-only restore where `auth.users` and `public.profiles` are both restored, `on_auth_user_created` must not duplicate existing `profiles` rows (either restore `auth.users` with `session_replication_role = replica` in a controlled transaction or use `ON CONFLICT (id) DO NOTHING` / pre-existing profile reconciliation).

**Migration History Reconciliation:**  
Production `jjzwpydspnhpoxhckeko` currently has `supabase_migrations.schema_migrations = []` because migrations were applied via Dashboard SQL Editor. Reconciling via `supabase migration repair` is documented as a separate future owner-approved task.

### 2.2 Storage Binary Backup (`avatars` Bucket)

- **Export Process:** Enumerate objects in `avatars` via Supabase Storage API, download each binary, preserve exact `<user-id>/<filename>` object path, `Content-Type` (`image/jpeg`, `image/png`, `image/webp`), and byte size.
- **Verification:** Compute SHA-256 for every downloaded binary and compare total count, paths, and byte sizes against `storage.objects` and `public.profiles.avatar_path` to detect missing, orphaned, duplicate, or corrupted objects.
- **Restore Consistency:** Re-upload binaries to `<user-id>/<filename>` with original `contentType` after `auth.users`, `public.profiles`, and `20261122000000` bucket/policies are restored.

### 2.3 Encryption & Key Management (`age` Recommended)

**Evaluation (`age` vs. GPG):**  
`age` is recommended over GPG because it uses modern asymmetric X25519 encryption, requires no GPG keyring/pinentry daemon in automated runners, and cleanly separates encryption (`AGE_PUBLIC_KEY`, safe for CI) from decryption (`AGE_SECRET_KEY`, offline).

- **Pre-Upload Encryption:** Archive and encrypt database dumps and `storage/avatars/` locally using `age -r "$AGE_PUBLIC_KEY"` before any network upload to off-site storage.
- **Key Separation:** Store `AGE_PUBLIC_KEY` in the backup runner environment; store `AGE_SECRET_KEY` offline in the owner's password manager / hardware-backed vault (never in Git, CI secrets, or the R2 bucket).
- **Key Rotation & Testing:** Rotate by generating a new `age-keygen` pair, updating `AGE_PUBLIC_KEY` in the runner, and retaining the previous `AGE_SECRET_KEY` until older backups age out of retention. Test decryption exclusively on synthetic artifacts (e.g., `DevVault-Recovery-Drill` exports), never production data in CI.

### 2.4 Off-Site Destination Comparison

| Criterion | **Cloudflare R2 (Recommended)** | **Backblaze B2** | **AWS S3** |
| --- | --- | --- | --- |
| **Free Allowance** | 10 GB/mo storage; 1M Class A + 10M Class B ops/mo | 10 GB storage free | 12-month Free Tier only (5 GB), then paid |
| **Egress Cost** | **`$0` (zero egress fees)** | Free up to 3x stored data via Cloudflare/partner, else ~$0.01/GB | ~$0.09/GB after 100 GB/mo |
| **Encryption & IAM** | SSE at rest + scoped R2 API tokens (bucket/prefix-scoped) | SSE + Application Keys (bucket/prefix-scoped) | SSE-S3/KMS + granular IAM |
| **Versioning / Retention** | Object lifecycle expiration rules; bucket-level retention | Object Lock (Governance/Compliance) + lifecycle | S3 Versioning + Object Lock + lifecycle |
| **API Compatibility** | S3-compatible (`aws s3`, `rclone`) | S3-compatible + native B2 | Native S3 |
| **Operational Complexity** | Low (single Cloudflare dashboard, predictable `$0` bill) | Low–Medium | Medium–High (IAM + billing alerts) |

**Recommendation:** **Cloudflare R2** — best combination of permanent 10 GB free storage, `$0` egress during restore drills, S3 API compatibility, and simple token scoping. *(Note: R2 lacks S3-style WORM Object Lock compliance mode; mitigate accidental/malicious deletion via separate write-only backup tokens and a non-destructive retention cleanup job.)*

### 2.5 Scheduling, Automation & Proposed Retention

- **Automation Evaluation:**
  - **GitHub Actions Scheduled Workflow (Recommended):** Zero server maintenance, 2,000 free minutes/month on private/public repos, native failure notifications, and `workflow_dispatch` for manual runs. Uses `AGE_PUBLIC_KEY` + write-only R2 token; **never** holds `AGE_SECRET_KEY`.
  - **Separately Managed Runner / VPS:** Viable alternative if full network isolation or longer runtimes are needed, but adds OS patching and uptime maintenance.
- **Proposed Retention Policy (Requires Owner Approval — Not Implemented):**
  - **Daily:** `14 days`
  - **Weekly:** `8 weeks`
  - **Monthly:** `12 months`
- **Freshness Monitoring:** Alert on missed scheduled runs (GitHub Actions failure notification + optional dead-man's-switch ping to uptime monitor).

---

## 3. Versioned Backup Artifact Structure

```text
devvault-backups/YYYY/MM/DD/<backup-id>/
├── database/
│   ├── roles.sql.age
│   ├── public_schema.sql.age
│   ├── public_data.sql.age
│   ├── auth_users_identities.sql.age
│   └── storage_metadata.sql.age
├── storage/
│   └── avatars.tar.age              # Preserves <user-id>/<filename> + MIME manifest
├── metadata/
│   └── migrations_list.json
├── checksums/
│   └── SHA256SUMS.txt               # Computed over encrypted .age artifacts
├── manifest.json                    # Written atomically last as completion marker
└── RESTORE.md                       # Step-by-step clean-room restore instructions
```

**`manifest.json` Required Fields (No secrets, JWTs, DB passwords, or PII):**
`backupId`, `timestampUtc`, `timezone`, `sourceProjectRef` (`jjzwpydspnhpoxhckeko`), `schemaVersion`, `migrationHead`, `includedComponents`, `storageObjectCount`, `artifactSizesBytes`, `sha256Checksums`, `encryptionFormat` (`age-v1`), `toolVersions` (`supabaseCli`, `pgDump`, `age`), and `completionStatus` (`COMPLETE`).

---

## 4. Clean-Room Restore Design (11 Steps)

1. **Provision** a fresh isolated Supabase project (`ap-south-1`).
2. **Apply** the corrected 11-step migration sequence (`20261118000000`, `009`, `007`, `008`, `010`, `20261122000000`..`20261201010000`). *(Automated)*
3. **Decrypt** `auth_users_identities.sql.age` offline using owner-held `AGE_SECRET_KEY` and restore `auth.users` & `auth.identities`. *(Requires Owner Key)*
4. **Restore** `public_data.sql.age` in FK dependency order (`profiles` → `collections` → `resources` → `tags` → `resource_tags` → `collection_resources` → `saved_searches` → `activity_events`). *(Owner Key + Script)*
5. **Verify** `avatars` bucket configuration (`public=true`, 5 MB, `jpeg`/`png`/`webp`) and `storage.objects` RLS policies. *(Automated Check)*
6. **Restore** `avatars.tar.age` binaries via Storage API preserving `<user-id>/<filename>` and `Content-Type`. *(Owner Key + Script)*
7. **Reconcile** `public.profiles.avatar_path` against `storage.objects` and verify zero missing objects. *(Automated Check)*
8. **Configure Dashboard-Only Settings Manually:** OAuth client IDs/secrets, SMTP, Site URL / Redirect URLs, and Vercel `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` redeploy. *(Manual Owner Action — Cannot Be Automated)*
9. **Verify** RLS, RPC grants (`create_resource_atomic`, `search_user_resources`), `on_auth_user_created` trigger, and Storage ownership. *(Automated + Owner Session Check)*
10. **Run** application smoke tests (`/api/health`, login, resource CRUD, avatar load). *(Manual / Playwright)*
11. **Record** measured RPO and RTO in the drill log.

---

## 5. Security Threat Model & Mitigations

| Threat | Mitigation |
| --- | --- |
| **Backup storage / R2 token compromise** | All payloads are `age`-encrypted before upload; `AGE_SECRET_KEY` never leaves owner's offline vault. |
| **Backup credential compromise (DB password)** | Use dedicated read-only PostgreSQL backup role where possible; store in encrypted CI secret; never log connection strings. |
| **Encryption key loss (`AGE_SECRET_KEY`)** | Store `AGE_SECRET_KEY` in two independent offline locations (password manager + encrypted physical backup). |
| **Partial uploads / interrupted DB exports** | Run `pg_dump` with `set -e` / `pipefail`; write `manifest.json` (`COMPLETE`) only after all uploads & SHA-256 checks pass. |
| **Storage object omissions / corrupted artifacts** | Cross-check exported file count against `storage.objects`; verify `SHA256SUMS.txt` after download. |
| **Accidental deletion / malicious retention cleanup** | Separate **write-only** daily backup R2 token from **retention-cleanup** token; require manual review before purging monthly archives. |
| **Failed scheduled jobs** | Alert via GitHub Actions notifications + dead-man's-switch monitor if > 26h without a `COMPLETE` manifest. |
| **Incorrect source project selection** | Assert `PROJECT_REF == jjzwpydspnhpoxhckeko` (or explicit drill target) at script start. |

---

## 6. Cost Assessment (Monthly Estimate)

| Item | Free Allowance | Estimated Usage (DevVault Current Scale) | Estimated Monthly Cost |
| --- | --- | --- | --- |
| **Database backup storage (R2)** | 10 GB/mo | < 50 MB across 14 daily + 8 weekly + 12 monthly compressed `.age` dumps | **$0.00** |
| **Avatar binary storage (R2)** | Shared in 10 GB/mo | < 500 MB (5 MB/avatar limit) | **$0.00** |
| **API requests (R2 Class A/B)** | 1M Class A + 10M Class B/mo | < 5,000 requests/mo | **$0.00** |
| **Egress (R2)** | Unlimited `$0` egress | $0 even during full restore drills | **$0.00** |
| **GitHub Actions runner** | 2,000 min/mo (Free) | ~60–90 min/mo (2–3 min/day) | **$0.00** |
| **Monitoring / Alerts** | GitHub email + free uptime tier | 1 freshness check | **$0.00** |
| **Total Estimated Cost** | — | — | **$0.00 / month** *(within Free allowances)* |

*Assumptions:* Total retained compressed DB + `avatars` backup footprint stays under 10 GB/month and daily workflow runtime stays under 2,000 min/month. Growth beyond 10 GB incurs R2 storage at ~$0.015/GB-month (`$0` egress).

---

## 7. Implementation Stages & Owner Approval Gates

No production workflow, bucket, credential, or secret is created in WS5-H. Future implementation is divided into separately authorized workstreams:

1. **WS5-I — Off-Site Bucket & Key Provisioning (Owner Action + Approval Gate):** Owner provisions Cloudflare R2 bucket, scoped API tokens, and offline `age` keypair.
2. **WS5-J — Backup & Restore Script Implementation + Dry-Run on `DevVault-Recovery-Drill` (Authorized Workstream):** Implement backup/verify/restore scripts in repo and test end-to-end against `zsjrkwcdyxtbnbbkeleo` using synthetic data and `age` decryption test.
3. **WS5-K — Production Backup Enablement & Freshness Alerting (Explicit Owner Authorization Required):** Configure production DB/Storage secrets in GitHub Actions, enable daily schedule, and verify first encrypted production backup + freshness alert.
4. **WS5-L — Production Migration History Repair (Optional, Separate Approval):** Reconcile `supabase_migrations.schema_migrations` on `jjzwpydspnhpoxhckeko`.

---

## 8. Execution Boundaries Confirmation

- Zero connections were made to `jjzwpydspnhpoxhckeko` or `zsjrkwcdyxtbnbbkeleo` databases.
- Zero production data, credentials, or Storage objects were accessed, exported, or modified.
- Zero off-site buckets, API tokens, GitHub Actions secrets, or scheduled workflows were created or enabled.
- `DevVault-Recovery-Drill` (`zsjrkwcdyxtbnbbkeleo`) remains retained.
