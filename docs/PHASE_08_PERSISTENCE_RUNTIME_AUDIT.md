# DevVault — Phase 08 Baseline Architecture Audit
## Persistence & Runtime Reliability

**Repository:** `arman080325/DevVault`  
**Audit Workstream:** Phase 08 Workstream 0 (Read-Only Baseline Architecture Audit)  
**Starting Checkpoint:** `feat/phase-06-backend-integrity` @ `c22b5c1`  
**Audit Branch:** `feat/phase-08-persistence-runtime-reliability`  
**Audit Mode:** Strictly Read-Only (no application source, schema, or configuration modifications)

---

## 1. Executive Summary

Phase 08 Workstream 0 establishes an evidence-based reliability baseline across DevVault's cloud persistence, client storage, offline synchronization, serverless/runtime API layer, authentication lifecycle, and long-term data model.

DevVault already possesses strong foundational safeguards built in Phases 02–07: Row Level Security (RLS) across all user tables, a transactional `public.create_resource_atomic` PostgreSQL RPC, user-partitioned `localStorage` keys with legacy quarantine, an IndexedDB offline capture queue (`devvault_pwa_db`), SSRF-hardened metadata fetching via Undici socket-level IP pinning, auth epoch cancellation (`authEpochRef`), and a security-denylisted PWA service worker (`public/sw.js`).

However, deep code and schema inspection identified **21 concrete reliability, concurrency, and consistency risks** (including **1 Critical** and **8 High** findings) that undermine durability and multi-tab / failure-mode correctness under real production conditions:

1. **Broken Duplicate-Return Path in `public.create_resource_atomic` (Critical):** On idempotent retry (`is_duplicate = TRUE`), `SELECT row_to_json(r.*) INTO v_existing_record` followed by `row_to_json(v_existing_record)` double-wraps the resource inside `{"row_to_json": {...}}` and contains a 3-into-2 `SELECT ... INTO` column mismatch, causing client `rpcResult.resource.id` resolution to evaluate to `undefined` on lost-response retries.
2. **Silently Swallowed Remote Persistence Errors & Unqueued Mutations (High):** `resourceService.updateResource`, `deleteResource`, and `collectionService.*` catch Supabase errors with `console.warn` without rethrowing, while still mutating local `partitionedStorage`—breaking optimistic rollback handlers in `src/app/page.tsx` and creating silent local/cloud divergence.
3. **Cross-Tab Offline Queue Race & Active-Lease Blindness (High):** `OfflineSyncService.isSyncing` is tab-local only, and `offlineQueueDB.getPendingForUser` returns `status === "syncing"` records without checking active `leaseExpiresAt`, allowing concurrent tabs to process the same queue items simultaneously.
4. **Offline Read Partition Bug in `savedSearchService` (High):** Calling `supabase.auth.getUser()` on every saved-search operation causes offline failures to resolve `userId = null`, silently switching an authenticated user's saved views read/write to the `guest` storage partition.
5. **Process-Local Serverless Rate Limiting & Metadata Caching (High):** `SlidingWindowRateLimiter` and `MetadataCache` rely solely on process-local `Map` state, resetting across serverless cold starts and horizontal instances; sequential provider fallbacks can accumulate up to 16s+ latency.
6. **Silent `localStorage` Quota Drops & Unbounded Migration Backups (High):** `safeSetItem()` ignores return values across all `partitionedStorage` setters while `migrationService` writes unpruned `devvault-backup-*` keys.
7. **Missing Auth-Epoch Guards on Mutations & Empty-Cloud State Leaks (High):** Async handlers (`handleSaveResource`, `handleImportData`) lack `authEpochRef` checks; `loadAccountData` retains `INITIAL_COLLECTIONS` when a fresh user has 0 cloud collections and retains stale UI resources when cloud resources are 0; `handleImportData` double-writes imported items into `partitionedStorage`.
8. **Missing IndexedDB `onversionchange`/`onblocked` & Sticky Degradation (Medium):** `hasIndexedDBFailed` permanently disables IndexedDB for the lifetime of a tab after a single transient error, and lack of `storage`/`BroadcastChannel` sync leaves concurrent tabs stale.

---

## 2. Starting Branch and Commit

| Attribute | Value |
|---|---|
| **Repository** | `arman080325/DevVault` |
| **Phase 07 Verified Checkpoint Branch** | `feat/phase-06-backend-integrity` |
| **Phase 07 Final Checkpoint Commit** | `c22b5c1` (`docs(phase-07): report final end-to-end integration and release readiness`) |
| **Remote Synchronization** | Verified synchronized with `origin/feat/phase-06-backend-integrity` prior to branching |
| **Phase 08 Branch Created** | `feat/phase-08-persistence-runtime-reliability` (branched from `c22b5c1`) |
| **Environment Note** | `.env.local` is absent on this workstation (`Test-Path .env.local` = `False`); `npm ci` / Node v22.17.1 present; sandbox restricts headless Chrome loopback port binding (`ENV-SANDBOX-01`). |

---

## 3. Current Architecture

DevVault is structured as a client-centric Next.js 15 App Router PWA backed directly by Supabase Cloud PostgreSQL and Supabase Auth (no runtime Prisma database engine; `prisma/schema.prisma` remains as an obsolete Phase 01 modeling artifact):

```text
+-----------------------------------------------------------------------------+
| Browser Client (React 19 SPA in src/app/page.tsx, Next.js 15 App Router)    |
|  - Auth & Epoch Guard: authEpochRef, activeUserIdRef, onAuthStateChange      |
|  - In-Memory Query Cache: ResourceQueryCache (LRU 50 entries, 2m TTL)        |
|  - User-Scoped Storage: partitionedStorage (devvault-cache-<uid>-* / guest)  |
|  - Durable Offline Queue: offlineQueueDB (IndexedDB devvault_pwa_db v1)      |
|  - Service Worker: public/sw.js (prod-only, network-only denylist for APIs)  |
+----------------------+------------------------------+-----------------------+
                       | HTTPS (Anon Key + JWT)       | HTTPS POST /api/metadata/extract
                       v                              v
+--------------------------------------+  +-----------------------------------+
| Supabase Cloud (PostgREST + Auth)    |  | Next.js Server Route Handler      |
|  - Tables: profiles, resources,      |  |  - Auth check (Bearer / Cookie)   |
|    collections, collection_resources,|  |  - Process-local rate limiter     |
|    tags, resource_tags,              |  |  - Process-local MetadataCache    |
|    activity_events, saved_searches   |  |  - Undici safeAgent (IP pinning)  |
|  - RPCs: create_resource_atomic,     |  |  - Providers: GitHub, YouTube,    |
|    search_user_resources             |  |    Instagram, Website             |
|  - Storage: avatars bucket           |  +-----------------------------------+
+--------------------------------------+
```

---

## 4. Database Persistence Findings

Inspected migrations (`001`–`010`, `20261118000000`, `20261122000000`, `20261127000000`, `20261128000000`, `20261129000000`), `src/lib/supabase/types.ts`, and all Supabase client services.

