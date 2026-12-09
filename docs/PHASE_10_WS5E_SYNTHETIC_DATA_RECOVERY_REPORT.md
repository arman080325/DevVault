# DevVault Phase 10 — WS5-E: Synthetic Application Data Recovery Report

**Date:** 2026-12-10  
**Workstream:** Phase 10 — WS5-E (Synthetic Application Data Recovery)  
**Target Project:** `DevVault-Recovery-Drill` (`zsjrkwcdyxtbnbbkeleo`)  
**Organization:** `Arman's Dev Extra` (`faanwfjyoatpabufjfwd`)  
**Region / Plan:** `ap-south-1` (Mumbai) / Free tier (`PostgreSQL 17.12.0.002`, `ACTIVE_HEALTHY`)  
**Production Exclusion:** Production project `jjzwpydspnhpoxhckeko` was **never accessed or modified**.  
**Baseline Commit:** `d0a98a1ba1e641eddc450b0381053c5e961804e0` (`origin/main`)  
**Documentation Branch:** `docs/phase-10-ws5e-synthetic-data-recovery`

---

## 1. Executive Summary

WS5-E validated transactional restoration of synthetic DevVault application data into the clean-room schema reconstructed in WS5-C and linked to the two synthetic Auth users retained from WS5-D on **`DevVault-Recovery-Drill` (`zsjrkwcdyxtbnbbkeleo`)**.

- **Transactional FK-Ordered Restore:** **PASSED** — Inserted deterministic synthetic records across `collections`, `resources`, `tags`, `resource_tags`, `collection_resources`, `saved_searches`, and `activity_events` in a single `BEGIN; ... COMMIT;` transaction without disabling RLS, triggers, constraints, or indexes.
- **Post-Restore Integrity & Full-Text Search:** **PASSED** — All 8 `public.*` tables match expected row counts, zero cross-owner FK mismatches exist, and `search_vector` is populated on all 4 synthetic resources (`resources_missing_search_vector = 0`).
- **Constraint Enforcement (Rolled-Back Test):** **PASSED** — Confirmed `uq_tags_user_lower_name` (`unique_violation`), `foreign_key_violation`, and `status` `check_violation` are enforced.
- **Deterministic Export Artifact:** **PASSED** — Exported all 8 `public.*` tables with `schemaVersion: 1` and zero `auth.*` credentials, emails, or secrets.
- **Limitation (Authenticated HTTP RLS/RPC Execution):** **NOT EXECUTED** — Genuine authenticated HTTP invocations of `create_resource_atomic` and `search_user_resources` require live user JWTs for the two Dashboard-created synthetic users; per strict safety rules, `auth.uid()` was not spoofed and Auth passwords were not altered. Database-level restore/constraint verification is therefore distinguished from live authenticated HTTP RLS/RPC testing.

---

## 2. Preflight Verification

1. **Target Identity Guard:** Confirmed via Supabase MCP `get_project` that target `zsjrkwcdyxtbnbbkeleo` is `DevVault-Recovery-Drill` in organization `faanwfjyoatpabufjfwd` (`ap-south-1`, `ACTIVE_HEALTHY`, PostgreSQL `17.12.0.002`).
2. **Migration Baseline:** Confirmed via `list_migrations` that all 11 WS5-C migrations remain applied:
   - `20261118000000_devvault_schema_and_rls`
   - `009_saved_searches`
   - `007_search_indexes`
   - `008_advanced_filtering`
   - `010_pagination_performance`
   - `20261122000000_create_avatars_storage_and_profile_field`
   - `20261127000000_align_activity_and_rls_policies`
   - `20261128000000_create_resource_atomic`
   - `20261129000000_harden_profile_trigger_search_path`
   - `20261201000000_harden_atomic_and_search_rpcs`
   - `20261201010000_enforce_tag_ci_uniqueness_and_activity_delete`
