# DevVault — Phase 08 Workstream 1 Report
## Cloud Transaction Integrity & Error Propagation

**Repository:** `arman080325/DevVault`  
**Branch:** `feat/phase-08-persistence-runtime-reliability`  
**Baseline Commit:** `0ba9a4c`  
**Implementation Commits:**
- `382befe` — `fix(db): correct atomic rpc duplicate response handling`
- `18e6f1b` — `fix(data): propagate remote persistence errors reliably`
- `55d4192` — `test(phase-08): cover cloud transaction and error recovery`

**Audit Reference:** [docs/PHASE_08_PERSISTENCE_RUNTIME_AUDIT.md](file:///d:/Projects/DevVault/docs/PHASE_08_PERSISTENCE_RUNTIME_AUDIT.md)  
**Findings Addressed:** `DB-01` (Critical), `DB-02` (High), `DB-03` (Medium), `DB-04` (Medium), `DB-05` (Medium), `DB-06` (Medium)  
**Status:** Complete Locally (Static SQL, Mocked PostgREST, Type-Check, Lint, and Production Build Verified; Remote SQL Deployment Pending Owner Apply)

---

## 1. Executive Summary

Phase 08 Workstream 1 resolves all six database transaction integrity, error propagation, and RPC security findings assigned to WS1 in `docs/PHASE_08_PERSISTENCE_RUNTIME_AUDIT.md`.

### Key Deliverables
1. **Atomic RPC Duplicate-Path Repair (`DB-01` Critical):** Fixed the PostgreSQL `create_resource_atomic` duplicate branch where selecting three expressions into two scalar/record variables caused duplicate responses to nest the resource inside `{"row_to_json": {...}}` or error depending on runtime path, and queried stale client parameters instead of persisted DB links. Implemented forward-only migration [supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql) and client hydration/unwrapping helpers without altering historical migrations.
2. **Typed Error Taxonomy & Cloud Mutation Propagation (`DB-02` High):** Created [src/lib/supabase/db-errors.ts](file:///d:/Projects/DevVault/src/lib/supabase/db-errors.ts) introducing `classifyDbError()`, `RemotePersistenceError`, and `unwrapAtomicRpcResource()`, preventing silent local-cache success on failed cloud mutations, stopping permanent validation/RLS errors from looping in the offline queue, and rolling back optimistic UI state in [src/app/page.tsx](file:///d:/Projects/DevVault/src/app/page.tsx).
3. **Remote Clear-Data & Settings Await (`DB-03` Medium):** Updated `handleClearData` to inspect PostgREST `{ error }` responses across `resources`, `collections`, and `saved_searches` before clearing local state, and updated [src/components/views/settings-view.tsx](file:///d:/Projects/DevVault/src/components/views/settings-view.tsx) to await `onClearData?.()` prior to reporting success.
4. **Search Privilege Hardening & Fallback Parity (`DB-04` Medium):** Pinned `SET search_path = public, pg_temp` on `public.search_user_resources`, revoked `EXECUTE` from `PUBLIC` and `anon`, and updated the PostgREST fallback in `searchResourcesPaginated` to filter by `collection` and `tags` (AND semantics).
5. **Case-Insensitive Tag Concurrency Guard (`DB-05` Medium):** Added non-unique expression index `idx_tags_user_lower_name` on `(user_id, lower(name))`, protected atomic tag inserts with `EXCEPTION WHEN unique_violation`, and aligned [src/services/tag-service.ts](file:///d:/Projects/DevVault/src/services/tag-service.ts) with `ilike` lookups and error propagation.
6. **Non-Fatal Telemetry & Migration Upsert Propagation (`DB-06` Medium):** Added `FAVORITED` activity support and non-fatal telemetry handling in `updateResource`, and surfaced collection upsert errors in [src/services/migration-service.ts](file:///d:/Projects/DevVault/src/services/migration-service.ts).

### Explicitly Excluded Scope (Reserved for Later Workstreams)
This workstream intentionally did **not** start WS2–WS5 items, including client storage quota handling, IndexedDB offline queues for updates/deletes/collections, cross-tab concurrency coordination, serverless route rate limiting, generated `Database["public"]["Functions"]` typing (`DB-07`), or legacy data-model field refactoring.

---

## 2. Findings Resolution Matrix

| ID | Severity | Issue Summary | Remediation | Primary Files |
| :--- | :--- | :--- | :--- | :--- |
| **DB-01** | Critical | `create_resource_atomic` duplicate branch selected 3 columns into 2 variables (`v_existing_id, v_existing_record`) and emitted double-wrapped `row_to_json` / echoed stale params | Replaced with `v_existing_row public.resources%ROWTYPE`, flat `row_to_json(v_existing_row)`, authoritative `resource_tags`/`collection_resources` queries, `unwrapAtomicRpcResource()`, and `hydrateCanonicalFields()` | [20261201000000_harden_atomic_and_search_rpcs.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql), [db-errors.ts](file:///d:/Projects/DevVault/src/lib/supabase/db-errors.ts), [resource-service.ts](file:///d:/Projects/DevVault/src/services/resource-service.ts) |
| **DB-02** | High | Swallowed PostgREST errors wrote divergent local cache state and classified unknown/permanent errors inconsistently | Added `classifyDbError()` (`unknown` → `retryable: false`), `RemotePersistenceError` propagation across services, non-retryable rejection in `createResource`, and optimistic UI rollback + modal error rethrow | [db-errors.ts](file:///d:/Projects/DevVault/src/lib/supabase/db-errors.ts), [resource-service.ts](file:///d:/Projects/DevVault/src/services/resource-service.ts), [collection-service.ts](file:///d:/Projects/DevVault/src/services/collection-service.ts), [tag-service.ts](file:///d:/Projects/DevVault/src/services/tag-service.ts), [offline-sync-service.ts](file:///d:/Projects/DevVault/src/services/offline-sync-service.ts), [page.tsx](file:///d:/Projects/DevVault/src/app/page.tsx) |
| **DB-03** | Medium | `handleClearData` ignored PostgREST errors, omitted `saved_searches`, and `SettingsView` did not await completion | Deleted `resources`, `collections`, and `saved_searches` remotely first, threw on `{ error }` prior to wiping local cache, and awaited `onClearData?.()` in Settings | [page.tsx](file:///d:/Projects/DevVault/src/app/page.tsx), [settings-view.tsx](file:///d:/Projects/DevVault/src/components/views/settings-view.tsx) |
| **DB-04** | Medium | `search_user_resources` allowed `anon` execution without pinned `search_path`; PostgREST fallback ignored `collection` & `tags` | Altered `search_user_resources` (`SET search_path = public, pg_temp`, revoked `PUBLIC`/`anon`), and added `collection` + intersecting `tags` filtering in PostgREST fallback | [20261201000000_harden_atomic_and_search_rpcs.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql), [resource-service.ts](file:///d:/Projects/DevVault/src/services/resource-service.ts) |
| **DB-05** | Medium | Case-sensitive tag lookup/insert races could fail or duplicate case variants | Added `idx_tags_user_lower_name` + `EXCEPTION WHEN unique_violation` recovery loop in RPC, and `ilike` lookups + error propagation in `tagService` | [20261201000000_harden_atomic_and_search_rpcs.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql), [tag-service.ts](file:///d:/Projects/DevVault/src/services/tag-service.ts) |
| **DB-06** | Medium | Telemetry errors or missing `FAVORITED` handling and swallowed collection upsert failures during migration | Isolated `activity_events` insert in `updateResource` as non-fatal with `FAVORITED` support; checked `collections.upsert` errors in guest migration | [resource-service.ts](file:///d:/Projects/DevVault/src/services/resource-service.ts), [migration-service.ts](file:///d:/Projects/DevVault/src/services/migration-service.ts) |

---

## 3. Detailed Remediation Notes

### A. Forward-Only SQL Migration (`DB-01`, `DB-04`, `DB-05`)
- **File:** [supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql)
- Historical migrations ([20261128000000_create_resource_atomic.sql](file:///d:/Projects/DevVault/supabase/migrations/20261128000000_create_resource_atomic.sql) and [010_pagination_performance.sql](file:///d:/Projects/DevVault/supabase/migrations/010_pagination_performance.sql)) remain unmodified.
- **Duplicate Path Integrity:** Both idempotency checks (by `p_id` UUID and by `(user_id, normalized_url)`) select `r.* INTO v_existing_row` (`public.resources%ROWTYPE`), verify `v_existing_row.user_id = v_user_id` (raising `42501` otherwise), query authoritative rows from `public.resource_tags` + `public.tags` and `public.collection_resources` + `public.collections`, do **not** overwrite existing resource columns, and emit `'resource', row_to_json(v_existing_row)` and `'is_duplicate', TRUE`.
- **Privilege Tightening:** `public.create_resource_atomic` (`SECURITY INVOKER`, `SET search_path = public, pg_temp`) revokes `ALL` from `PUBLIC`, `anon`, and `service_role`, granting `EXECUTE` strictly to `authenticated`. `public.search_user_resources` receives `SET search_path = public, pg_temp` and revokes `ALL` from `PUBLIC` and `anon`, granting `EXECUTE` strictly to `authenticated`.
- **Tag Race Protection:** Adds `CREATE INDEX IF NOT EXISTS idx_tags_user_lower_name ON public.tags (user_id, lower(name));` and wraps the insert-on-miss inside `BEGIN ... EXCEPTION WHEN unique_violation THEN SELECT ... END;`.

### B. Error Classification & Client Service Propagation (`DB-02`, `DB-06`)
- **Error Module ([src/lib/supabase/db-errors.ts](file:///d:/Projects/DevVault/src/lib/supabase/db-errors.ts)):**
  - Categorizes errors into `transient`, `retryable_server` (including `429`, `500`/`502`/`503`/`504`/`520`/`522`/`524`, `40001`, `40P01`, `53300`, `57P03`, `PGRST000`), `auth` (`28000`, `401`, `PGRST301`), `authorization` (`42501`, `403`), `validation` (`23502`, `23514`, `22P02`, etc.), `duplicate` (`23505`), `permanent_constraint` (`23503`, etc.), `rpc_missing` (`PGRST202`), and `unknown`.
  - Unknown errors strictly set `retryable: false` so malformed requests or unrecognized failures never retry indefinitely.
- **Service Behavior:**
  - `resourceService.createResource`: Rejects non-retryable/non-auth errors (`authorization`, `validation`, cross-user `duplicate`) with `RemotePersistenceError` before queuing or modifying `partitionedStorage`; resolves owned `23505` or `is_duplicate` RPC responses idempotently via `hydrateCanonicalFields()` and `unwrapAtomicRpcResource()`; propagates permanent errors in `_createResourceLegacy`.
  - `resourceService.updateResource` / `deleteResource`, `collectionService.*`, `tagService.*`: Require remote PostgREST success before updating `partitionedStorage` caches.
  - `offlineSyncService`: Unified `isAuthSyncError` and `isTransientSyncError` to delegate directly to `classifyDbError`.
  - `migrationService.migrateLocalToCloud`: Captures `collections.upsert` errors into `MigrationResult.errors` and preserves `isComplete: false` so incomplete migrations are never marked complete.

### C. UI Handlers & Data Clearing (`DB-02`, `DB-03`)
- [src/app/page.tsx](file:///d:/Projects/DevVault/src/app/page.tsx):
  - `handleSaveResource` displays user feedback via `showToast(...)` and rethrows `err` so `QuickCaptureModal` remains open when persistence fails.
  - `handleToggleStatus`, `handleToggleBookmark`, and `handleUpdateNotes` capture `previousResources`, apply optimistic updates, catch remote errors to restore state & `partitionedStorage`, and surface toast errors.
  - `handleClearData` deletes remote rows across `resources`, `collections`, and `saved_searches` first, throws on any PostgREST `{ error }`, and only then clears `partitionedStorage` and `offlineQueueDB`.
- [src/components/views/settings-view.tsx](file:///d:/Projects/DevVault/src/components/views/settings-view.tsx): `onClearData?: () => void | Promise<void>` is awaited inside the confirmation button handler before firing `"Local vault cleared"`.

---

## 4. Verification Summary & Scope Qualifications

### A. Static Analysis & Production Build Gates
| Check Command | Result | Notes |
| :--- | :--- | :--- |
| `npm run type-check` (`tsc --noEmit`) | **Passed (0 errors)** | Verified after all final edits |
| `npm run lint` (`next lint`) | **Passed (0 warnings/errors)** | Verified after all final edits |
| `npm run build` (`next build`) | **Passed (7/7 pages compiled)** | Initial chained run hit a transient Windows sandbox `EPERM: mkdir` on `.next/server/app/offline`; immediate retry succeeded cleanly |

### B. Phase 08 WS1 Verification Suite (`scripts/verify-phase-08-ws1.js`)
Executed via `node scripts/verify-phase-08-ws1.js` (**23 passed, 0 failed**):
- **7 `[Static SQL]` checks:** Confirmed historical migration preservation, `v_existing_row public.resources%ROWTYPE`, flat `row_to_json(v_existing_row)`, persisted `resource_tags`/`collection_resources` lookups on both UUID and normalized-URL duplicate branches without updates, `auth.uid()`/`search_path`/role revocations on `create_resource_atomic`, `idx_tags_user_lower_name` + `EXCEPTION WHEN unique_violation`, and `search_user_resources` `search_path` + `PUBLIC`/`anon` execute revocations.
- **2 `[Unit]` checks:** Verified `unwrapAtomicRpcResource()` (canonical flat object and legacy wrapped `{ row_to_json }` shape) and the complete `classifyDbError()` matrix across all categories (`unknown` → `retryable: false`), plus `isAuthSyncError` / `isTransientSyncError` consistency.
- **12 `[Unit / Mocked PostgREST]` checks:** Executed compiled TypeScript service modules (`jiti` + mocked `getBrowserSupabase` / `localStorage` / `offlineQueueDB.enqueue`) covering fresh vs duplicate RPC hydration, legacy double-wrapped duplicate unwrapping, `23505` owned resolution vs cross-user rejection, RLS/validation rejection without queuing vs transient offline queueing, `PGRST202` legacy fallback propagation, `updateResource`/`deleteResource` error propagation & untouched cache, all `collectionService` & `tagService` methods, `searchResourcesPaginated` fallback `collection` + intersecting `tags`, non-fatal `FAVORITED` telemetry on `updateResource`, and `migrationService` collection upsert error reporting.
- **2 `[Static Contract]` checks:** Verified `src/app/page.tsx` handler rollback/rethrow/clear-data contracts and `src/components/views/settings-view.tsx` async `await onClearData?.()` confirmation flow.

### C. Regression Verification Suites (12/12 Passed)
Executed sequentially across all existing verification scripts after final WS1 edits:

| Script | Result | Environment Qualification |
| :--- | :--- | :--- |
| `scripts/verify-atomic-rpc.js` | **18 passed, 0 failed** | Static SQL & mocked harness |
| `scripts/verify-offline-sync.js` | **15 passed, 0 failed** | Unit / mocked IndexedDB & network |
| `scripts/verify-storage-isolation.js` | **8 passed, 0 failed** | Unit / mocked localStorage |
| `scripts/verify-auth-lifecycle.js` | **20 passed, 0 failed** | Unit / mocked Supabase auth |
| `scripts/verify-schema-and-rls.js` | **14 passed, 0 failed** | Static SQL & schema contracts |
| `scripts/verify-uuid-migration-reliability.js` | **22 passed, 0 failed** | Unit / mocked migration |
| `scripts/verify-phase-06-c.js` | **14/14 passed** | Unit / static contracts |
| `scripts/verify-phase-07-ws1.js` | **22 passed, 0 failed** | Unit / static contracts |
| `scripts/verify-phase-07-ws2.js` | **18 passed, 0 failed** | Unit / static contracts |
| `scripts/verify-phase-07-ws3.js` | **26 passed, 0 failed** | Unit / mocked RPC / static contracts |
| `scripts/verify-phase-07-ws4.js` | **25 passed, 0 failed** | Unit / mocked auth lifecycle |
| `scripts/verify-phase-07-ws5.js` | **19 passed, 0 failed** | Unit / static CSS & DOM contracts |

### D. Honest Verification Limitations
- **No Live Database / Remote Supabase Execution:** `.env.local` is not present on this workstation, so no tests ran against a live PostgreSQL instance or hosted Supabase project.
- **Unapplied Remote Migration:** [supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql) has been committed to Git and statically verified, but has **not** yet been pushed or applied to Supabase Cloud.

---

## 5. Manual Owner Deployment & Post-Apply Checklist

Before considering DB-01, DB-04, and DB-05 active in production/staging Supabase Cloud:
1. **Apply Forward Migration:** Run `supabase db push` (or execute [supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql) via the Supabase SQL Editor against the target project).
2. **Verify RPC Duplicate Response Live:** Save a new URL while authenticated, then retry calling `create_resource_atomic` with both the same client UUID and a new UUID + same normalized URL; confirm `"is_duplicate": true`, flat `"resource": { "id": ..., ... }`, non-overwritten original fields, and persisted tags/collection fields.
3. **Verify Privilege Revocations Live:** Confirm `anon` cannot execute `public.create_resource_atomic` or `public.search_user_resources`, while `authenticated` succeeds normally.
4. **Verify Case-Insensitive Tags Live:** Create tags differing only by case (`React` vs `react`) concurrently and verify `idx_tags_user_lower_name` + `unique_violation` recovery resolves cleanly without duplicate failures.
5. **Await Owner Review Before WS2:** Workstream 2+ remains paused until repository owner review/approval of this WS1 delivery.
