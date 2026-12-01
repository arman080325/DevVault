# DevVault — Phase 08 Workstream 1 Report
## Cloud Transaction Integrity & Error Propagation

**Repository:** `arman080325/DevVault`  
**Branch:** `feat/phase-08-persistence-runtime-reliability`  
**Baseline Commit:** `0ba9a4c`  
**Implementation Commits:**
- `382befe` — `fix(db): correct atomic rpc duplicate response handling`
- `18e6f1b` — `fix(data): propagate remote persistence errors reliably`
- `55d4192` — `test(phase-08): cover cloud transaction and error recovery`
- `747cdc0` — `docs(phase-08): report Workstream 1 cloud transaction integrity and error propagation`
- `fa3cab2` — `fix(db): enforce tag case-insensitive uniqueness and enable activity_events delete policy` *(Owner Review Corrections)*
- `d6f6fb6` — `fix(data): complete DB-03 clear vault, DB-05 tag concurrency, and DB-06 activity/avatar handling` *(Owner Review Corrections)*
- `2d9a4a9` — `test(phase-08): verify DB-03, DB-05 unique index, and DB-06 corrections` *(Owner Review Corrections)*

**Audit Reference:** [docs/PHASE_08_PERSISTENCE_RUNTIME_AUDIT.md](file:///d:/Projects/DevVault/docs/PHASE_08_PERSISTENCE_RUNTIME_AUDIT.md)  
**Findings Addressed:** `DB-01` (Critical), `DB-02` (High), `DB-03` (High / Medium in tracker), `DB-04` (Medium), `DB-05` (Medium), `DB-06` (Medium)  
**Status:** Complete Locally After Owner Review Corrections (Static SQL, Mocked PostgREST/Storage/RPC, Type-Check, Lint, and Production Build Verified; Remote SQL Deployment & Live Two-Transaction DB Verification Pending Owner Apply)

---

## 1. Executive Summary

Phase 08 Workstream 1 resolves all six database transaction integrity, error propagation, clear-vault purging, tag uniqueness, and non-atomic secondary operation findings assigned to WS1 in `docs/PHASE_08_PERSISTENCE_RUNTIME_AUDIT.md`, including all three owner review correction areas:

1. **Atomic RPC Duplicate-Path Repair (`DB-01` Critical):** Fixed the PostgreSQL `create_resource_atomic` duplicate branch where selecting three expressions into two scalar/record variables caused duplicate responses to nest the resource inside `{"row_to_json": {...}}` or error depending on runtime path, and queried stale client parameters instead of persisted DB links. Implemented forward-only migration [supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql) and client hydration/unwrapping helpers without altering historical migrations.
2. **Typed Error Taxonomy & Cloud Mutation Propagation (`DB-02` High):** Created [src/lib/supabase/db-errors.ts](file:///d:/Projects/DevVault/src/lib/supabase/db-errors.ts) introducing `classifyDbError()`, `RemotePersistenceError`, and `unwrapAtomicRpcResource()`, preventing silent local-cache success on failed cloud mutations, stopping permanent validation/RLS errors from looping in the offline queue, and rolling back optimistic UI state in [src/app/page.tsx](file:///d:/Projects/DevVault/src/app/page.tsx).
3. **Complete Remote Clear Vault (`DB-03` High):** Added [src/lib/supabase/vault-purge.ts](file:///d:/Projects/DevVault/src/lib/supabase/vault-purge.ts) (`executeClearVault` / `purgeRemoteVaultTables`) purging all four audited remote tables (`activity_events`, `resources`, `collections`, `saved_searches`), inspecting every PostgREST `{ error }` response, clearly reporting partial remote deletions, preserving local React state / `partitionedStorage` / `offlineQueueDB` until all remote deletions succeed, and adding the missing `FOR DELETE` RLS policy on `public.activity_events` in [supabase/migrations/20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql).
4. **Search Privilege Hardening & Fallback Parity (`DB-04` Medium):** Pinned `SET search_path = public, pg_temp` on `public.search_user_resources`, revoked `EXECUTE` from `PUBLIC` and `anon`, and updated the PostgREST fallback in `searchResourcesPaginated` to filter by `collection` and intersecting `tags` (AND semantics).
5. **Database-Enforced Case-Insensitive Tag Uniqueness (`DB-05` Medium):** Replaced the initial non-unique expression index (`idx_tags_user_lower_name`) with a true `UNIQUE INDEX` (`uq_tags_user_lower_name` on `(user_id, lower(name))`) guarded by a non-destructive duplicate pre-check in [supabase/migrations/20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql), returned canonical `t.name` from `create_resource_atomic`, and added `resolveOrCreateCanonicalTagId()` (`23505` recovery lookup) shared across [src/services/tag-service.ts](file:///d:/Projects/DevVault/src/services/tag-service.ts) and [src/services/resource-service.ts](file:///d:/Projects/DevVault/src/services/resource-service.ts).
6. **Complete Activity Events & Compensating Avatar Removal (`DB-06` Medium):** Added `EXPLORED` (`status === "Exploring"`) and unshadowed `FAVORITED` activity emission via `deriveUpdateActivityEventTypes()` in [src/services/resource-service.ts](file:///d:/Projects/DevVault/src/services/resource-service.ts) (preserving non-fatal telemetry handling and adding labels in [src/services/activity-service.ts](file:///d:/Projects/DevVault/src/services/activity-service.ts)), surfaced migration collection upsert errors in [src/services/migration-service.ts](file:///d:/Projects/DevVault/src/services/migration-service.ts), and hardened `avatarService.removeProfileAvatar` in [src/services/avatar-service.ts](file:///d:/Projects/DevVault/src/services/avatar-service.ts) with compensating DB rollback and per-user retryable orphan cleanup.

### Explicitly Excluded Scope (Reserved for Later Workstreams)
This workstream intentionally did **not** start WS2–WS5 items, including client storage quota handling, IndexedDB offline queues for updates/deletes/collections (the offline collection reconciliation half of DB-05 belongs to offline queue WS3), cross-tab concurrency coordination, serverless route rate limiting, generated `Database["public"]["Functions"]` typing (`DB-07`), or legacy data-model field refactoring.

---

## 2. Updated Findings Resolution Matrix

| ID | Audit Severity | Issue Summary | Final WS1 Remediation | Primary Files |
| :--- | :--- | :--- | :--- | :--- |
| **DB-01** | Critical | `create_resource_atomic` duplicate branch selected 3 columns into 2 variables and emitted double-wrapped `row_to_json` / stale params | Replaced with `v_existing_row public.resources%ROWTYPE`, flat `row_to_json(v_existing_row)`, persisted `resource_tags`/`collection_resources` queries, `unwrapAtomicRpcResource()`, and `hydrateCanonicalFields()` | [20261201000000_harden_atomic_and_search_rpcs.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql), [db-errors.ts](file:///d:/Projects/DevVault/src/lib/supabase/db-errors.ts), [resource-service.ts](file:///d:/Projects/DevVault/src/services/resource-service.ts) |
| **DB-02** | High | Swallowed PostgREST errors wrote divergent local cache state and misclassified unknown/permanent failures | Added `classifyDbError()` (`unknown` → `retryable: false`), `RemotePersistenceError` propagation across services, non-retryable rejection in `createResource`, and optimistic UI rollback + modal rethrow | [db-errors.ts](file:///d:/Projects/DevVault/src/lib/supabase/db-errors.ts), [resource-service.ts](file:///d:/Projects/DevVault/src/services/resource-service.ts), [collection-service.ts](file:///d:/Projects/DevVault/src/services/collection-service.ts), [tag-service.ts](file:///d:/Projects/DevVault/src/services/tag-service.ts), [offline-sync-service.ts](file:///d:/Projects/DevVault/src/services/offline-sync-service.ts), [page.tsx](file:///d:/Projects/DevVault/src/app/page.tsx) |
| **DB-03** | High | `handleClearData` cleared local data first, ignored PostgREST errors, omitted `saved_searches` & `activity_events`, and lacked partial-failure reporting | Purges all 4 tables (`activity_events`, `resources`, `collections`, `saved_searches`) first via `executeClearVault()`, adds `activity_events` `FOR DELETE` RLS policy, preserves local state on any failure, and surfaces partial purge alerts in `SettingsView` | [20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql), [vault-purge.ts](file:///d:/Projects/DevVault/src/lib/supabase/vault-purge.ts), [page.tsx](file:///d:/Projects/DevVault/src/app/page.tsx), [settings-view.tsx](file:///d:/Projects/DevVault/src/components/views/settings-view.tsx) |
| **DB-04** | Medium | `search_user_resources` granted `anon` execute without `search_path`; PostgREST fallback omitted `collection` & `tags` | Pinned `SET search_path = public, pg_temp`, revoked `PUBLIC`/`anon` privileges, and added `collection` + intersecting `tags` filtering in fallback query | [20261201000000_harden_atomic_and_search_rpcs.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql), [resource-service.ts](file:///d:/Projects/DevVault/src/services/resource-service.ts) |
| **DB-05** | Medium | Non-unique index did not block concurrent CI tag inserts; `tagService` & RPC lacked concurrent resolution / canonical tag name return | Added non-destructive duplicate check + `CREATE UNIQUE INDEX uq_tags_user_lower_name`, updated RPC `v_canonical_tag_name`, and implemented `resolveOrCreateCanonicalTagId()` with `23505` recovery | [20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql), [db-errors.ts](file:///d:/Projects/DevVault/src/lib/supabase/db-errors.ts), [tag-service.ts](file:///d:/Projects/DevVault/src/services/tag-service.ts), [resource-service.ts](file:///d:/Projects/DevVault/src/services/resource-service.ts) |
| **DB-06** | Medium | `updateResource` omitted `EXPLORED`, shadowed `FAVORITED`, and risked telemetry throws; `removeProfileAvatar` cleared profile before storage delete and swallowed failures | Implemented `deriveUpdateActivityEventTypes()` (`EXPLORED` + unshadowed `FAVORITED`) with non-fatal telemetry catch, propagated migration upserts, and added compensating DB restore + retryable orphan tracking in `removeProfileAvatar` | [resource-service.ts](file:///d:/Projects/DevVault/src/services/resource-service.ts), [activity-service.ts](file:///d:/Projects/DevVault/src/services/activity-service.ts), [avatar-service.ts](file:///d:/Projects/DevVault/src/services/avatar-service.ts), [migration-service.ts](file:///d:/Projects/DevVault/src/services/migration-service.ts) |

---

## 3. Owner Review Corrections Details (`DB-05`, `DB-03`, `DB-06`)

### Correction 1: `DB-05` Database-Enforced Case-Insensitive Tag Uniqueness
- **Root Gap:** Commit `382befe` created a non-unique expression index (`idx_tags_user_lower_name`), leaving PostgreSQL unable to raise `unique_violation` (`23505`) when concurrent transactions inserted `'React'` and `'react'` for one user. Additionally, `tagService.createTag` used `.upsert(..., { onConflict: "user_id,name" })`, which would raise an uncaught `23505` once unique `(user_id, lower(name))` is enforced, and `create_resource_atomic` appended raw `v_clean_tag` rather than the existing canonical `t.name`.
- **Constraint & Data Inspection (`uq_user_tag_name`):**
  - Inspected [supabase/migrations/004_create_tags.sql](file:///d:/Projects/DevVault/supabase/migrations/004_create_tags.sql) and [supabase/migrations/20261118000000_devvault_schema_and_rls.sql](file:///d:/Projects/DevVault/supabase/migrations/20261118000000_devvault_schema_and_rls.sql): `CONSTRAINT uq_user_tag_name UNIQUE (user_id, name)` enforces exact-name uniqueness.
  - Because no hosted Supabase credentials exist on this machine (`.env.local` absent), live production rows could not be queried here. Therefore, [supabase/migrations/20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql) executes a pre-index `DO $$ ... $$` inspection block **first**: if any `(user_id, lower(name))` group has `COUNT(*) > 1`, the migration halts with `ERRCODE = '23505'` listing duplicate count and sample variants—**never** silently deleting or merging existing user tags.
- **Database & Client Fix:**
  - Drops non-unique `public.idx_tags_user_lower_name` and creates `CREATE UNIQUE INDEX IF NOT EXISTS uq_tags_user_lower_name ON public.tags (user_id, lower(name));` (retaining `uq_user_tag_name` for backward compatibility).
  - Updates `public.create_resource_atomic` so `INSERT INTO public.tags (user_id, name) VALUES (...) RETURNING id, name` recovers from `unique_violation` across **both** `uq_user_tag_name` and `uq_tags_user_lower_name`, selects canonical `t.name`, preserves `resource_tags`, and returns canonical `v_resolved_tags`.
  - Extracts `resolveOrCreateCanonicalTagId()` in [src/lib/supabase/db-errors.ts](file:///d:/Projects/DevVault/src/lib/supabase/db-errors.ts), used by both `tagService.createTag` and `resourceService._createResourceLegacy`, so concurrent `'React'` vs `'react'` callers hitting `23505` re-query `.ilike("name", cleanName)` and resolve to the exact same canonical tag ID.

### Correction 2: `DB-03` Complete Clear Vault (`activity_events` + Partial Purge Safety)
- **Root Gap:** Previous `handleClearData` deleted `resources`, `collections`, and `saved_searches` without `activity_events`, `public.activity_events` lacked an authenticated `FOR DELETE` RLS policy (checked in [supabase/migrations/006_row_level_security.sql](file:///d:/Projects/DevVault/supabase/migrations/006_row_level_security.sql) and `20261118000000`), and partial failure diagnostics were generic.
- **Database & Client Fix:**
  - [supabase/migrations/20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql) adds `CREATE POLICY "Users can delete their own activity events" ON public.activity_events FOR DELETE USING (auth.uid() = user_id);`.
  - [src/lib/supabase/vault-purge.ts](file:///d:/Projects/DevVault/src/lib/supabase/vault-purge.ts) exports `VAULT_CLOUD_TABLES = ["activity_events", "resources", "collections", "saved_searches"]`, `purgeRemoteVaultTables()`, and `executeClearVault()`:
    - Blocks Clear Vault if an authenticated user is offline (`isOnline === false`) or Supabase is unavailable.
    - Runs all 4 user-scoped `.delete().eq("user_id", userId)` queries via `Promise.allSettled`, inspects both thrown errors and PostgREST `{ error }`, and throws `RemotePersistenceError` before calling `onClearLocal()`.
    - When some tables succeed and others fail, the error message explicitly flags `"Partial cloud vault deletion: cleared [...], but failed on [...]. Local vault data was preserved; retry Delete vault to complete purge."`
  - [src/components/views/settings-view.tsx](file:///d:/Projects/DevVault/src/components/views/settings-view.tsx) keeps confirmation visible on failure, disables double-clicks via `isClearingVault`, displays `clearVaultError` with `role="alert"`, and only displays `"Vault permanently cleared"` when `await onClearData?.()` resolves.

### Correction 3: `DB-06` Complete Activity Logging & Compensating Avatar Removal
- **Activity Events (`EXPLORED` and `FAVORITED`):**
  - [src/services/resource-service.ts](file:///d:/Projects/DevVault/src/services/resource-service.ts) adds `deriveUpdateActivityEventTypes()`:
    - `status === "Completed"` → `"COMPLETED"`
    - `status === "Exploring"` → `"EXPLORED"` (plus `explored_at` timestamp update)
    - `favorite === true` → `"FAVORITED"` (evaluated cleanly alongside `pinned` so bookmark toggles `{ pinned: true, favorite: true }` emit `"FAVORITED"` rather than being shadowed by `"PINNED"`)
    - Pure `pinned` toggles → `"PINNED"` / `"UNPINNED"`; general updates → `"UPDATED"`.
  - Checks `{ error: telemetryError }` inside the non-fatal telemetry `try/catch` so telemetry errors warn without rolling back committed resource rows.
  - Updated [src/services/activity-service.ts](file:///d:/Projects/DevVault/src/services/activity-service.ts) union types and labels (`"Explored"`, `"Favorited"`, `"Unpinned"`).
- **Avatar Removal (`avatarService.removeProfileAvatar`):**
  - Because Supabase PostgreSQL and Supabase Storage are separate services without distributed ACID transactions, this implementation does **not** claim cross-system atomicity. Instead, [src/services/avatar-service.ts](file:///d:/Projects/DevVault/src/services/avatar-service.ts) implements:
    1. Strict path ownership validation (rejects paths not prefixed with `${userId}/` with `42501` `RemotePersistenceError`).
    2. Pre-read snapshot of `(avatar_path, avatar_url)` on `public.profiles`.
    3. Profile clearance (`avatar_path: null, avatar_url: null`) followed by `supabase.storage.from("avatars").remove([previousPath])`.
    4. **Compensating Rollback on Storage Failure:** If Storage removal fails, immediately restores `(avatar_path, avatar_url)` in `public.profiles` and throws `RemotePersistenceError` so DB and Storage remain consistent and `SettingsView` preserves the avatar + shows `avatarError`.
    5. **Retryable Cleanup Queue on Dual Failure:** If both Storage removal AND compensating DB restore fail, records `previousPath` in per-user cleanup storage (`devvault-avatar-cleanup-${userId}`) for automatic retry via `flushPendingAvatarCleanup(userId)` on subsequent avatar saves or removals, and throws an explicit partial-failure error.

---

## 4. Verification Summary & Honest Environment Qualifications

### A. Static Analysis & Production Build Gates (Run After All Final Edits)
| Check Command | Result | Notes |
| :--- | :--- | :--- |
| `npm run type-check` (`tsc --noEmit`) | **Passed (0 errors)** | Executed after all WS1 review edits |
| `npm run lint` (`next lint`) | **Passed (0 ESLint warnings/errors)** | Executed after all WS1 review edits |
| `npm run build` (`next build`) | **Passed (7/7 pages compiled)** | Clean compilation (`13.6s`) after all WS1 review edits |

### B. Phase 08 WS1 Verification Suite (`scripts/verify-phase-08-ws1.js`)
Executed via `node scripts/verify-phase-08-ws1.js` (**31 passed, 0 failed**):
- **`[Static SQL]` (9 checks):** Historical migration preservation; `v_existing_row public.resources%ROWTYPE`; flat `row_to_json(v_existing_row)`; persisted tags/collections on UUID + URL duplicate branches without overwrites; `create_resource_atomic` `28000`/`42501`/`search_path`/grants; `search_user_resources` `search_path` + `PUBLIC`/`anon` revocations; non-destructive duplicate tag pre-check halting loudly (`23505`); replacement of non-unique `idx_tags_user_lower_name` with genuine `CREATE UNIQUE INDEX uq_tags_user_lower_name ON public.tags (user_id, lower(name))`; canonical `t.name` return in `create_resource_atomic`; and `activity_events FOR DELETE` RLS policy.
- **`[Unit]` (4 checks):** `unwrapAtomicRpcResource()`; `classifyDbError()` matrix (`unknown` → `retryable: false`); `isAuthSyncError`/`isTransientSyncError`; and `deriveUpdateActivityEventTypes()` (`EXPLORED`, `COMPLETED`, `FAVORITED`, `PINNED`/`UNPINNED`, `UPDATED`).
- **`[Unit / Mocked PostgREST / Storage / RPC]` (16 checks):** Executed compiled TypeScript modules via `jiti` against mocked Supabase PostgREST/Storage/RPC clients:
  - Fresh vs duplicate RPC hydration, legacy wrapper unwrapping, `23505` owned resolution vs cross-user rejection, RLS/validation rejection vs transient queueing, `PGRST202` fallback, `updateResource`/`deleteResource` & `collectionService`/`tagService` error propagation.
  - Concurrent `Promise.all([tagService.createTag("user-1", "React"), tagService.createTag("user-1", "react")])` interleaving race simulation returning identical canonical tag IDs with 1 tag row; `_createResourceLegacy` `23505` recovery preserving `resource_tags`.
  - `executeClearVault()` failing individually on each of `activity_events`, `resources`, `collections`, and `saved_searches` verifying local data is untouched and partial deletion messages name both cleared and failed tables, plus 4-table success cleanup.
  - `updateResource({ status: "Exploring" })` emitting `"EXPLORED"` cleanly with telemetry error; `avatarService.removeProfileAvatar` happy path, foreign-path rejection (`42501`), compensating DB restore on storage failure, and retryable cleanup tracking + flush on dual failure.
- **`[Static Contract]` (2 checks):** Verified `src/app/page.tsx` handler rollback/rethrow/`executeClearVault` wiring and `src/components/views/settings-view.tsx` `await onClearData?.()` + `clearVaultError` alert contract.

### C. Regression Suites (12/12 Passed After Review Corrections)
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

### D. Explicit Environment Limitations (Honest Qualification)
- **No Local PostgreSQL / Docker Engine Available:** `docker.exe` exists on the workstation, but the Docker Desktop daemon (`dockerDesktopLinuxEngine`) is not running, and standalone `psql` / `supabase` CLIs are not installed. Consequently, real two-transaction PostgreSQL concurrency execution (testing two simultaneous connections racing on `uq_tags_user_lower_name` inside PostgreSQL) could **not** run on this machine and is proven only by SQL definition review + Node mocked concurrency simulation.
- **No Live Hosted Supabase Execution & Unapplied Migrations:** `.env.local` is absent; neither [20261201000000_harden_atomic_and_search_rpcs.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql) nor [20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql) has been applied to Supabase Cloud.

---

## 5. Manual Owner Deployment & Live PostgreSQL Verification Checklist

1. **Apply Forward Migrations in Order:**
   - Apply [supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql), followed by [supabase/migrations/20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql](file:///d:/Projects/DevVault/supabase/migrations/20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql) (e.g., via `supabase db push` or SQL Editor).
   - If the pre-check raises `DB-05 migration halted: found X existing case-variant duplicate tag group(s)`, inspect the reported groups with the diagnostic `SELECT` playbook in the migration, reconcile `public.resource_tags` safely under owner supervision, and re-run.
2. **Verify Real PostgreSQL Unique Index & Two-Session Tag Concurrency (`DB-05`):**
   - Confirm `pg_indexes` lists `CREATE UNIQUE INDEX uq_tags_user_lower_name ON public.tags USING btree (user_id, lower(name))`.
   - Execute two concurrent authenticated requests creating `'React'` and `'react'` (`create_resource_atomic` / `tagService.createTag`); confirm exactly 1 tag row exists and both resources reference that canonical tag ID.
3. **Verify `DB-01`, `DB-03`, `DB-04`, `DB-06` Live:**
   - Retry `create_resource_atomic` by UUID and normalized URL (`is_duplicate: true`, flat `resource`, persisted tags/collection).
   - Confirm `anon` cannot execute `public.create_resource_atomic` or `public.search_user_resources`.
   - Confirm Clear Vault (`Delete vault`) removes `activity_events`, `resources`, `collections`, and `saved_searches` under authenticated RLS and preserves local data if any table delete fails.
   - Confirm status transitions to `"Exploring"` / `"Completed"` and bookmarking log `EXPLORED`, `COMPLETED`, and `FAVORITED` in `activity_events`, and verify avatar removal restores the profile or warns if storage fails.
4. **Pause Point:** Stop here and await owner review before starting Phase 08 Workstream 2.
