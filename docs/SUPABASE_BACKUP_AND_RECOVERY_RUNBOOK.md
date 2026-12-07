# DevVault — Supabase Backup, PITR & Recovery Runbook (`OPS-08`)

**Supabase Project Ref:** `jjzwpydspnhpoxhckeko`  
**Region:** Mumbai (`ap-south-1`)  
**Scope:** PostgreSQL database, Supabase Auth, Storage (`avatars`), and schema migrations  

> [!IMPORTANT]
> **Current Verification Status:** Subscription tier, automated daily backup retention, and Point-in-Time Recovery (PITR) status on `jjzwpydspnhpoxhckeko` are **OWNER VERIFICATION REQUIRED**. Do not assume PITR is enabled or backups are restorable without verifying in the Supabase Dashboard and running a non-production restore drill.

---

## 1. Data Assets Requiring Protection

| Asset | Scope | Notes |
| --- | --- | --- |
| **PostgreSQL Relational Data** | `resources`, `collections`, `collection_resources`, `tags`, `resource_tags`, `saved_searches`, `activity_events`, `profiles` | Protected by RLS (`auth.uid() = user_id`) |
| **Supabase Auth** | `auth.users`, identities, session metadata | Managed within Supabase PostgreSQL `auth` schema |
| **Supabase Storage** | `avatars` bucket (`jpeg`/`png`/`webp`, 5 MB max) | Stored in object storage; DB `profiles.avatar_path` references objects |
| **Schema & Migrations** | `supabase/migrations/*.sql` (17 migrations in Git) | Version-controlled in repository |

---

## 2. Backup & PITR Concepts

- **Scheduled Backups:** Periodic full logical/physical snapshots taken by Supabase on a schedule determined by the project's billing plan. Recovery Point Objective (RPO) equals the interval since the last completed snapshot.
- **Point-in-Time Recovery (PITR):** Continuous Write-Ahead Log (WAL) archiving allowing restoration to a specific second within the retention window (**requires Pro/Team/Enterprise + PITR add-on** — *OWNER VERIFICATION REQUIRED*).

---

## 3. Read-Only Owner Verification Checklist

1. **Inspect Subscription & Backup Retention (`OWNER VERIFICATION REQUIRED`):**
   - Open **Supabase Dashboard -> Project `jjzwpydspnhpoxhckeko` -> Settings -> Billing / Add-ons**.
   - Record current plan tier and whether PITR add-on is active.
2. **Inspect Available Backups & PITR Window (`OWNER VERIFICATION REQUIRED`):**
   - Open **Supabase Dashboard -> Database -> Backups**.
   - Confirm whether **Scheduled Backups** or **Point in Time** is enabled.
   - Record the **latest available recovery point** (timestamp) and retention window.
3. **Verify Schema Alignment (Read-Only):**
   - Confirm all 17 migrations in `supabase/migrations/` match the live schema (`supabase_migrations.schema_migrations`).

---

## 4. Controlled Restore Drill Procedure (Separate Recovery Environment)

> [!CAUTION]
> **Never restore directly over production** without first validating data integrity in a separate staging/recovery project or branch.

1. **Provision Separate Recovery Target:**
   - Create a separate temporary Supabase project or use Supabase's restore-to-new-project workflow (**do not** overwrite `jjzwpydspnhpoxhckeko`).
2. **Restore Backup / PITR Timestamp:**
   - Select the target backup snapshot or PITR timestamp in **Database -> Backups** and restore into the **separate recovery project**.
3. **Validate Restored Data (Read-Only SQL Checks on Recovery Target):**
   - Verify row counts across `profiles`, `resources`, `collections`, `tags`, and `activity_events`.
   - Verify RLS policies, `create_resource_atomic`, `search_user_resources`, and `uq_tags_user_lower_name` exist and are intact.
   - Spot-check `auth.users` count and `profiles.avatar_path` consistency.
4. **Plan Cutover Safely (If Recovering Production):**
   - Place application in maintenance mode / pause writes if needed.
   - Either export/reconcile affected rows into production or update Vercel `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` to point to the promoted recovery project and redeploy (since `NEXT_PUBLIC_*` values are inlined at build time).
5. **Resume Operations:**
   - Verify `/api/health`, authentication login, resource read/write, and `avatars` loading.
   - Document actual RPO (data loss window) and RTO (total recovery time) observed during the drill.
