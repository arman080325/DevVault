# DevVault Production Migration History Reconciliation

- **Production Supabase Project:** `jjzwpydspnhpoxhckeko` (`ap-south-1`, PostgreSQL `17.12`, `ACTIVE_HEALTHY`)
- **Inspection Mode:** Strictly read-only (`list_migrations` + `execute_sql` catalog introspection; zero DDL/DML executed)
- **Repository Branch:** `feat/admin-console-v2` (27 total migration files: 24 on `main`, 3 added in PR #49)

---

## 1. Recorded Production Migration History (7 Entries)

Read-only inspection of `supabase_migrations.schema_migrations` returned 7 recorded versions, all applied via Supabase MCP (`apply_migration`), which records server-side apply timestamps rather than repository filename prefixes:

| Recorded Production Version | Recorded Name | Mapped Repository Migration File | Status |
| :--- | :--- | :--- | :--- |
| `20261217144059` | `20261217000000_create_user_roles` | `20261217000000_create_user_roles.sql` | **Recorded under different version** |
| `20261217144102` | `20261217010000_create_beta_testers` | `20261217010000_create_beta_testers.sql` | **Recorded under different version** |
| `20261217203939` | `create_beta_feedback_schema` | `20261217020000_create_beta_feedback_schema.sql` | **Recorded under different version** |
| `20261217203947` | `create_feedback_attachments_bucket` | `20261217152703_create_feedback_attachments_bucket.sql` | **Recorded under different version** |
| `20261224120652` | `create_admin_console_foundation` | `20261223000000_create_admin_console_foundation.sql` | **Recorded under different version** |
| `20261224120737` | `create_admin_operations` | `20261223010000_create_admin_operations.sql` | **Recorded under different version** |
| `20261225091326` | `20261225000000_add_beta_feedback_reply_idempotency` | `20261225000000_add_beta_feedback_reply_idempotency.sql` | **Recorded under different version** |

---

## 2. Pre-Tracking Core Migrations (`001`–`010`, `20261118`–`20261201`)

Live catalog introspection (`pg_tables`, `pg_proc`, `pg_indexes`, `storage.buckets`) confirms the schema objects from these 17 earlier migrations **already exist in production** even though they are not listed in `supabase_migrations.schema_migrations`:

- **Confirmed already applied (untracked in `schema_migrations`):**
  - Tables (all `rowsecurity = true`): `profiles`, `resources`, `collections`, `collection_resources`, `tags`, `resource_tags`, `activity_events`, `saved_searches`.
  - Functions: `create_resource_atomic`, `search_user_resources`, `handle_new_user`, `handle_updated_at`.
  - Indexes & buckets: `idx_resources_created_at`, `uq_user_normalized_url`, `idx_resources_search_vector`, `avatars` (`public: true`), `feedback-attachments` (`public: false`).
  - Admin/Beta objects from the 7 recorded migrations: `user_roles`, `beta_testers`, `beta_feedback`, `beta_feedback_attachments`, `beta_feedback_replies`, `admin_audit_log`, `announcements`, `feature_flags`, `incidents`, `incident_updates`, `release_checks`, `app_settings`, `revoke_admin_role_safe`, `idx_beta_feedback_replies_idempotency`.

---

## 3. Confirmed Missing in Production (PR #49 Migrations)

Catalog introspection confirms the following PR #49 objects do **not** exist in production yet:

1. **`20261227000000_create_admin_history_rpc.sql`** — `public.admin_history(integer)` and `idx_resources_created_at_global`. (**Confirmed missing**)
2. **`20261227010000_create_admin_stage3_telemetry.sql`** — `public.email_events`, `public.page_vitals`, `public.service_checks`, their 4 indexes, and `public.prune_admin_telemetry(integer)`. (**Confirmed missing**)
3. **`20261229000000_create_admin_remediation_rpcs.sql`** — `public.beta_feedback_status_history`, baseline seeding of existing `beta_feedback` rows at `admin_feedback_history_coverage.startedAt`, `public.record_beta_feedback_status_transition()` trigger, `public.save_admin_plan_limits(...)`, and updated `public.admin_history(integer)` (verified locally against PostgreSQL 17.12). (**Confirmed missing in production**)

---

## 4. Production Index Locking Analysis (`idx_resources_created_at_global`)

- `20261227000000_create_admin_history_rpc.sql` includes `CREATE INDEX IF NOT EXISTS idx_resources_created_at_global ON public.resources (created_at DESC);`.
- `CREATE INDEX CONCURRENTLY` **cannot** run inside a PostgreSQL transaction block (`SQLSTATE 25001`), and Supabase's migration runner wraps each migration file in `BEGIN ... COMMIT`.
- **Safe release strategy:** Before applying `20261227000000`, an operator can run `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_resources_created_at_global ON public.resources (created_at DESC);` directly in a non-transactional `psql` / SQL Editor session so it builds without blocking writes; `20261227000000`'s `CREATE INDEX IF NOT EXISTS` then becomes an instant no-op.

---

## 5. Safe Operator Reconciliation Procedure (Post-Approval)

1. **Do NOT run `supabase db push` directly** against production while the 24 existing `main` migrations are untracked/mismatched in `schema_migrations` — `supabase db push` would attempt to re-run `001`–`20261225000000` and fail or conflict.
2. **Verify backup & isolated restore** (R2 snapshot `backups/2026-12-27/2026-12-27.7z` already verified; see release plan).
3. **Create index concurrently (optional zero-lock step):** Run `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_resources_created_at_global ON public.resources (created_at DESC);` outside a transaction.
4. **Apply the 3 new PR #49 migrations strictly in order** via Supabase MCP `apply_migration` or controlled SQL execution:
   1. `20261227000000_create_admin_history_rpc`
   2. `20261227010000_create_admin_stage3_telemetry`
   3. `20261229000000_create_admin_remediation_rpcs`
5. **Re-run read-only verification SQL** (functions, RLS, grants, indexes) before merging PR #49.