3. **Pre-Restore Table State:** Confirmed via `list_tables` that all 8 `public.*` tables have `rls_enabled: true`, `public.profiles` had `2` rows, and the remaining 7 application tables had `0` rows.
4. **Retained Synthetic Auth Users & Profiles:**
   - **Synthetic User A:** `486b5f63-c242-497b-b980-ae2c6338d5c1` (`role_title: "Personal vault"`)
   - **Synthetic User B:** `ad19e9bd-b084-4993-b5b3-f302ceccd782` (`role_title: "Personal vault"`)

---

## 3. Synthetic Dataset & Deterministic UUIDs

All records were inserted in foreign-key dependency order (`collections` → `resources` → `tags` → `resource_tags` → `collection_resources` → `saved_searches` → `activity_events`) within a single `BEGIN; ... COMMIT;` transaction using fictional titles, notes, and `https://example.com/ws5e/...` URLs:

| Table | ID | Owner (`user_id`) | Key Attributes |
| --- | --- | --- | --- |
| `profiles` | `486b5f63-c242-497b-b980-ae2c6338d5c1` | User A | `role_title: "Personal vault"` (retained from WS5-D) |
| `profiles` | `ad19e9bd-b084-4993-b5b3-f302ceccd782` | User B | `role_title: "Personal vault"` (retained from WS5-D) |
| `collections` | `10000000-0000-4000-8000-000000000001` | User A | `name: "Synthetic Architecture Notes"`, `cover_tone: "rust"` |
| `collections` | `10000000-0000-4000-8000-000000000002` | User B | `name: "Synthetic Systems Reading"`, `cover_tone: "sage"` |
| `resources` | `20000000-0000-4000-8000-000000000001` | User A | `Synthetic Distributed Caching Guide` (`example.com/ws5e/distributed-caching`, `To explore`, `progress: 15`) |
| `resources` | `20000000-0000-4000-8000-000000000002` | User A | `Synthetic Postgres Indexing Handbook` (`example.com/ws5e/postgres-indexing`, `Completed`, `progress: 100`, `is_favorite: true`) |
| `resources` | `20000000-0000-4000-8000-000000000003` | User B | `Synthetic Queue Reliability Patterns` (`example.com/ws5e/queue-reliability`, `Exploring`, `progress: 50`, `is_pinned: true`) |
| `resources` | `20000000-0000-4000-8000-000000000004` | User B | `Synthetic Observability Checklist` (`example.com/ws5e/observability-checklist`, `To explore`, `progress: 0`) |
| `tags` | `30000000-0000-4000-8000-000000000001` | User A | `name: "ws5e-caching"` |
| `tags` | `30000000-0000-4000-8000-000000000002` | User A | `name: "ws5e-postgres"` |
| `tags` | `30000000-0000-4000-8000-000000000003` | User B | `name: "ws5e-queues"` |
| `tags` | `30000000-0000-4000-8000-000000000004` | User B | `name: "ws5e-telemetry"` |
| `resource_tags` | `(20000000-...-0001, 30000000-...-0001)` | User A | Links Resource A1 ↔ Tag A1 |
| `resource_tags` | `(20000000-...-0002, 30000000-...-0002)` | User A | Links Resource A2 ↔ Tag A2 |
| `resource_tags` | `(20000000-...-0003, 30000000-...-0003)` | User B | Links Resource B1 ↔ Tag B1 |
| `resource_tags` | `(20000000-...-0004, 30000000-...-0004)` | User B | Links Resource B2 ↔ Tag B2 |
| `collection_resources` | `40000000-0000-4000-8000-000000000001` | User A | Links Collection A1 ↔ Resource A1 |
| `collection_resources` | `40000000-0000-4000-8000-000000000002` | User B | Links Collection B1 ↔ Resource B1 |
| `saved_searches` | `50000000-0000-4000-8000-000000000001` | User A | `WS5E Architecture Search` (`query: "caching"`, `tags: ["ws5e-caching"]`) |
| `saved_searches` | `50000000-0000-4000-8000-000000000002` | User B | `WS5E Systems Search` (`query: "reliability"`, `tags: ["ws5e-queues"]`) |
| `activity_events` | `60000000-0000-4000-8000-000000000001` | User A | `CAPTURED` on Resource A1 (`metadata: {"source":"ws5e-synthetic-restore"}`) |
| `activity_events` | `60000000-0000-4000-8000-000000000002` | User B | `EXPLORED` on Resource B1 (`metadata: {"source":"ws5e-synthetic-restore"}`) |

