# DevVault Production Migration History Reconciliation

- **Production Supabase Project:** `jjzwpydspnhpoxhckeko` (`ap-south-1`, PostgreSQL `17.12`, `ACTIVE_HEALTHY`)
- **Inspection Mode:** Strictly read-only (`list_migrations` + `execute_sql` catalog introspection; zero DDL/DML executed)
- **Repository Branch:** `feat/admin-console-v2` (29 total migration files: 24 on `main`, 5 added in PR #49)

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

Live catalog introspection (`pg_tables`, `pg_proc`, `pg_indexes`, `pg_trigger`, `pg_policies`, `pg_constraint`, `storage.buckets`) confirms the schema objects from all **17** earlier migrations **already exist in production** even though they predate `supabase_migrations.schema_migrations` tracking:

| # | Repository Migration File | Verified Production Objects (Tables, Functions, Indexes, Triggers, Policies, Constraints, Storage) |
| :--- | :--- | :--- |
| 1 | `001_create_profiles.sql` | Table `public.profiles`; functions `public.handle_new_user()`, `public.handle_updated_at()`; triggers `on_auth_user_created`, `on_profiles_updated_at` |
| 2 | `002_create_resources.sql` | Table `public.resources`; indexes `idx_resources_user_id`, `idx_resources_user_status`, `idx_resources_user_category`, `idx_resources_user_platform`, `idx_resources_user_pinned`, `idx_resources_user_favorite`, `idx_resources_created_at`; trigger `on_resources_updated_at` |
| 3 | `003_create_collections.sql` | Tables `public.collections`, `public.collection_resources`; indexes `idx_collections_user_id`, `idx_col_res_collection`, `idx_col_res_resource`; trigger `on_collections_updated_at` |
| 4 | `004_create_tags.sql` | Tables `public.tags`, `public.resource_tags`; indexes `idx_tags_user_id`, `idx_res_tags_tag` |
| 5 | `005_create_activity.sql` | Table `public.activity_events`; index `idx_activity_user_created` |
| 6 | `006_row_level_security.sql` | RLS enabled + 22 user-scoped policies across `profiles` (3), `resources` (4), `collections` (4), `collection_resources` (3), `tags` (3), `resource_tags` (3), `activity_events` (2) |
| 7 | `007_search_indexes.sql` | Indexes `idx_resources_search_vector`, `idx_resources_title_lower`, `idx_resources_notes_lower`, `idx_resources_url_lower`; function `public.search_user_resources` |
| 8 | `008_advanced_filtering.sql` | Indexes `idx_res_tags_resource_id`, `idx_tags_name_lower`, `idx_collections_name_lower`; updated `public.search_user_resources` |
| 9 | `009_saved_searches.sql` | Table `public.saved_searches`; indexes `idx_saved_searches_user_id`, `idx_saved_searches_last_used`; trigger `on_saved_searches_updated_at`; 4 RLS policies |
| 10 | `010_pagination_performance.sql` | Indexes `idx_resources_user_created_at_id`, `idx_resources_user_updated_at_id`, `idx_resources_user_platform`, `idx_resources_user_category`, `idx_resources_user_status`, `idx_resources_user_bookmarked`, `idx_col_res_resource_id`, `idx_col_res_collection_resource`, `idx_res_tags_tag_resource`, `idx_saved_searches_user_last_used`; updated `public.search_user_resources` |
| 11 | `20261118000000_devvault_schema_and_rls.sql` | Idempotent consolidated baseline (`IF NOT EXISTS` / `CREATE OR REPLACE`) matching core tables, indexes, triggers, and RLS policies above |
| 12 | `20261122000000_create_avatars_storage_and_profile_field.sql` | Updated `public.handle_new_user()`; storage bucket `avatars` (`public: true`); 4 `storage.objects` policies (`Public avatars can be viewed by anyone`, `Users can upload/update/delete their own avatars`) |
| 13 | `20261127000000_align_activity_and_rls_policies.sql` | Constraint `activity_events_event_type_check`; RLS policies `"Users can update tags on their own resources"` and `"Users can update their own tags"` |
| 14 | `20261128000000_create_resource_atomic.sql` | Function `public.create_resource_atomic` |
| 15 | `20261129000000_harden_profile_trigger_search_path.sql` | Hardened `public.handle_new_user()` (`SET search_path = ''`) and trigger `on_auth_user_created` |
| 16 | `20261201000000_harden_atomic_and_search_rpcs.sql` | Index `idx_tags_user_lower_name`; hardened `public.create_resource_atomic` |
| 17 | `20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql` | Unique index `uq_tags_user_lower_name`; updated `public.create_resource_atomic`; RLS policy `"Users can delete their own activity events"` |

### Owner-Reviewed Schema-Parity Exception
Because the 17 pre-tracking migrations (`001`–`010`, `20261118`–`20261201010000`) were applied before `supabase_migrations.schema_migrations` tracking began and the 7 later `main` migrations were applied via Supabase MCP (recorded under server-side timestamps), production preflight **does not** require those 24 prior filenames to appear in `schema_migrations`. Instead, under this **owner-reviewed schema-parity exception**:
1. Read-only catalog verification confirms all tables (`rowsecurity = true`), functions, indexes, triggers, policies, constraints, and storage buckets (`avatars`, `feedback-attachments`) from all 24 `main` migrations exist in `jjzwpydspnhpoxhckeko`.
2. Catalog verification confirms none of the 5 PR #49 migrations (`20261227000000`, `20261227010000`, `20261229000000`, `20261229010000`, `20261229020000`) exist yet.
3. Operators must **not** fabricate `schema_migrations` rows or run `supabase db push` blindly; apply only the 5 PR #49 migrations in order.

---

## 3. Confirmed Missing in Production (All Five PR #49 Migrations)

Catalog introspection confirms the following PR #49 objects do **not** exist in production yet:

1. **`20261227000000_create_admin_history_rpc.sql`** — `public.admin_history(integer)` and `idx_resources_created_at_global`. (**Confirmed missing**)
2. **`20261227010000_create_admin_stage3_telemetry.sql`** — `public.email_events`, `public.page_vitals`, `public.service_checks`, their 4 indexes, and `public.prune_admin_telemetry(integer)`. (**Confirmed missing**)
3. **`20261229000000_create_admin_remediation_rpcs.sql`** — `public.beta_feedback_status_history`, baseline seeding of existing `beta_feedback` rows at `admin_feedback_history_coverage.startedAt`, `public.record_beta_feedback_status_transition()` trigger, `public.save_admin_plan_limits(...)`, and updated `public.admin_history(integer)` (verified locally against PostgreSQL 17.12). (**Confirmed missing in production**)
4. **`20261229010000_add_page_vitals_sample_key.sql`** — `public.page_vitals.sample_key` column and unique index `uq_page_vitals_sample_key`. (**Confirmed missing in production**)
5. **`20261229020000_upsert_page_vitals_atomic.sql`** — `public.upsert_page_vital(...)` RPC preserving maximum CLS per `sample_key`. (**Confirmed missing in production**)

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
4. **Apply all 5 new PR #49 migrations strictly in order** (before deploying code that depends on `sample_key` / `upsert_page_vital`) via Supabase MCP `apply_migration` or controlled SQL execution:
   1. `20261227000000_create_admin_history_rpc`
   2. `20261227010000_create_admin_stage3_telemetry`
   3. `20261229000000_create_admin_remediation_rpcs`
   4. `20261229010000_add_page_vitals_sample_key`
   5. `20261229020000_upsert_page_vitals_atomic`
5. **Re-run read-only verification SQL** (functions, RLS, grants, indexes) before merging PR #49.