### DB-01 (CRITICAL): `create_resource_atomic` Duplicate Payload Double-Wrapping & Column Mismatch
- **Evidence:** [`supabase/migrations/20261128000000_create_resource_atomic.sql`](file:///d:/Projects/DevVault/supabase/migrations/20261128000000_create_resource_atomic.sql#L78-L127), [`src/services/resource-service.ts`](file:///d:/Projects/DevVault/src/services/resource-service.ts#L748-L767), [`src/services/offline-sync-service.ts`](file:///d:/Projects/DevVault/src/services/offline-sync-service.ts#L356-L386)
- **Details:**
  1. Lines 78–80 select **3 expressions** (`r.id, r.user_id, r.normalized_url`) into **2 variables** (`v_existing_id, v_existing_user_id`), leaving `r.normalized_url` without a destination variable.
  2. On both duplicate branches (matching `p_id` at lines 86–91 and matching `normalized_url` at lines 115–120), the function executes:
     ```sql
     SELECT row_to_json(r.*) INTO v_existing_record FROM public.resources r WHERE r.id = ...;
     RETURN jsonb_build_object('resource', row_to_json(v_existing_record), ...);
     ```
     Because `v_existing_record` is an untyped `RECORD` with one field named `row_to_json`, calling `row_to_json(v_existing_record)` wraps the row inside `{"row_to_json": { "id": "...", ... }}` (whereas the non-duplicate path at line 256 uses `v_resource_row public.resources%ROWTYPE` and returns the flat row).
  3. Consequently, on any lost-response retry or duplicate URL submission (`is_duplicate: true`), `rpcResult.resource` is truthy (`{ row_to_json: ... }`), **but `rpcResult.resource.id` is `undefined`**. `offlineSyncService.persistSingleRecord` (line 372) writes `remoteId: undefined` into local storage, `resourceService.createResource` (line 749) sets `created.remoteId = undefined`, and `migrationService` (line 355) sets `resolvedId = undefined`.
  4. Lines 92–94 and 121–123 also echo caller parameters (`p_tags`, `p_collection_id`, `p_collection_name`) instead of reading persisted DB associations.

### DB-02 (HIGH): Silently Swallowed Remote Failures Break Optimistic Rollbacks & Create Local/Cloud Split-Brain
- **Evidence:** [`src/services/resource-service.ts`](file:///d:/Projects/DevVault/src/services/resource-service.ts#L768-L1035), [`src/services/collection-service.ts`](file:///d:/Projects/DevVault/src/services/collection-service.ts#L82-L266), [`src/app/page.tsx`](file:///d:/Projects/DevVault/src/app/page.tsx#L777-L1074)
- **Details:**
  - `resourceService.createResource` (line 768) catches thrown errors (including non-`PGRST202` schema errors thrown at line 746) and logs `console.warn` only; execution then falls through to `if (userId && !remoteSaved)` (line 774), enqueueing permanent validation/constraint errors into `offlineQueueDB` for fruitless retries.
  - `resourceService._createResourceLegacy` (lines 915–917) swallows all exceptions at its outer `try/catch`, neutralizing `throw error` from lines 848/851/855.
  - `resourceService.updateResource` (lines 989–991) and `deleteResource` (lines 1031–1033) catch remote errors with `console.warn`, **never rethrow**, and proceed to mutate `partitionedStorage` (lines 995–1004, 1037–1043). Therefore, `try/catch` rollback handlers in `page.tsx` (`handleUpdateResource`, `handleDeleteResource`, `handleRemoveFromQueue`) **are dead error handlers** that never fire on remote DB failure.
  - `collectionService` (`createCollection`, `renameCollection`, `updateCollection`, `deleteCollection`, `addResourceToCollection`, `removeResourceFromCollection`) exhibits the same pattern: remote failures log a warning, update local cache anyway, and return cleanly so `page.tsx` displays success toasts (`"Shelf updated"`, `"Shelf deleted"`).

### DB-03 (HIGH): Non-Transactional Cloud Clear Vault (`handleClearData`) & Partial Purge
- **Evidence:** [`src/app/page.tsx`](file:///d:/Projects/DevVault/src/app/page.tsx#L1357-L1391)
- **Details:** `handleClearData` clears local React state, `partitionedStorage`, and `offlineQueueDB` *first*, then calls `Promise.allSettled([delete resources, delete collections])`. It never checks the settled statuses (`status === "rejected"` or Supabase `{ error }` objects—note Supabase PostgREST queries resolve with `{ error }` rather than rejecting!), never deletes remote `saved_searches` or `activity_events`, and never notifies the user if remote deletion failed. Deleted cloud records silently reappear on next login or refresh.

### DB-04 (MEDIUM): Search RPC `anon` Grant, Missing `search_path`, and Broken PostgREST Fallback Filters
- **Evidence:** [`supabase/migrations/010_pagination_performance.sql`](file:///d:/Projects/DevVault/supabase/migrations/010_pagination_performance.sql#L77-L256), [`src/services/resource-service.ts`](file:///d:/Projects/DevVault/src/services/resource-service.ts#L524-L596)
- **Details:**
  - `search_user_resources` grants `EXECUTE ... TO anon` (lines 254–256) and lacks `SET search_path = public, pg_temp` (unlike `create_resource_atomic` and `handle_new_user`).
  - In `resourceService.searchResourcesPaginated`, if `search_user_resources` errors or is unavailable, the fallback PostgREST query (`lines 540–596`) completely omits `criteria.collection` and `criteria.tags`, returning un-scoped results across all collections and tags while claiming to match the filtered criteria.

### DB-05 (MEDIUM): `create_resource_atomic` Tag Case-Sensitivity Race & Missing Offline Collection Reconciliation
- **Evidence:** [`supabase/migrations/20261128000000_create_resource_atomic.sql`](file:///d:/Projects/DevVault/supabase/migrations/20261128000000_create_resource_atomic.sql#L179-L228)
- **Details:**
  - `public.tags` enforces case-sensitive `CONSTRAINT uq_user_tag_name UNIQUE (user_id, name)` while `create_resource_atomic` queries `lower(t.name) = lower(v_clean_tag)` before `INSERT ... ON CONFLICT (user_id, name)`. Concurrent insertions differing only in case (`"React"` vs `"react"`) bypass conflict detection and create case-duplicate tags.
  - Collection resolution (lines 215–221) does not auto-create collections; if a user creates a collection offline and captures a resource into it before reconnecting, `collectionService.createCollection` does not queue the collection in `offlineQueueDB`, so `create_resource_atomic` silently skips linking the resource to that shelf upon sync.

### DB-06 (MEDIUM): Non-Atomic Two-Step Updates & Partial Activity Logging
- **Evidence:** [`src/services/resource-service.ts`](file:///d:/Projects/DevVault/src/services/resource-service.ts#L960-L988), [`src/services/collection-service.ts`](file:///d:/Projects/DevVault/src/services/collection-service.ts#L73-L81), [`src/services/avatar-service.ts`](file:///d:/Projects/DevVault/src/services/avatar-service.ts#L228-L246)
- **Details:**
  - `updateResource` executes the `resources` `UPDATE` and `activity_events` `INSERT` in two separate HTTP calls; failure on the activity insert throws after the resource is already mutated, and `FAVORITED` / `EXPLORED` event types in `activity_events_event_type_check` are never emitted by `updateResource` (only `COMPLETED`, `PINNED`, `UNPINNED`, `UPDATED`).
  - `avatarService.removeProfileAvatar` clears `profiles` first and attempts storage deletion second (non-transactional; storage deletion failure leaves an orphaned file in the `avatars` bucket).

### DB-07 (LOW): `Database["public"]["Functions"]` & `ResourceRow` Type Completeness Gaps
- **Evidence:** [`src/lib/supabase/types.ts`](file:///d:/Projects/DevVault/src/lib/supabase/types.ts#L396-L398), [`src/services/resource-service.ts`](file:///d:/Projects/DevVault/src/services/resource-service.ts#L451-L453)
- **Details:** `Database["public"]["Functions"]` is empty (`never`), forcing unsafe `(supabase.rpc as any)` and `(supabase.from(...) as any)` casts across services (`resource-service.ts`, `collection-service.ts`, `tag-service.ts`, `migration-service.ts`, `offline-sync-service.ts`, `auth-service.ts`, `page.tsx`), bypassing TypeScript compile-time parameter verification.

---

## 5. Local Storage and IndexedDB Findings

Inspected [`src/lib/storage/partitioned-storage.ts`](file:///d:/Projects/DevVault/src/lib/storage/partitioned-storage.ts), [`src/lib/offline/offline-queue-db.ts`](file:///d:/Projects/DevVault/src/lib/offline/offline-queue-db.ts), [`src/lib/cache/resource-cache.ts`](file:///d:/Projects/DevVault/src/lib/cache/resource-cache.ts), and [`src/services/saved-search-service.ts`](file:///d:/Projects/DevVault/src/services/saved-search-service.ts).

### LS-01 (HIGH): `savedSearchService` Switches Authenticated Offline Users to Guest Partition
- **Evidence:** [`src/services/saved-search-service.ts`](file:///d:/Projects/DevVault/src/services/saved-search-service.ts#L179-L236)
- **Details:** `resolveAuthenticatedUserId(userId)` ignores the `userId` parameter whenever `getBrowserSupabase()` is configured and invokes `await supabase.auth.getUser()` on *every* read/create/update/delete/usage call. When offline or during a transient auth network error, `getUser()` returns `{ data: { user: null }, error }` and `resolveAuthenticatedUserId` returns `null` (line 190). Subsequent callers execute `getLocalSavedSearches(null)` (line 210), reading/writing the **guest** partition (`devvault-guest-saved-searches`) instead of the authenticated user's partition (`devvault-cache-${userId}-saved-searches`)! Also line 10 exports an unused `LOCAL_SAVED_SEARCHES_KEY = "devvault-local-saved-searches"`.

### LS-02 (HIGH): Ignored `localStorage` Quota Errors & Unpruned Migration Backups
- **Evidence:** [`src/lib/storage/partitioned-storage.ts`](file:///d:/Projects/DevVault/src/lib/storage/partitioned-storage.ts#L92-L109), [`src/services/migration-service.ts`](file:///d:/Projects/DevVault/src/services/migration-service.ts#L177-L192)
- **Details:**
  - `safeSetItem()` catches `QuotaExceededError` and returns `false`, but all callers (`setUserResources`, `setUserCollections`, `setUserSavedSearches`, `setUserProfile`, `markGuestDataMigratedTo`) discard the return value. In-memory React state continues appearing saved while disk persistence silently drops.
  - `migrationService.migrateLocalToCloud` writes `devvault-backup-${userId}-${Date.now()}` directly to `localStorage` on every invocation without a TTL, retention cap, or cleanup in `clearUserData`/`clearUserCache`.

### LS-03 (HIGH): `handleImportData` Doubles Storage Writes & Lacks Sync Failure Visibility
- **Evidence:** [`src/app/page.tsx`](file:///d:/Projects/DevVault/src/app/page.tsx#L1281-L1319)
- **Details:** `handleImportData` writes `mergedResources` to `partitionedStorage` (line 1288), then triggers a fire-and-forget async loop calling `resourceService.createResource(authUser.id, ...)` for every imported resource (line 1297). Because `createResource` unconditionally prepends `[created, ...existing]` into `partitionedStorage` (line 793), every imported item is written to `localStorage` **twice**, inflating local storage footprint and creating duplicate local cache entries with differing IDs (`candidateId` vs newly generated `clientUuid`).

### LS-04 (MEDIUM): `offlineQueueDB` Sticky Degradation Flag & Missing Multi-Tab Schema/Upgrade Handlers
- **Evidence:** [`src/lib/offline/offline-queue-db.ts`](file:///d:/Projects/DevVault/src/lib/offline/offline-queue-db.ts#L43-L84)
- **Details:**
  - `hasIndexedDBFailed` (line 43) becomes `true` permanently on any single `openDB()` failure (line 80), forcing all subsequent reads/writes into volatile `memoryStore` for the remainder of the session even after temporary I/O contention clears.
  - `openDB()` opens and closes a new `IDBDatabase` handle per operation without `request.onblocked` or `db.onversionchange` handlers. Any future `DB_VERSION > 1` migration will deadlock silently if another DevVault tab remains open.
  - `enqueue()` also returns `record` when writing to `memoryStore` on IndexedDB write failure (lines 142–145), while `getPendingForUser` checks `isIndexedDBAvailable()`—which remains `true` if `put()` failed rather than `openDB()` failing (`hasIndexedDBFailed` is NOT set in the `put` catch at line 142!). Consequently, items written to `memoryStore` on `put()` quota/transaction failure become invisible to `getPendingForUser()`!

### LS-05 (MEDIUM): Cross-Tab Cache & State Divergence (`ResourceQueryCache`, `localStorage`, Theme)
- **Evidence:** [`src/lib/cache/resource-cache.ts`](file:///d:/Projects/DevVault/src/lib/cache/resource-cache.ts#L29-L198), [`src/app/page.tsx`](file:///d:/Projects/DevVault/src/app/page.tsx#L151-L191)
- **Details:**
  - `ResourceQueryCache` holds an in-memory 50-entry / 2-minute TTL LRU cache per tab. Neither `storage` events nor `BroadcastChannel` propagate mutations or cache invalidations across open tabs.
  - `devvault-theme`, `devvault-font-preference`, `devvault-density`, `devvault-default-status`, `devvault-digest-schedule`, and `devvault-view-mode` remain unpartitioned global `localStorage` keys across accounts (though `SettingsView` reads them).

---

## 6. Offline and Network Reliability Findings

Inspected [`src/services/offline-sync-service.ts`](file:///d:/Projects/DevVault/src/services/offline-sync-service.ts), [`src/lib/offline/offline-queue-db.ts`](file:///d:/Projects/DevVault/src/lib/offline/offline-queue-db.ts), and [`src/app/page.tsx`](file:///d:/Projects/DevVault/src/app/page.tsx#L460-L524).

### NET-01 (HIGH): `getPendingForUser` Ignores Active Leases & Multi-Tab Concurrent Replay
- **Evidence:** [`src/lib/offline/offline-queue-db.ts`](file:///d:/Projects/DevVault/src/lib/offline/offline-queue-db.ts#L152-L182), [`src/services/offline-sync-service.ts`](file:///d:/Projects/DevVault/src/services/offline-sync-service.ts#L62-L210)
- **Details:**
  1. `OfflineSyncService.isSyncing` is an in-memory per-tab boolean; two open tabs run `synchronize(userId)` concurrently whenever both receive `online` events or mount while online.
  2. `offlineQueueDB.getPendingForUser` filters only `r.status !== "completed"` (`offline-queue-db.ts:169`)—it **does not filter out `status === "syncing"` records with an unexpired `leaseExpiresAt > Date.now()`**.
  3. Thus, Tab B acquires the exact same `syncing` record Tab A is actively uploading, overwrites `leaseExpiresAt` and `attemptCount`, and races a second `create_resource_atomic` RPC call. Combined with `DB-01` (broken `is_duplicate` JSON return), concurrent replay corrupts `remoteId` in local storage.

### NET-02 (HIGH): Failed Offline Queue Items Trap UI in Perpetual `"syncing"` State & Drop `isPendingSync` Updates
- **Evidence:** [`src/services/offline-sync-service.ts`](file:///d:/Projects/DevVault/src/services/offline-sync-service.ts#L96-L104), [`src/app/page.tsx`](file:///d:/Projects/DevVault/src/app/page.tsx#L495-L523)
- **Details:**
  - `getPendingCount(userId)` counts `r.status === "pending" || r.status === "failed"` (`offline-sync-service.ts:100`). In `page.tsx:518`, `if (pendingSyncCount > 0) return "syncing";`. When a queued record permanently fails (`status: "failed"`, e.g. invalid title or 5 exhausted attempts), `pendingSyncCount` stays `> 0`, causing the sync badge in `AppShell` to display `"syncing"` indefinitely with no error toast or retry/discard UI.
  - Conversely, when `offlineSyncService.persistSingleRecord` *succeeds*, it updates `partitionedStorage` (`offline-sync-service.ts:361-383`) but never triggers a React `setResources()` reload in `page.tsx`, so cards keep `isPendingSync: true` and stale client timestamps in memory until manual refresh.

### NET-03 (MEDIUM): Offline Sync Covers Only Creation; Updates, Deletes, and Collections Are Dropped Offline
- **Evidence:** [`src/services/resource-service.ts`](file:///d:/Projects/DevVault/src/services/resource-service.ts#L921-L1047), [`src/services/collection-service.ts`](file:///d:/Projects/DevVault/src/services/collection-service.ts#L47-L267)
- **Details:** Only `createResource` enqueues to `offlineQueueDB`. Editing notes, toggling bookmark/status, deleting resources, or creating/renaming/deleting collections while offline mutates `localStorage` only, fails silently remotely (`DB-02`), and is lost on next `loadAccountData` cloud hydration.

### NET-04 (MEDIUM): Non-UUID Fallback IDs Lose Idempotency Key Compatibility & Offline Navigation Trap
- **Evidence:** [`src/services/resource-service.ts`](file:///d:/Projects/DevVault/src/services/resource-service.ts#L670-L672), [`src/services/offline-sync-service.ts`](file:///d:/Projects/DevVault/src/services/offline-sync-service.ts#L303-L309), [`public/sw.js`](file:///d:/Projects/DevVault/public/sw.js#L22-L202), [`src/app/offline/page.tsx`](file:///d:/Projects/DevVault/src/app/offline/page.tsx#L100-L102)
- **Details:**
  - If `crypto.randomUUID` is unavailable, `res_${Date.now()}_...` fails `isValidUuid()`, making `offlineSyncService` pass `p_id: null` and falling back strictly to `normalized_url`.
  - `public/sw.js` does not cache `/` (the app shell), only `/offline`. Navigating to `/` offline redirects to `/offline`, whose `"Return to Vault"` `<Link href="/">` loops back to `/offline` while disconnected.

---

## 7. Serverless and Runtime Findings

Inspected [`src/app/api/metadata/extract/route.ts`](file:///d:/Projects/DevVault/src/app/api/metadata/extract/route.ts), [`src/lib/metadata/rate-limiter.ts`](file:///d:/Projects/DevVault/src/lib/metadata/rate-limiter.ts), [`src/lib/metadata/metadata-cache.ts`](file:///d:/Projects/DevVault/src/lib/metadata/metadata-cache.ts), [`src/lib/metadata/safe-fetch.ts`](file:///d:/Projects/DevVault/src/lib/metadata/safe-fetch.ts), [`src/lib/metadata/extractor.ts`](file:///d:/Projects/DevVault/src/lib/metadata/extractor.ts), providers, and client/server Supabase factories.

### RT-01 (HIGH): Process-Local Rate Limiting & Cache Fail Across Serverless Instances and Cold Starts
- **Evidence:** [`src/lib/metadata/rate-limiter.ts`](file:///d:/Projects/DevVault/src/lib/metadata/rate-limiter.ts#L14-L93), [`src/lib/metadata/metadata-cache.ts`](file:///d:/Projects/DevVault/src/lib/metadata/metadata-cache.ts#L86-L183), [`src/app/api/metadata/extract/route.ts`](file:///d:/Projects/DevVault/src/app/api/metadata/extract/route.ts#L67-L88)
- **Details:**
  - `metadataRateLimiter` stores sliding-window timestamps in a per-process `Map<string, number[]>`. In multi-instance or ephemeral serverless deployments (Vercel, Cloud Run, AWS Lambda), requests hit separate warm instances or cold-started containers, bypassing the `30 req / 60s` limit and producing contradictory `X-RateLimit-*` headers.
  - `metadataCache` uses a per-process `Map<string, CacheEntry>` with no in-flight request deduplication (`inFlightPromises`), allowing concurrent burst requests for the same URL to bypass cache and strike external providers simultaneously.

### RT-02 (HIGH): Sequential Multi-Provider Timeout Stacking Exceeds Default Serverless Function Limits
- **Evidence:** [`src/lib/metadata/safe-fetch.ts`](file:///d:/Projects/DevVault/src/lib/metadata/safe-fetch.ts#L43), [`src/lib/metadata/providers/youtube.provider.ts`](file:///d:/Projects/DevVault/src/lib/metadata/providers/youtube.provider.ts#L85-L151), [`src/lib/metadata/providers/github.provider.ts`](file:///d:/Projects/DevVault/src/lib/metadata/providers/github.provider.ts#L145-L176), [`src/lib/metadata/extractor.ts`](file:///d:/Projects/DevVault/src/lib/metadata/extractor.ts#L130-L179), [`src/app/api/metadata/extract/route.ts`](file:///d:/Projects/DevVault/src/app/api/metadata/extract/route.ts)
- **Details:**
  - Each `safeFetch` / `safeFetchJson` call resets its own `6000ms` budget rather than sharing a request-level `AbortSignal` / overall deadline across hops and fallbacks.
  - `YouTubeProvider.extract()` can wait `6000ms` (oEmbed) + `4000ms` (YouTube API v3) + `6000ms` (website fallback) = **16 seconds** sequentially; `GitHubProvider` + `MetadataExtractor` fallback can wait `5000ms` + `6000ms` = **11+ seconds**.
  - On standard 10s serverless timeouts, the runtime kills the handler before returning structured error JSON. Furthermore, `/api/metadata/extract/route.ts` does not declare `export const runtime = "nodejs"` or `export const maxDuration` despite depending on Node `dns` and `net`.

### RT-03 (MEDIUM): Socket/Body Resource Leaks on Error Paths & Non-Timeout Network Errors Returned as 500
- **Evidence:** [`src/lib/metadata/safe-fetch.ts`](file:///d:/Projects/DevVault/src/lib/metadata/safe-fetch.ts#L211-L292, L458-L545)
- **Details:**
  - When `safeFetch` or `safeFetchJson` throws on redirect limits, non-OK HTTP status, invalid `Content-Type`, or excessive `Content-Length`, `response.body?.cancel()` is never called, leaving underlying Undici HTTP/1.1/2 streams undrained.
  - Network errors such as `ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, or TLS validation errors are not wrapped in `MetadataError` subclasses (`safe-fetch.ts:224` only handles `ENOTFOUND` and `AbortError`), causing `/api/metadata/extract/route.ts` to emit opaque HTTP 500 `INTERNAL_ERROR`.

### RT-04 (MEDIUM): Non-Production Auth Bypass Token & Build-Time Env Var Inlining
- **Evidence:** [`src/app/api/metadata/extract/route.ts`](file:///d:/Projects/DevVault/src/app/api/metadata/extract/route.ts#L37-L41), [`src/components/modals/quick-capture-modal.tsx`](file:///d:/Projects/DevVault/src/components/modals/quick-capture-modal.tsx#L258-L261), [`src/lib/supabase/client.ts`](file:///d:/Projects/DevVault/src/lib/supabase/client.ts#L27-L32)
- **Details:**
  - Checking `process.env.NODE_ENV !== "production"` for `Bearer devvault-test-token` disables authentication in any non-production preview/staging build if `NODE_ENV` is set to `development` or `test`.
  - `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are inlined into client JS at `next build` time; building without them permanently disables cloud sync regardless of runtime container env vars.

---

## 8. Authentication and Session Findings

Inspected [`src/app/page.tsx`](file:///d:/Projects/DevVault/src/app/page.tsx#L117-L622), [`src/services/auth-service.ts`](file:///d:/Projects/DevVault/src/services/auth-service.ts), and [`src/components/auth/auth-modal.tsx`](file:///d:/Projects/DevVault/src/components/auth/auth-modal.tsx).

### AUTH-01 (HIGH): Un-Epoched User Mutation Handlers & Async State Leaks Across Account Switches
- **Evidence:** [`src/app/page.tsx`](file:///d:/Projects/DevVault/src/app/page.tsx#L717-L838, L1293-L1319)
- **Details:** While `loadAccountData`, `loadGuestData`, and `handleRunMigration` correctly capture and check `authEpochRef.current`, mutation handlers (`handleSaveResource`, `handleUpdateResource`, `handleDeleteResource`, `handleCreateCollection`, `handleUpdateCollection`, `handleDeleteCollection`, `handleImportData`) **do not check `authEpochRef`**. If an account switch or sign-out occurs while `createResource` or `fetchCollections` is in flight, the resolution mutates the *newly active* account's React state (`setResources`, `setCollections`, `setPendingSyncCount`) and `partitionedStorage`.

### AUTH-02 (HIGH): Empty Cloud Vault Retains Demo Fixtures & Deleted Guest Vault Resurrects Demo Fixtures
- **Evidence:** [`src/app/page.tsx`](file:///d:/Projects/DevVault/src/app/page.tsx#L196-L200, L225-L253, L547-L551)
- **Details:**
  - `loadAccountData` sets `setCollections(cachedCols.length > 0 ? cachedCols : INITIAL_COLLECTIONS)` (line 226) and only replaces collections `if (cloudCollections.length > 0)` (line 251). A brand-new authenticated user with 0 collections—or an existing user who deleted their last collection—sees hardcoded demo shelves (`"Frontend inspiration"`, `"Backend engineering"`, etc.). Similarly, if a user deletes all remote resources on another device (`cloudResources === []`), line 248 (`if (cloudResources.length > 0)`) leaves stale `cachedRes` visible in React state.
  - `loadGuestData` uses `guestRes.length > 0 ? guestRes : INITIAL_FIGMA_RESOURCES` (line 197), meaning running `"Delete all vault data"` as a guest (`partitionedStorage.clearUserData` sets `[]`) causes `INITIAL_FIGMA_RESOURCES` and `INITIAL_COLLECTIONS` to resurrect on the next browser refresh.

### AUTH-03 (MEDIUM): Concurrent Hydration & Offline Queue Replay Race + Recovery Modal State
- **Evidence:** [`src/app/page.tsx`](file:///d:/Projects/DevVault/src/app/page.tsx#L292, L486-L512), [`src/components/auth/auth-modal.tsx`](file:///d:/Projects/DevVault/src/components/auth/auth-modal.tsx#L597-L613)
- **Details:**
  - Mounting with an active session runs `loadAccountData` (`fetchResources`) in parallel with the `[authUser]` effect's `offlineSyncService.synchronize(authUser.id)`. Both race to write `partitionedStorage.setUserResources(userId, ...)`.
  - In `AuthModal`, clicking `"Back to Sign in"` while in `"update-password"` mode leaves `isPasswordRecoveryActiveRef.current = true` and keeps the temporary Supabase recovery session active in `page.tsx`.
  - Clicking `"Later"` / close on the migration banner saves `devvault-dismiss-sync-banner` in `sessionStorage`, while `page.tsx:520` still marks topbar `syncStatus` as `"local"` instead of `"synced"`.

---

## 9. Data Model and Long-Term Reliability Findings

Inspected [`src/data/figmaResources.ts`](file:///d:/Projects/DevVault/src/data/figmaResources.ts), [`src/services/activity-service.ts`](file:///d:/Projects/DevVault/src/services/activity-service.ts), [`src/lib/validation.ts`](file:///d:/Projects/DevVault/src/lib/validation.ts), [`src/components/resources/add-resource-modal.tsx`](file:///d:/Projects/DevVault/src/components/resources/add-resource-modal.tsx), and [`prisma/schema.prisma`](file:///d:/Projects/DevVault/prisma/schema.prisma).

### DM-01 (MEDIUM): Singular String Collection Reference vs Relational M:N `collection_resources`
- **Evidence:** [`src/data/figmaResources.ts`](file:///d:/Projects/DevVault/src/data/figmaResources.ts#L16), [`src/services/resource-service.ts`](file:///d:/Projects/DevVault/src/services/resource-service.ts#L202, L501, L619), [`supabase/migrations/20261118000000_devvault_schema_and_rls.sql`](file:///d:/Projects/DevVault/supabase/migrations/20261118000000_devvault_schema_and_rls.sql#L114-L120)
- **Details:** The database supports many-to-many `collection_resources`, whereas `FigmaResource` only stores a single optional string `collection?: string` (`r.collection_resources?.[0]?.collections?.name`). Multi-collection memberships are silently truncated on read, and renames/deletes rely on exact case-sensitive string matching (`r.collection === oldName`) in local storage rather than collection UUIDs.

### DM-02 (MEDIUM): `activityService.calculateInsights` Parses Localized `saved` Strings Instead of `createdAt`
- **Evidence:** [`src/services/activity-service.ts`](file:///d:/Projects/DevVault/src/services/activity-service.ts#L114-L152)
- **Details:** `monthlyGrowth` checks `r.saved === "Today"` or substring matching `currentMonthPrefix` (`"Dec"`) on the formatted display string rather than `r.createdAt` ISO timestamps, causing prior-year resources from the same calendar month (e.g., `"Dec 3, 2025"`) to be counted as current-month growth. `rhythmBars` returns synthetic bars scaled by `totalSaved` rather than real chronological activity.

### DM-03 (MEDIUM): Unversioned Backup Format, `url` Normalization Drift, and Dropped `imageUrl` on Import
- **Evidence:** [`src/app/page.tsx`](file:///d:/Projects/DevVault/src/app/page.tsx#L1077-L1239)
- **Details:** `handleExportData` produces unversioned JSON (`{ resources, collections, userProfile }`), and `handleImportData` normalizes URLs using `url.toLowerCase().replace(/\/$/, "")` instead of `normalizeUrl()` (which strips scheme/www quirks consistently with PostgreSQL `normalized_url`), drops `imageUrl` during sanitization (`lines 1213-1234`), and sets `saved: "Just now"` instead of `formatDisplayDate(createdAt)`.

### DM-04 (LOW): Schema/Vocabulary Fragmentation & Obsolete Prisma Artifacts
- **Evidence:** [`prisma/schema.prisma`](file:///d:/Projects/DevVault/prisma/schema.prisma), [`src/lib/validation.ts`](file:///d:/Projects/DevVault/src/lib/validation.ts), [`src/components/modals/quick-capture-modal.tsx`](file:///d:/Projects/DevVault/src/components/modals/quick-capture-modal.tsx#L10-L20), [`src/components/views/library-view.tsx`](file:///d:/Projects/DevVault/src/components/views/library-view.tsx#L269-L276)
- **Details:** `prisma/schema.prisma` and `src/lib/validation.ts` (consumed by unused/legacy `AddResourceModal`) define incompatible statuses (`INBOX/SAVED/ARCHIVED` vs `"To explore"/"Exploring"/"Completed"`), while `QuickCaptureModal` and `LibraryView` define distinct hardcoded default category lists.

---

## 10. Failure Scenario Matrix

| # | Scenario | Existing Protection | Actual Implementation Evidence | Remaining Failure Mode | Severity | Recommended Remediation | Live Verification Necessary? |
|---|---|---|---|---|---|---|---|
| 1 | **Browser refresh during resource creation** | `createResource` enqueues to IndexedDB + writes `partitionedStorage`; `recoverStaleSyncingRecords` reclaims expired leases on mount. | `resource-service.ts:773-794`; `offline-queue-db.ts:297-349` | If refresh aborts mid-RPC *after* server commit (`p_id` persisted) before `remoteSaved=true`, item isn't in queue yet (or if queued first, retry hits broken `DB-01` duplicate JSON). Quota error drops local write silently (`LS-02`). | **High** | Fix `DB-01` duplicate return; optionally enqueue before RPC (write-ahead log) and delete on commit; surface `safeSetItem` quota failures. | Yes (browser + network kill) |
| 2 | **Browser closes while offline items are queued** | Durable IndexedDB (`devvault_pwa_db`) persists queue records across restarts; `memoryStore` fallback if IDB blocked. | `offline-queue-db.ts:58-147` | If single `openDB` failed once (`hasIndexedDBFailed=true`), fallback `memoryStore` loses all queued items on tab close (`LS-04`). Offline updates/deletes aren't queued (`NET-03`). | **High** | Remove sticky `hasIndexedDBFailed` lock; warn users clearly on `memoryStore`; queue offline mutations (`UPDATE`/`DELETE`). | Yes (IndexedDB browser close/reopen) |
| 3 | **Network disconnects after database commit but before response** | `create_resource_atomic` checks `p_id` and `(user_id, normalized_url)` idempotency; `offlineSyncService` catches network error as transient (`isTransientSyncError`). | `20261128000000_create_resource_atomic.sql:77-128`; `offline-sync-service.ts:244-254, 349` | **BROKEN ON RETRY (`DB-01`):** RPC duplicate path returns `{"row_to_json": {...}}` and 3-into-2 `SELECT INTO`, yielding `rpcResult.resource.id === undefined` and corrupting `remoteId` in local cache. | **Critical** | Fix PL/pgSQL `v_existing_record` to typed `public.resources%ROWTYPE` and fix 3-into-2 `SELECT INTO`. Verify against live PG. | **Yes (live Supabase RPC retry)** |
| 4 | **Supabase temporarily becomes unavailable (502/503/offline)** | `fetchResources`/`fetchCollections` fall back to `partitionedStorage`; `offlineSyncService` applies exponential backoff + jitter (1s–60s, max 5 attempts). | `resource-service.ts:209-212`; `offline-sync-service.ts:245-254` | `updateResource`/`deleteResource`/`collectionService` swallow errors (`DB-02`), giving false success and skipping queue; `savedSearchService` falls back to **guest** partition (`LS-01`); max 5 attempts stops retrying until manual reload (`NET-02`). | **High** | Rethrow remote errors or enqueue mutations; fix `savedSearchService` fallback userId; add retry scheduling & clear `error` status UI. | Yes (simulated 503 against client) |
| 5 | **User signs out during synchronization** | `handleSignOut` increments `authEpochRef`, calls `offlineSyncService.cancel()`, clears `authUser`, invalidates `resourceCache`, loads guest data; sync loop re-checks session before each item. | `page.tsx:530-566`; `offline-sync-service.ts:70-73, 175-203` | In-flight `handleSaveResource` or `handleImportData` promises lack `authEpochRef` checks (`AUTH-01`), mutating guest React state if resolving after sign-out. | **High** | Propagate `authEpochRef` guards to all async handlers in `page.tsx`; abort `importData` loop on epoch mismatch. | No (lifecycle + unit test; optional browser check) |
| 6 | **User switches accounts during pending asynchronous work** | `loadAccountData`, `loadGuestData`, `handleRunMigration` check `authEpochRef`; `partitionedStorage` isolates per-user keys; `offlineQueueDB` scopes by `ownerUserId`. | `page.tsx:212-261, 568-622`; `partitioned-storage.ts:116-124` | `handleSaveResource`, `handleUpdateResource`, `handleDeleteResource`, `handleImportData` lack `authEpochRef` checks (`AUTH-01`); `ResourceQueryCache` isn't cleared for User A if `authUser` flips directly without explicit `invalidateCache` in non-signout paths. | **High** | Add epoch checks to all mutation handlers; clear previous user's in-memory cache on any identity change. | Yes (2 real test accounts) |
| 7 | **Two tabs synchronize the same queue** | `create_resource_atomic` has server-side `p_id` & `(user_id, normalized_url)` checks; `recoverStaleSyncingRecords` uses 45s `leaseExpiresAt`. | `offline-sync-service.ts:121, 157, 206`; `offline-queue-db.ts:168-170, 297-349` | `isSyncing` is per-tab memory only; `getPendingForUser` returns `status === "syncing"` even with unexpired leases (`NET-01`), causing parallel RPC races; `ResourceQueryCache` and React state diverge across tabs (`LS-05`). | **High** | Filter active unexpired `syncing` leases in `getPendingForUser`; add Web Locks (`navigator.locks`) or `BroadcastChannel` queue lock + cross-tab state sync. | Yes (2-tab browser offline->online test) |
| 8 | **Browser storage quota is exceeded** | `safeSetItem` catches `QuotaExceededError` / `NS_ERROR_DOM_QUOTA_REACHED` and logs warning instead of crashing. | `partitioned-storage.ts:92-109`; `migration-service.ts:177-192` | `safeSetItem` return value is ignored everywhere (`LS-02`); unpruned `devvault-backup-*` keys accelerate exhaustion; `offlineQueueDB.enqueue` does not check quota/evict completed records automatically. | **High** | Surface quota errors to UI toast/banner; prune `devvault-backup-*` (keep latest 1 or auto-expire); enforce cache size caps. | No (quota mock/Chrome storage limit test) |
| 9 | **IndexedDB becomes unavailable** | `isIndexedDBAvailable()` falls back to `memoryStore`; `handleSaveResource` checks `offlineQueueDB.isDurable()` and warns user. | `offline-queue-db.ts:43-56, 126-146`; `page.tsx:734-738` | `hasIndexedDBFailed` stays permanently `true` after one failure; if `openDB` succeeds but `store.put` fails (`line 142`), item enters `memoryStore` while `isIndexedDBAvailable()` stays `true`—making the item invisible to `getPendingForUser()` (`LS-04`). | **Medium** | Flip `hasIndexedDBFailed` consistently or probe recovery; unify memory/IDB read fallback when put degrades. | No (unit/browser private-mode simulation) |
| 10 | **Local cache becomes stale after a remote mutation** | `resourceCache.invalidateUser(userId)` runs on local mutations; Tier 1 search reconciles local `resources` mutations against remote search slice. | `resource-cache.ts:148-162`; `library-view.tsx:519-604` | When remote cloud has `0` resources or `0` collections (deleted from another device), `loadAccountData` ignores empty arrays (`page.tsx:248-253`), leaving stale items / `INITIAL_COLLECTIONS` visible (`AUTH-02`); `offlineSyncService` updates `partitionedStorage` without refreshing React state (`NET-02`); multi-tab caches aren't invalidated (`LS-05`). | **High** | Unconditionally apply `cloudResources` and `cloudCollections` (even when `[]`) on successful fetch; emit synced resource updates to `page.tsx`; broadcast cross-tab invalidations. | Yes (2-device / 2-tab verification) |
| 11 | **Serverless instance restarts during work** | Metadata extraction is stateless HTTP (`POST`); database mutations persist directly to Supabase PostgreSQL. | `route.ts:27-161`; `rate-limiter.ts`; `metadata-cache.ts` | Process-local `metadataRateLimiter` & `metadataCache` reset completely on restart or horizontal scale (`RT-01`), allowing rate-limit bypass and cache misses. | **High** | Document/upgrade rate-limit & cache boundary (e.g. Supabase/Upstash-backed or edge rate-limiting when scaled beyond single instance). | Yes (multi-instance deploy check) |
| 12 | **Metadata provider times out** | `safeFetch`/`safeFetchJson` enforce 6000ms abort timers; `YouTubeProvider`/`GitHubProvider`/`MetadataExtractor` catch errors and fall back cleanly. | `safe-fetch.ts:43, 189-192`; `extractor.ts:130-179` | Stacked sequential calls (`oEmbed` 6s + `API v3` 4s + `website` 6s = 16s) lack an overall request budget (`RT-02`), risking platform 10s serverless timeout `504`s; aborted responses don't cancel bodies (`RT-03`). | **High** | Thread shared `AbortController` / total request deadline (`<= 8000ms`) across providers & fallbacks; set `maxDuration` and cancel unread streams. | Yes (slow/tarpit endpoint mock + deploy test) |
| 13 | **Imported backup contains legacy or malformed records** | `handleImportData` checks `.json`, catches `JSON.parse` error, filters missing title/url, clamps progress, validates UUIDs and collection tones. | `page.tsx:1089-1355` | `handleImportData` normalizes URLs differently from `normalizeUrl()`, drops `imageUrl` (`LS-03`/`DM-03`), sets `saved: "Just now"`, and triggers un-awaited cloud `createResource` writes that double-write local cache (`LS-03`). | **Medium** | Reuse `normalizeUrl()`, preserve `imageUrl`, avoid duplicate local write during cloud persist loop, add `schemaVersion` to exports. | No (unit/integration suite) |
| 14 | **Database schema changes while an older client remains open** | `create_resource_atomic` falls back cleanly on `PGRST202`; `ServiceWorkerRegister` detects `updatefound` and prompts user to reload via `SKIP_WAITING`. | `offline-sync-service.ts:338-346`; `service-worker-register.tsx:45-80` | `search_user_resources` fallback omits `collection` & `tags` (`DB-04`); `offlineQueueDB` lacks `onversionchange`/`onblocked` if `DB_VERSION` bumps while older tab is open (`LS-04`). | **Medium** | Add `collection`/`tags` filtering to PostgREST search fallback; implement IndexedDB `onversionchange` (`db.close()`) & `onblocked` handling. | No (simulated `PGRST202` + multi-tab IDB test) |
| 15 | **Authentication expires during offline-to-online transition** | `isAuthSyncError` detects `28000` / `401` / `jwt expired`, preserves queue item as `"pending"`, releases lease, halts batch; `QuickCaptureModal` shows 401 session-expired notice. | `offline-sync-service.ts:22-34, 232-242`; `quick-capture-modal.tsx:322-328` | `OfflineSyncService.emit` sets `lastError: null` in `finally` (`line 277`), clearing the auth failure before UI sees it (`pendingCount > 0` shows `"syncing"` spinner instead of prompting re-authentication); `savedSearchService` silently switches to guest key (`LS-01`). | **High** | Preserve `lastError` / expose `authRequired` sync state in `OfflineSyncService` & `page.tsx`; prompt user to re-authenticate; fix `savedSearchService` user resolution. | Yes (expired JWT offline->online browser test) |

---

## 11. Existing Protections

1. **Row Level Security & Trigger Hardening:** All 8 core tables enforce `auth.uid()` ownership policies (`RLS-01`, `RLS-02`), `handle_new_user()` runs as `SECURITY DEFINER` with `SET search_path = ''`, and `create_resource_atomic` revokes `PUBLIC`/`anon` execution.
2. **Client-Generated UUIDs & Storage Partitioning:** `partitionedStorage` strictly isolates `devvault-cache-${userId}-*` vs `devvault-guest-*`, quarantines legacy unpartitioned keys on mount, and validates RFC 4122 UUIDs (`isValidUuid`).
3. **SSRF & Content Security (`safe-fetch.ts` & `url-validator.ts`):** Socket-level Undici `buildConnector` performs all-IP resolution checks, pins TCP/TLS sockets to validated IPs (preventing DNS rebinding), re-validates manual redirects (max 5), enforces streaming size limits (1MB HTML / 512KB JSON), and strips tracking query params safely.
4. **Auth Epoch & StrictMode Guards (`page.tsx`):** `authEpochRef`, `activeUserIdRef`, `initialResolutionDoneRef`, and `TOKEN_REFRESHED` / `PASSWORD_RECOVERY` handlers prevent stale hydration flashes and duplicate StrictMode fetches on initial load and password recovery.
5. **Service Worker Denylist (`public/sw.js`):** Strictly excludes Supabase hosts, `/api/`, `Authorization`/`apikey`/`Cookie` headers, Next.js RSC payloads, and `no-store`/`private` responses, and registers only in production.

---

## 12. Consolidated Findings Register (by Severity)

### Critical
- **DB-01:** `create_resource_atomic` duplicate branches wrap `row_to_json` inside `{"row_to_json": {...}}` and select 3 columns into 2 variables, breaking `rpcResult.resource.id` on idempotent retries (`supabase/migrations/20261128000000_create_resource_atomic.sql:78-127`).

### High
- **DB-02:** `resourceService` (`updateResource`, `deleteResource`, `createResource` catch, `_createResourceLegacy`) and `collectionService` swallow remote Supabase errors, breaking optimistic rollbacks and mutating local cache despite cloud failure.
- **NET-01:** `offlineQueueDB.getPendingForUser` does not filter out unexpired active `syncing` leases and `OfflineSyncService.isSyncing` is tab-local, enabling multi-tab concurrent replay races.
- **NET-02:** `getPendingCount` includes `"failed"` items while `page.tsx` maps `pendingSyncCount > 0` to `"syncing"` forever, and successful background sync updates `localStorage` without updating React state.
- **LS-01:** `savedSearchService.resolveAuthenticatedUserId` calls `supabase.auth.getUser()` unconditionally and returns `null` on offline/network error, reading/writing the **guest** partition for authenticated users.
- **LS-02:** `safeSetItem()` ignores `QuotaExceededError` `false` returns across all setters; `migrationService` writes unpruned `devvault-backup-*` keys.
- **LS-03:** `handleImportData` double-writes imported resources to `partitionedStorage` via un-awaited `resourceService.createResource` loops.
- **AUTH-01:** Async mutation handlers in `page.tsx` (`handleSaveResource`, `handleUpdateResource`, `handleDeleteResource`, `handleImportData`) lack `authEpochRef` checks across account switches/sign-outs.
- **AUTH-02:** `loadAccountData` retains stale cached resources and `INITIAL_COLLECTIONS` when cloud returns `[]`; `loadGuestData` resurrects `INITIAL_FIGMA_RESOURCES` after a guest clears vault data.
- **RT-01:** Process-local `SlidingWindowRateLimiter` and `MetadataCache` fail across serverless instances and cold starts, and `MetadataCache` lacks in-flight deduplication.
- **RT-02:** Sequential external provider fallbacks stack up to 16s without a shared request deadline, risking serverless timeouts; route lacks explicit `runtime = 'nodejs'` and `maxDuration`.

### Medium
- **DB-03:** Non-atomic `handleClearData` uses `Promise.allSettled`, ignores PostgREST `{ error }` objects, and omits remote `saved_searches` / `activity_events`.
- **DB-04:** `search_user_resources` grants `EXECUTE` to `anon` and omits `SET search_path`; PostgREST search fallback ignores `collection` and `tags` filters.
- **DB-05:** `create_resource_atomic` has a tag case-sensitivity race (`lower(name)` lookup vs case-sensitive unique constraint) and drops offline-created collections not yet synced.
- **DB-06:** `updateResource` and `avatarService.removeProfileAvatar` split DB and activity/storage mutations across non-atomic calls; `updateResource` omits `FAVORITED`/`EXPLORED` event types.
- **LS-04:** Sticky `hasIndexedDBFailed` flag locks tab into volatile `memoryStore` permanently; `put()` failure writes to `memoryStore` invisibly; `openDB()` lacks `onversionchange`/`onblocked`.
- **LS-05:** No cross-tab `storage` or `BroadcastChannel` synchronization for `ResourceQueryCache`, resources, collections, or unpartitioned UI preferences.
- **NET-03:** Offline updates, deletes, and collection edits are never queued in `offlineQueueDB`.
- **NET-04:** Non-UUID `res_*` fallback IDs bypass `p_id` idempotency; `sw.js` + `/offline` create an offline navigation loop for `/`.
- **RT-03:** `safeFetch`/`safeFetchJson` do not cancel `response.body` on early error returns and surface non-`ENOTFOUND` network errors as opaque HTTP 500s.
- **RT-04:** `NODE_ENV !== 'production'` accepts hardcoded `devvault-test-token` in `/api/metadata/extract`; `NEXT_PUBLIC_*` env vars are build-time bound on client.
- **AUTH-03:** Initial mount races `loadAccountData` with `offlineSyncService.synchronize`; `AuthModal` `"Back to Sign in"` from recovery mode leaves recovery flag/session active; `USER_UPDATED` drops `remoteProfile`.
- **DM-01:** Singular `FigmaResource.collection` truncates M:N `collection_resources` and relies on fragile string-name coupling.
- **DM-02:** `activityService.calculateInsights` computes `monthlyGrowth` using localized `saved` strings instead of ISO `createdAt` and synthesizes `rhythmBars`.
- **DM-03:** Export/import lacks schema versioning, uses a weaker URL normalizer than `normalizeUrl()`, and drops `imageUrl` during import.

### Low
- **DB-07:** Empty `Database["public"]["Functions"]` type map forces `as any` casts across RPC and table mutations.
- **DM-04:** Obsolete `prisma/schema.prisma`, `src/lib/validation.ts`, and `AddResourceModal` diverge from active Supabase enums (`INBOX/SAVED/ARCHIVED` vs `"To explore"/"Exploring"/"Completed"`), alongside inconsistent category lists between `QuickCaptureModal` and `LibraryView`.

---

## 13. Automated Test Results

All baseline scripts in `scripts/` were inspected and executed directly on `feat/phase-08-persistence-runtime-reliability` (`Node v22.17.1`, no `.env.local` present):

| Script | Scope | Method / Classification | Result | Notes |
|---|---|---|---|---|
| `scripts/verify-storage-isolation.js` | User partition keys, quarantine, epoch guards | Unit + Mocked `localStorage` | **8 / 8 PASS** | Verified |
| `scripts/verify-offline-sync.js` | Queue lifecycle, crash lease recovery, 23505 | Unit + Mocked IDB / Supabase | **15 / 15 PASS** | Verified |
| `scripts/verify-atomic-rpc.js` | `create_resource_atomic` SQL contract & sim | Static SQL Audit + Simulation | **18 / 18 PASS** | Note: Static check missed `DB-01` duplicate `row_to_json` nesting |
| `scripts/verify-auth-lifecycle.js` | Session hydration, StrictMode, token refresh | Static Audit + Mocked Lifecycle | **20 / 20 PASS** | Verified |
| `scripts/verify-uuid-migration-reliability.js` | UUID model, partial failure migration retry | Unit + Mocked Storage / RPC | **22 / 22 PASS** | Verified |
| `scripts/verify-phase-06-c.js` | Live RLS harness contract & simulation | Static Contract + Logic Sim | **14 / 14 PASS** | Verified |
| `scripts/verify-schema-and-rls.js` | Activity check constraint, tags/junction RLS | Static SQL Audit + Logic Sim | **14 / 14 PASS** | Verified |
| `scripts/verify-phase-07-ws1.js` | Profile partition, queue removal, clear, import | Unit + Static + Mocked Storage | **22 / 22 PASS** | Verified |
| `scripts/verify-phase-07-ws2.js` | Collection nav, Tier 1 search, cache rename | Unit + Static + Mocked Storage | **18 / 18 PASS** | Verified |
| `scripts/verify-phase-07-ws3.js` | Offline sync RPC routing, ISO date sorting | Unit + Static + Mocked RPC | **26 / 26 PASS** | Verified |
| `scripts/verify-phase-07-ws4.js` | Password reset, `PASSWORD_RECOVERY`, token scrub | Unit + Static + Mocked Lifecycle | **25 / 25 PASS** | Verified |
| `scripts/verify-phase-07-ws5.js` | Responsive filters, `:focus-visible`, nested A11Y | Static Audit + Contrast Math | **19 / 19 PASS** | Verified |
| `scripts/verify-pwa-foundation.js` | `manifest.json`, icons, 80% safe zone | Static Asset Inspection | **17 / 17 PASS** | Verified |
| `scripts/verify-pwa-service-worker.js` | `public/sw.js` cache denylist & lifecycle | Isolated Sandbox Execution | **24 / 24 PASS** | Verified |
| `scripts/verify-pwa-install.js` | `beforeinstallprompt`, iOS guidance | Unit + Logic Simulation | **10 / 10 PASS** | Verified |
| `scripts/verify-phase-02-4-3-saved-search-service.js` | Legacy saved search service QA | Unit + Mocked `localStorage` | **FAILED at Test 12** | Reads obsolete `LOCAL_SAVED_SEARCHES_KEY` while service uses `partitionedStorage` |
| `scripts/verify-phase-02-4-4-performance.js` | Pagination, LRU cache, local fallback | Unit + `jiti` + Mock Storage | **FAILED on last check** | Mocks `global.localStorage` without `global.window` required by `partitionedStorage` |
| `scripts/verify-phase-02-3-metadata.js` | Metadata extraction/SSRF unit tests | Stale build artifact dependency | **ERROR (Blocked)** | Throws `Cannot find module '../dist-test/index.js'` |
| `scripts/verify-phase-02-4-search.js` | Live Supabase search verification | Live Supabase Query | **ERROR (Skipped)** | Requires `.env.local` (`supabaseUrl is required`) |
| `scripts/verify-phase-02-4-2-filters.js`, `verify-phase-02-4-3-sorting.js` | Filter / sorting unit suites | Legacy Direct Node Require | **ERROR (ESM/TS)** | Fails importing `.ts` directly without `jiti` |
| `verify-mobile-and-toast.js`, `verify-responsive.js`, `verify-phase-05-qa.js` | Headless Chrome CDP browser checks | Real Browser (Chrome) | **BLOCKED (`ENV-SANDBOX-01`)** | Sandbox blocks Chrome loopback debugging port binding |

---

## 14. Quality Gate Results

| Command | Result | Details |
|---|---|---|
| `npm run type-check` (`tsc --noEmit`) | **PASS (Exit 0)** | 0 TypeScript errors across `src/` |
| `npm run lint` (`next lint`) | **PASS (Exit 0)** | `No ESLint warnings or errors` |
| `npm run build` (`next build`, Next.js 15.5.29) | **PASS (Exit 0)** | Compiled in 9.5s; 7/7 static/dynamic routes generated (`/`, `/_not-found`, `/api/metadata/extract`, `/dev-verify-rls`, `/offline`) |

---

## 15. Live Verification Gaps

The following behaviors **have not been verified in a live production-like runtime** and must not be assumed working until tested against a real Supabase project and real browser sessions:
1. Execution of `public.create_resource_atomic` against live PostgreSQL 15/16 for both new captures and duplicate `is_duplicate: true` conflict paths (`DB-01`).
2. End-to-end authenticated offline-to-online sync across two simultaneous browser tabs (`NET-01`).
3. Live expired-JWT replay (`28000` / `401`) followed by re-authentication and successful queue drain.
4. Multi-instance serverless rate-limiting (`POST /api/metadata/extract`) and external provider timeout behavior under slow network tarpits (`RT-01`, `RT-02`).
5. Live multi-account cross-tenant penetration (`User A` vs `User B`) with two provisioned Supabase accounts, `dev-verify-rls`, and `handleClearData` remote deletion (`DB-03`).

---

## 16. Recommended Phase 08 Workstream Sequence

Prioritized by severity, data-loss risk, and dependency order:

1. **Phase 08 WS1 — Cloud Transaction Integrity & Error Propagation (`DB-01`, `DB-02`, `DB-03`, `DB-04`, `DB-05`, `DB-06`)**
   - Fix `create_resource_atomic` duplicate payload (`v_existing_record` -> `%ROWTYPE`, fix 3-into-2 `SELECT INTO`, query authoritative tags/collection on duplicate).
   - Ensure `resourceService` and `collectionService` propagate remote failures (or explicitly queue them) so optimistic rollbacks in `page.tsx` actually work; separate permanent failures from offline queueing.
   - Harden `handleClearData` error verification and `saved_searches` deletion; tighten `search_user_resources` (`REVOKE anon`, `search_path`) and add `collection`/`tags` filtering to the PostgREST fallback.
2. **Phase 08 WS2 — Client Storage, Quota Safety & Auth-Epoch Consistency (`LS-01`, `LS-02`, `LS-03`, `AUTH-01`, `AUTH-02`, `DM-03`)**
   - Fix `savedSearchService` offline `userId` resolution so authenticated offline users never fall back to `guest`.
   - Propagate `safeSetItem` quota status to user warnings and prune `devvault-backup-*` snapshots.
   - Fix `handleImportData` double localStorage write + `imageUrl` drop + `normalizeUrl()` parity.
   - Add `authEpochRef` guards to all async handlers in `page.tsx` and fix empty cloud `[]` / cleared guest handling (`INITIAL_*` leakage).
3. **Phase 08 WS3 — IndexedDB Resilience, Offline Mutation Queue & Cross-Tab Concurrency (`NET-01`, `NET-02`, `NET-03`, `LS-04`, `LS-05`)**
   - Filter active unexpired `syncing` leases in `offlineQueueDB.getPendingForUser` and add `navigator.locks` / `BroadcastChannel` cross-tab coordination + `storage`/`BroadcastChannel` cache invalidation.
   - Add IndexedDB `onversionchange`/`onblocked` handlers and remove sticky `hasIndexedDBFailed` permanent lockouts.
   - Reconcile completed offline syncs into React `resources` state, separate `"failed"` queue status from `"syncing"` spinner (`lastError` surfacing + retry/dismiss UI), and optionally extend offline queue to `UPDATE`/`DELETE` mutations.
4. **Phase 08 WS4 — Serverless Runtime & Metadata Extraction Hardening (`RT-01`, `RT-02`, `RT-03`, `RT-04`, `NET-04`)**
   - Implement shared request-level deadline / `AbortSignal` across providers (`<= 8000ms`), declare `runtime = "nodejs"` + `maxDuration`, cancel unread response streams on error paths, and classify socket network errors cleanly.
   - Add `inFlight` deduplication to `MetadataCache`, tighten non-production test token gating, and address process-local rate-limiter / cache limitations for multi-instance deployment.
5. **Phase 08 WS5 — Data Model Alignment, Test Suite Repair & Live E2E Verification (`DM-01`, `DM-02`, `DM-04`, `DB-07`, Historical Suites)**
   - Align `activityService.calculateInsights` to canonical `createdAt` timestamps, generate typed Supabase function signatures, reconcile obsolete Prisma/legacy validation drift, repair stale Phase 02 scripts (`verify-phase-02-4-3-saved-search-service.js`, `verify-phase-02-4-4-performance.js`), and execute live Supabase + multi-tab browser verification.

---

## 17. Dependencies and Risks

- **SQL Migration Deployment Dependency:** Fixing `DB-01` and `DB-04` requires a forward-only SQL migration applied to Supabase PostgreSQL; older clients remain compatible if function signatures are preserved.
- **Offline Queue Schema Bump Risk (`LS-04`):** Expanding `offlineQueueDB` (`DB_VERSION > 1`) for update/delete mutations must first land `onversionchange` handling across clients or risk `onblocked` hangs in multi-tab sessions.
- **Stateless Serverless Tradeoff (`RT-01`):** Without an external store (e.g., Redis/Upstash or Postgres-backed rate limits), rate-limiting and metadata caching remain best-effort per warm instance—any multi-instance solution must respect the no-unwanted-infrastructure constraint or leverage existing Supabase PostgreSQL if persistence across instances is required.

---

## 18. Explicit Exclusions

In strict compliance with Phase 08 Workstream 0 boundaries, this audit **did not**:
- Modify any application source files, styles, tests, or `package.json` dependencies.
- Create, edit, or execute any Supabase SQL migrations or alter RLS policies.
- Delete, migrate, or clear any local or remote user data.
- Re-introduce Prisma as a parallel database engine.
- Merge into `main`, deploy, or begin Phase 08 Workstream 1 implementation.