---

## 4. Post-Restore Verification Results

### 4.1 Table Row Counts & Ownership Integrity

Verified via read-only `execute_sql` query on `zsjrkwcdyxtbnbbkeleo`:

| Check | Result |
| --- | --- |
| `public.profiles` count | `2` |
| `public.collections` count | `2` |
| `public.resources` count | `4` |
| `public.tags` count | `4` |
| `public.resource_tags` count | `4` |
| `public.collection_resources` count | `2` |
| `public.saved_searches` count | `2` |
| `public.activity_events` count | `2` |
| `resources_missing_search_vector` | `0` |
| `collection_resource_owner_mismatches` | `0` |
| `resource_tag_owner_mismatches` | `0` |
| `activity_event_owner_mismatches` | `0` |

### 4.2 Constraint Enforcement (Rolled-Back Transaction)

Executed inside `BEGIN; DO $$ ... END $$; ROLLBACK;` so no test rows remained:
- **Case-insensitive tag uniqueness (`uq_tags_user_lower_name`):** Inserting `'WS5E-CACHING'` for User A raised `unique_violation` (caught and verified).
- **Foreign key enforcement:** Inserting a `resources` row for non-existent `user_id` (`99999999-9999-4000-8000-999999999999`) raised `foreign_key_violation` (caught and verified).
- **Check constraint enforcement:** Inserting a `resources` row with `status = 'InvalidStatus'` raised `check_violation` (caught and verified).

### 4.3 RPC Security & Privilege Verification

Verified via `pg_proc` and `has_function_privilege` on `zsjrkwcdyxtbnbbkeleo`:
- `public.create_resource_atomic`: `prosecdef = false` (`SECURITY INVOKER`), `proconfig = ["search_path=public, pg_temp"]`, `anon_execute = false`, `authenticated_execute = true`, `service_role_execute = false`.
- `public.search_user_resources`: `prosecdef = false` (`SECURITY INVOKER`), `proconfig = ["search_path=public, pg_temp"]`, `anon_execute = false`, `authenticated_execute = true`, `service_role_execute = false`.

### 4.4 Synthetic Export Artifact Validation

Executed a read-only `SELECT json_build_object(...)` export on `zsjrkwcdyxtbnbbkeleo`:
- `schemaVersion`: `1` (aligned with `CURRENT_BACKUP_SCHEMA_VERSION = 1` in `src/lib/storage/backup-codec.ts`).
- `projectRef`: `"zsjrkwcdyxtbnbbkeleo"`.
- Included all 8 `public.*` tables with deterministic UUIDs and relationships intact.
- Excluded all `auth.*` credentials, email addresses, tokens, and secrets.

---

## 5. Scope Boundaries & Retention Confirmation

1. **Database-Level vs. Live Authenticated HTTP Testing:** All restore, FK, constraint, and export checks in WS5-E were verified at the PostgreSQL database level via `execute_sql`. Live authenticated HTTP RLS and RPC execution (`create_resource_atomic`, `search_user_resources`) with genuine user JWTs was **not** executed because Dashboard-created synthetic Auth user passwords are not held by the agent and `auth.uid()` was not spoofed.
2. **Retention:** The 2 synthetic Auth users (`486b5f63-c242-497b-b980-ae2c6338d5c1`, `ad19e9bd-b084-4993-b5b3-f302ceccd782`), their `public.profiles` rows, the restored synthetic application dataset, and the `DevVault-Recovery-Drill` (`zsjrkwcdyxtbnbbkeleo`) project are **retained** as requested.
3. **Production Isolation:** Production project `jjzwpydspnhpoxhckeko` was not accessed, queried, or modified at any point.
