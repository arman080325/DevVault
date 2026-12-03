# Phase 08 Workstream 3.1 Report — IndexedDB Degraded-Mode Safety & Queue Durability

**Branch:** `feat/phase-08-persistence-runtime-reliability`  
**Starting Checkpoint:** `3d6ea40`  
**Scope:** Corrective remediation for `NET-01` (fail-closed cross-tab leases) and `LS-04` (explicit non-durable queue writes & recovery)  

---

## 1. Changed Files & Commit Hashes

- `056fdc3` — `fix(phase-08): fail closed on degraded IndexedDB leases and expose queue durability`
  - `src/lib/offline/offline-queue-db.ts`
  - `src/data/figmaResources.ts`
- `a983c2f` — `fix(phase-08): surface degraded storage warnings and halt unsafely leased sync`
  - `src/services/offline-sync-service.ts`
  - `src/services/resource-service.ts`
  - `src/services/collection-service.ts`
  - `src/app/page.tsx`
- `c1a4fc7` — `test(phase-08): add WS3.1 degraded-mode lease and durability verification tests`
  - `scripts/verify-phase-08-ws3.js`

---

## 2. Before / After Behavior

### A. Cross-Tab Lease Ownership (`NET-01`)
- **Before:** When IndexedDB was unavailable or a transaction failed, `acquireLease()`, `renewLease()`, and `acknowledgeLease()` fell back to per-tab `memoryStore`. Because each browser tab has an isolated `memoryStore`, two tabs could independently acquire the same queue item during a storage outage.
- **After:**
  - `acquireLease()` **fails closed**: if `!isIndexedDBAvailable()`, it returns `{ acquired: false, reason: "storage_unavailable" }`; if the IndexedDB `"readwrite"` transaction fails, it returns `{ acquired: false, reason: "lease_storage_error" }`. It never reads from or grants leases via `memoryStore`.
  - `renewLease()` returns `false` when IndexedDB is unavailable or the transaction fails, reading strictly from IndexedDB.
  - `acknowledgeLease()` returns `{ ok: false, reason: "storage_unavailable" | "lease_storage_error" }` when IndexedDB is unavailable or the transaction fails, never releasing or completing a lease using `memoryStore`.
  - `OfflineSyncService.synchronize()` halts the batch (`break`), sets `storageDegraded: true` and `storageWarning`, and never calls Supabase or increments `syncedCount` when durable lease acquisition or acknowledgement fails.

### B. Explicit Non-Durable Queue Writes & Recovery (`LS-04`)
- **Before:** `enqueue()` returned `QueueRecord` without distinguishing durable IndexedDB persistence from volatile `memoryStore` fallback.
- **After:**
  - `enqueue()` returns `EnqueueResult` with explicit `durable: boolean` and `persistenceMode: "indexeddb" | "memory-fallback"`.
  - When `!durable`, `offlineQueueDB` notifies `onDegradedWrite` listeners, `OfflineSyncService` emits `storageDegraded: true` with `storageWarning`, `resourceService.createResource()` / `updateResource()` mark `isMemoryOnlyPending: true`, and `DashboardContent` (`src/app/page.tsx`) sets `syncError = true` and displays the warning toast.
  - Added `promoteMemoryFallbackToIDB()` (called on recovery by `getAllForUser()`, `acquireLease()`, and `synchronize()`) to promote `memoryStore` records into shared IndexedDB while preserving their exact `queueId`, `operationId`, and `idempotencyKey`. If promotion fails, `memoryStore` retains the records intact.

---

## 3. Verification Results

| Check | Scope / Classification | Result |
| --- | --- | --- |
| `node scripts/verify-phase-08-ws3.js` | 22 checks (`[Unit]`, `[Mocked IDB]`, `[Mocked localStorage]`, `[Mocked Supabase]`, `[Cross-Tab Sim]`, `[Static]`), including WS3.1 checks 1–9 + existing atomic IDB lease checks | **22 passed, 0 failed** |
| `node scripts/verify-phase-08-ws2.js` | Mocked storage/Supabase + Static | **PASS** |
| `node scripts/verify-phase-08-ws1.js` | Mocked Supabase + Static | **PASS** |
| `node scripts/verify-atomic-rpc.js` | Mocked Supabase | **PASS** |
| `node scripts/verify-offline-sync.js` | Mocked IDB / Supabase | **PASS** |
| `node scripts/verify-storage-isolation.js` | Mocked localStorage | **PASS** |
| `node scripts/verify-auth-lifecycle.js` | Mocked Supabase | **PASS** |
| `node scripts/verify-schema-and-rls.js` | Static SQL / schema contract | **PASS** |
| `node scripts/verify-uuid-migration-reliability.js` | Unit / Mocked | **PASS** |
| `node scripts/verify-phase-06-c.js` | Unit / Mocked | **PASS** |
| `node scripts/verify-phase-07-ws1.js` – `ws5.js` | Unit / Mocked / Static | **PASS (all 5)** |
| `npm run type-check` | `tsc --noEmit` | **PASS (0 errors)** |
| `npm run lint` | `next lint` | **PASS (0 warnings/errors)** |
| `npm run build` | `next build` (run outside sandbox after transient sandbox `EPERM` on `.next` mkdir) | **PASS (7/7 static pages)** |

---

## 4. Guarantees & Remaining Limitations

- **Fail-Closed Lease Guarantee:** Verified in deterministic Node simulations (`Mocked IDB` and `Cross-Tab Sim`) that `acquireLease()`, `renewLease()`, and `acknowledgeLease()` never succeed using per-tab `memoryStore` when IndexedDB is unavailable or fails, and `OfflineSyncService.synchronize()` halts without remote writes or `synced` increments.
- **Non-Durable Reporting:** `enqueue()` explicitly returns `{ durable: false, persistenceMode: "memory-fallback" }`, `FigmaResource.isMemoryOnlyPending` is set for volatile writes, and `SyncProgressEvent` surfaces `storageDegraded` and `storageWarning` to the UI.
- **Remaining Limitations:** Live multi-tab browser execution across separate OS processes and live hosted Supabase calls were not executed in this CLI environment; all runtime tests used deterministic Node mocks.
