import { FigmaResource } from "@/data/figmaResources";
import { emitTelemetry } from "@/lib/observability/telemetry";
import { storageReliability } from "@/lib/storage/storage-reliability";

export type QueueStatus =
  | "pending"
  | "processing"
  | "syncing" // Backward-compatible alias for "processing"
  | "failed_retryable"
  | "failed_permanent"
  | "failed" // Backward-compatible alias for "failed_permanent"
  | "completed"
  | "conflict";

export type CanonicalQueueStatus =
  | "pending"
  | "processing"
  | "failed_retryable"
  | "failed_permanent"
  | "completed"
  | "conflict";

export type QueueOperationType =
  | "resource_create"
  | "resource_update"
  | "resource_delete"
  | "collection_create"
  | "collection_update"
  | "collection_delete"
  | "collection_link";

export type QueuePersistenceMode = "indexeddb" | "memory-fallback";

export interface QueueStatusSummary {
  pending: number;
  processing: number;
  failedRetryable: number;
  failedPermanent: number;
  completed: number;
  conflict: number;
  activePendingTotal: number;
  failedTotal: number;
}

export interface StorageHealthStatus {
  mode: "indexeddb" | "memory-fallback" | "unsupported";
  isDurable: boolean;
  lastError: string | null;
  retryAfterMs: number | null;
  blocked: boolean;
}

export interface QueueRecord {
  queueId: string;
  operationId: string;
  operationType: QueueOperationType;
  idempotencyKey: string;
  ownerUserId: string; // Specific user ID or "guest"
  sequence: number;
  dependsOnKeys?: string[];
  resourcePayload: Partial<FigmaResource> & {
    remoteId?: string;
    title: string;
    url?: string;
  };
  mutationPayload?: Record<string, any>;
  status: QueueStatus;
  attemptCount: number;
  createdAt: string; // ISO
  updatedAt: string; // ISO
  lastError: string | null;
  nextRetryAt: number | null; // Timestamp ms
  leaseOwnerId?: string | null;
  leaseToken?: string | null;
  leaseAcquiredAt?: number | null;
  leaseExpiresAt?: number | null; // For crash recovery
  durable?: boolean;
  persistenceMode?: QueuePersistenceMode;
}

export interface EnqueueResult extends QueueRecord {
  durable: boolean;
  persistenceMode: QueuePersistenceMode;
}

export interface EnqueuePayload {
  idempotencyKey: string;
  ownerUserId: string;
  operationType?: QueueOperationType;
  operationId?: string;
  dependsOnKeys?: string[];
  resourcePayload: Partial<FigmaResource> & {
    remoteId?: string;
    title: string;
    url?: string;
  };
  mutationPayload?: Record<string, any>;
  status?: QueueStatus;
  lastError?: string | null;
  nextRetryAt?: number | null;
  leaseExpiresAt?: number | null;
}

export interface LeaseAcquisitionResult {
  acquired: boolean;
  reason?:
    | "not_found"
    | "completed"
    | "leased_by_other"
    | "already_permanent"
    | "storage_unavailable"
    | "lease_storage_error";
  record?: QueueRecord;
  leaseToken?: string;
  currentOwner?: string | null;
}

export interface LeaseAckResult {
  ok: boolean;
  reason?:
    | "not_found"
    | "lease_lost"
    | "storage_unavailable"
    | "lease_storage_error";
  record?: QueueRecord | null;
}

const DB_NAME = "devvault_pwa_db";
const DB_VERSION = 1;
const STORE_NAME = "capture_queue";
const OPEN_RETRY_COOLDOWN_MS = 2000;

/**
 * Generates an RFC 4122 v4 UUID safely across browser & Node environments.
 */
export function generateStableUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function normalizeQueueStatus(status: QueueStatus): CanonicalQueueStatus {
  if (status === "syncing" || status === "processing") return "processing";
  if (status === "failed" || status === "failed_permanent") return "failed_permanent";
  if (status === "failed_retryable") return "failed_retryable";
  if (status === "completed") return "completed";
  if (status === "conflict") return "conflict";
  return "pending";
}

// In-memory fallback when IndexedDB is unsupported or temporarily unavailable
const memoryStore = new Map<string, QueueRecord>();
const degradedWriteListeners = new Set<(result: EnqueueResult) => void>();
let manualDegradedMode = false;
let lastFailureAt: number | null = null;
let lastFailureMessage: string | null = null;
let lastOpenBlocked = false;
let inFlightOpenPromise: Promise<IDBDatabase> | null = null;
let sequenceCounter = 0;

function nextSequence(): number {
  sequenceCounter = Math.max(Date.now() * 1000, sequenceCounter + 1);
  return sequenceCounter;
}

function isEnvironmentIndexedDBSupported(): boolean {
  try {
    return (
      typeof window !== "undefined" &&
      typeof window.indexedDB !== "undefined" &&
      Boolean(window.indexedDB)
    );
  } catch {
    return false;
  }
}

function isInTemporaryCooldown(): boolean {
  if (lastFailureAt === null) return false;
  return Date.now() - lastFailureAt < OPEN_RETRY_COOLDOWN_MS;
}

function isIndexedDBAvailable(): boolean {
  if (manualDegradedMode) return false;
  if (!isEnvironmentIndexedDBSupported()) return false;
  if (isInTemporaryCooldown()) return false;
  return true;
}

function recordTemporaryFailure(err: unknown, blocked = false): void {
  lastFailureAt = Date.now();
  lastFailureMessage = err instanceof Error ? err.message : String(err);
  lastOpenBlocked = blocked;
}

function clearFailureState(): void {
  lastFailureAt = null;
  lastFailureMessage = null;
  lastOpenBlocked = false;
}

/**
 * Opens IndexedDB with single-flight deduplication, blocked/versionchange handling,
 * non-destructive upgrades, and recoverable temporary failure tracking.
 */
function openDB(): Promise<IDBDatabase> {
  if (!isEnvironmentIndexedDBSupported()) {
    return Promise.reject(new Error("IndexedDB is not supported in this environment."));
  }
  if (manualDegradedMode) {
    return Promise.reject(new Error("IndexedDB is currently in degraded fallback mode."));
  }
  if (isInTemporaryCooldown()) {
    return Promise.reject(
      new Error(lastFailureMessage || "IndexedDB temporarily in recovery cooldown.")
    );
  }
  if (inFlightOpenPromise) {
    return inFlightOpenPromise;
  }

  inFlightOpenPromise = new Promise<IDBDatabase>((resolve, reject) => {
    let settled = false;
    const settleReject = (err: Error, blocked = false) => {
      if (settled) return;
      settled = true;
      inFlightOpenPromise = null;
      recordTemporaryFailure(err, blocked);
      reject(err);
    };

    try {
      const request = window.indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: "queueId" });
          store.createIndex("ownerUserId", "ownerUserId", { unique: false });
          store.createIndex("status", "status", { unique: false });
          store.createIndex("createdAt", "createdAt", { unique: false });
          store.createIndex("idempotencyKey", "idempotencyKey", { unique: false });
        }
      };

      request.onblocked = () => {
        settleReject(
          new Error("IndexedDB open blocked by another tab holding an older connection."),
          true
        );
      };

      request.onsuccess = () => {
        if (settled) {
          try {
            request.result.close();
          } catch {}
          return;
        }
        settled = true;
        inFlightOpenPromise = null;
        clearFailureState();

        const db = request.result;
        // Close gracefully if another tab requests a schema upgrade
        db.onversionchange = () => {
          try {
            db.close();
          } catch {}
        };
        resolve(db);
      };

      request.onerror = () => {
        settleReject(request.error || new Error("Failed to open IndexedDB"));
      };
    } catch (err) {
      settleReject(err instanceof Error ? err : new Error(String(err)));
    }
  });

  return inFlightOpenPromise;
}

/**
 * Executes an IndexedDB transaction safely: resolves ONLY upon `tx.oncomplete`
 * and rejects cleanly on `tx.onerror` or `tx.onabort`, always closing the DB handle.
 */
async function runTransaction<T>(
  mode: IDBTransactionMode,
  executor: (
    store: IDBObjectStore,
    setResult: (val: T) => void
  ) => void
): Promise<T> {
  const db = await openDB();
  return new Promise<T>((resolve, reject) => {
    let result!: T;
    let settled = false;

    const closeSafe = () => {
      try {
        db.close();
      } catch {}
    };

    try {
      const tx = db.transaction(STORE_NAME, mode);
      const store = tx.objectStore(STORE_NAME);

      tx.oncomplete = () => {
        closeSafe();
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };

      tx.onerror = () => {
        closeSafe();
        if (!settled) {
          settled = true;
          const err = tx.error || new Error("IndexedDB transaction failed");
          recordTemporaryFailure(err, false);
          reject(err);
        }
      };

      tx.onabort = () => {
        closeSafe();
        if (!settled) {
          settled = true;
          const err = tx.error || new Error("IndexedDB transaction aborted");
          recordTemporaryFailure(err, false);
          reject(err);
        }
      };

      executor(store, (val: T) => {
        result = val;
      });
    } catch (err) {
      closeSafe();
      if (!settled) {
        settled = true;
        const wrapped = err instanceof Error ? err : new Error(String(err));
        recordTemporaryFailure(wrapped, false);
        reject(wrapped);
      }
    }
  });
}

function mergeRecords(idbRecords: QueueRecord[], memRecords: QueueRecord[]): QueueRecord[] {
  const byId = new Map<string, QueueRecord>();
  for (const r of memRecords) {
    byId.set(r.queueId, r);
  }
  for (const r of idbRecords) {
    const existing = byId.get(r.queueId);
    if (!existing || new Date(r.updatedAt).getTime() >= new Date(existing.updatedAt).getTime()) {
      byId.set(r.queueId, r);
    }
  }
  return Array.from(byId.values()).sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
}

function summarizeRecords(records: QueueRecord[]): QueueStatusSummary {
  const summary: QueueStatusSummary = {
    pending: 0,
    processing: 0,
    failedRetryable: 0,
    failedPermanent: 0,
    completed: 0,
    conflict: 0,
    activePendingTotal: 0,
    failedTotal: 0,
  };

  for (const r of records) {
    const norm = normalizeQueueStatus(r.status);
    if (norm === "pending") summary.pending++;
    else if (norm === "processing") summary.processing++;
    else if (norm === "failed_retryable") summary.failedRetryable++;
    else if (norm === "failed_permanent") summary.failedPermanent++;
    else if (norm === "completed") summary.completed++;
    else if (norm === "conflict") summary.conflict++;
  }

  summary.activePendingTotal = summary.pending + summary.processing + summary.failedRetryable;
  summary.failedTotal = summary.failedRetryable + summary.failedPermanent;
  return summary;
}

export const offlineQueueDB = {
  /**
   * Returns whether durable IndexedDB storage is available and active.
   */
  isDurable(): boolean {
    return isIndexedDBAvailable();
  },

  /**
   * Returns detailed storage health diagnostics (distinguishing unsupported vs temporary fallback).
   */
  getStorageHealth(): StorageHealthStatus {
    if (!isEnvironmentIndexedDBSupported()) {
      return {
        mode: "unsupported",
        isDurable: false,
        lastError: "IndexedDB API is unavailable in this environment",
        retryAfterMs: null,
        blocked: false,
      };
    }

    if (manualDegradedMode || isInTemporaryCooldown()) {
      const remaining =
        lastFailureAt !== null
          ? Math.max(0, OPEN_RETRY_COOLDOWN_MS - (Date.now() - lastFailureAt))
          : null;
      return {
        mode: "memory-fallback",
        isDurable: false,
        lastError: lastFailureMessage,
        retryAfterMs: manualDegradedMode ? null : remaining,
        blocked: lastOpenBlocked,
      };
    }

    return {
      mode: "indexeddb",
      isDurable: true,
      lastError: null,
      retryAfterMs: null,
      blocked: false,
    };
  },

  /**
   * Allows resetting temporary failure cooldown so callers or tests can verify recovery.
   */
  resetRecoveryState(): void {
    manualDegradedMode = false;
    clearFailureState();
    inFlightOpenPromise = null;
  },

  /**
   * Allows marking IndexedDB as degraded/failed for testing or manual override.
   */
  setDegradedMode(degraded: boolean): void {
    manualDegradedMode = degraded;
    if (!degraded) {
      clearFailureState();
    }
  },

  onDegradedWrite(listener: (result: EnqueueResult) => void): () => void {
    degradedWriteListeners.add(listener);
    return () => degradedWriteListeners.delete(listener);
  },

  /**
   * Returns count of volatile memory-fallback records for a given user.
   */
  getMemoryFallbackCountForUser(userId?: string | null): number {
    const target = userId || "guest";
    let count = 0;
    for (const r of memoryStore.values()) {
      if (r.ownerUserId === target) count++;
    }
    return count;
  },

  /**
   * Promotes any memory-fallback records into shared IndexedDB once storage recovers,
   * preserving their exact queueId, operationId, and idempotencyKey.
   * Never discards memory records if the IndexedDB transaction fails.
   */
  async promoteMemoryFallbackToIDB(targetUserId?: string | null): Promise<number> {
    if (memoryStore.size === 0) {
      return 0;
    }

    const entries = Array.from(memoryStore.values());
    const affectedOwners = new Set<string>(
      targetUserId ? [targetUserId] : entries.map((e) => e.ownerUserId || "guest")
    );

    if (!isIndexedDBAvailable()) {
      for (const owner of affectedOwners) {
        const count = this.getMemoryFallbackCountForUser(owner);
        if (count > 0) {
          storageReliability.failRecovery(owner, "indexeddb_unavailable", count);
        }
      }
      return 0;
    }

    for (const owner of affectedOwners) {
      storageReliability.beginRecovery(owner);
    }

    try {
      const promotedIds = await runTransaction<string[]>("readwrite", (store, setResult) => {
        const idsToDelete: string[] = [];
        let remaining = entries.length;
        if (remaining === 0) {
          setResult([]);
          return;
        }

        for (const memRec of entries) {
          const getReq = store.get(memRec.queueId);
          getReq.onsuccess = () => {
            if (!getReq.result) {
              const durableRecord: QueueRecord = {
                ...memRec,
                durable: true,
                persistenceMode: "indexeddb",
              };
              store.put(durableRecord);
            }
            idsToDelete.push(memRec.queueId);
            remaining -= 1;
            if (remaining === 0) {
              setResult(idsToDelete);
            }
          };
          getReq.onerror = () => {
            remaining -= 1;
            if (remaining === 0) {
              setResult(idsToDelete);
            }
          };
        }
      });

      for (const id of promotedIds) {
        memoryStore.delete(id);
      }
      if (promotedIds.length > 0) {
        emitTelemetry({
          event: "offline.storage.idb_recovered",
          level: "info",
          operation: "promoteMemoryFallbackToIDB",
          metadata: { promotedCount: promotedIds.length, storageMode: "indexeddb" },
        });
      }

      for (const owner of affectedOwners) {
        const remainingCount = this.getMemoryFallbackCountForUser(owner);
        storageReliability.completeRecovery(owner, remainingCount);
      }
      return promotedIds.length;
    } catch {
      for (const owner of affectedOwners) {
        const remainingCount = this.getMemoryFallbackCountForUser(owner);
        storageReliability.failRecovery(owner, "indexeddb_promotion_failed", remainingCount);
      }
      return 0;
    }
  },

  /**
   * Enqueues a durable offline mutation preserving stable UUID identity.
   * Explicitly returns `durable` and `persistenceMode` so callers know whether
   * the operation is persisted in IndexedDB or only in volatile tab memory.
   */
  async enqueue(payload: EnqueuePayload): Promise<EnqueueResult> {
    const now = new Date().toISOString();
    const queueId = generateStableUuid();
    const operationId = payload.operationId || queueId;

    const baseRecord: QueueRecord = {
      queueId,
      operationId,
      operationType: payload.operationType || "resource_create",
      idempotencyKey: payload.idempotencyKey,
      ownerUserId: payload.ownerUserId,
      sequence: nextSequence(),
      dependsOnKeys: payload.dependsOnKeys,
      resourcePayload: payload.resourcePayload,
      mutationPayload: payload.mutationPayload,
      status: payload.status || "pending",
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
      lastError: payload.lastError || null,
      nextRetryAt: payload.nextRetryAt || null,
      leaseOwnerId: null,
      leaseToken: null,
      leaseAcquiredAt: null,
      leaseExpiresAt: payload.leaseExpiresAt || null,
    };

    if (!isIndexedDBAvailable()) {
      const memResult: EnqueueResult = {
        ...baseRecord,
        durable: false,
        persistenceMode: "memory-fallback",
      };
      memoryStore.set(queueId, memResult);
      emitTelemetry({
        event: "offline.storage.memory_fallback",
        level: "warning",
        operation: "enqueue",
        metadata: {
          operationType: payload.operationType,
          storageMode: "memory-fallback",
          reason: "indexeddb_unavailable",
        },
      });
      storageReliability.reportMemoryFallback(
        baseRecord.ownerUserId,
        this.getMemoryFallbackCountForUser(baseRecord.ownerUserId),
        { reason: "indexeddb_unavailable" }
      );
      degradedWriteListeners.forEach((fn) => {
        try {
          fn(memResult);
        } catch {}
      });
      return memResult;
    }

    const idbResult: EnqueueResult = {
      ...baseRecord,
      durable: true,
      persistenceMode: "indexeddb",
    };

    try {
      await runTransaction<void>("readwrite", (store) => {
        store.put(idbResult);
      });
      return idbResult;
    } catch (err) {
      console.warn("[OfflineQueueDB] IndexedDB enqueue failed, using memory fallback:", err);
      const memResult: EnqueueResult = {
        ...baseRecord,
        durable: false,
        persistenceMode: "memory-fallback",
      };
      memoryStore.set(queueId, memResult);
      emitTelemetry({
        event: "offline.storage.memory_fallback",
        level: "warning",
        operation: "enqueue",
        metadata: {
          operationType: payload.operationType,
          storageMode: "memory-fallback",
          reason: "indexeddb_unavailable",
        },
      });
      storageReliability.reportMemoryFallback(
        baseRecord.ownerUserId,
        this.getMemoryFallbackCountForUser(baseRecord.ownerUserId),
        { reason: "indexeddb_unavailable" }
      );
      degradedWriteListeners.forEach((fn) => {
        try {
          fn(memResult);
        } catch {}
      });
      return memResult;
    }
  },

  /**
   * Retrieves all non-completed records owned by `userId`, merging memory fallback
   * and IndexedDB so items written during temporary fallback are never lost.
   */
  async getPendingForUser(userId: string): Promise<QueueRecord[]> {
    const all = await this.getAllForUser(userId);
    return all.filter((r) => normalizeQueueStatus(r.status) !== "completed");
  },

  /**
   * Retrieves all records (including completed) for a given account.
   */
  async getAllForUser(userId: string): Promise<QueueRecord[]> {
    if (isIndexedDBAvailable() && memoryStore.size > 0) {
      await this.promoteMemoryFallbackToIDB();
    }

    const memRecords = Array.from(memoryStore.values()).filter((r) => r.ownerUserId === userId);
    if (!isIndexedDBAvailable()) {
      return memRecords.sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
    }

    try {
      const idbRecords = await runTransaction<QueueRecord[]>("readonly", (store, setResult) => {
        const index = store.index("ownerUserId");
        const req = index.getAll(IDBKeyRange.only(userId));
        req.onsuccess = () => {
          setResult((req.result as QueueRecord[]) || []);
        };
      });
      return mergeRecords(idbRecords, memRecords);
    } catch (err) {
      console.warn("[OfflineQueueDB] getAllForUser fallback:", err);
      return memRecords.sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
    }
  },

  /**
   * Computes non-overlapping queue status counts for a given account.
   */
  async getQueueSummary(userId: string): Promise<QueueStatusSummary> {
    if (!userId || userId === "guest") {
      return summarizeRecords([]);
    }
    const all = await this.getAllForUser(userId);
    return summarizeRecords(all);
  },

  /**
   * Atomic cross-tab lease acquisition inside a single IndexedDB readwrite transaction.
   * Fails closed if IndexedDB is unavailable or the transaction fails; NEVER grants
   * cross-tab lease ownership from per-tab memory fallback.
   */
  async acquireLease(
    queueId: string,
    ownerTabId: string,
    leaseDurationMs = 45000
  ): Promise<LeaseAcquisitionResult> {
    if (!isIndexedDBAvailable()) {
      return { acquired: false, reason: "storage_unavailable" };
    }

    if (memoryStore.has(queueId)) {
      await this.promoteMemoryFallbackToIDB();
      if (!isIndexedDBAvailable()) {
        return { acquired: false, reason: "storage_unavailable" };
      }
    }

    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    const tryAcquireOnRecord = (existing: QueueRecord | undefined): LeaseAcquisitionResult => {
      if (!existing) return { acquired: false, reason: "not_found" };
      const norm = normalizeQueueStatus(existing.status);
      if (norm === "completed") return { acquired: false, reason: "completed" };
      if (norm === "failed_permanent" || norm === "conflict") {
        return { acquired: false, reason: "already_permanent" };
      }

      const activeForeignLease =
        existing.leaseOwnerId &&
        existing.leaseOwnerId !== ownerTabId &&
        existing.leaseExpiresAt &&
        existing.leaseExpiresAt > now;

      if (activeForeignLease) {
        return {
          acquired: false,
          reason: "leased_by_other",
          currentOwner: existing.leaseOwnerId,
        };
      }

      const leaseToken = generateStableUuid();
      const updated: QueueRecord = {
        ...existing,
        status: "processing",
        attemptCount: existing.attemptCount + 1,
        leaseOwnerId: ownerTabId,
        leaseToken,
        leaseAcquiredAt: now,
        leaseExpiresAt: now + leaseDurationMs,
        updatedAt: nowIso,
        durable: true,
        persistenceMode: "indexeddb",
      };
      return { acquired: true, record: updated, leaseToken };
    };

    try {
      return await runTransaction<LeaseAcquisitionResult>("readwrite", (store, setResult) => {
        const getReq = store.get(queueId);
        getReq.onsuccess = () => {
          const existing = getReq.result as QueueRecord | undefined;
          const res = tryAcquireOnRecord(existing);
          if (res.acquired && res.record) {
            store.put(res.record);
          }
          setResult(res);
        };
      });
    } catch (err) {
      console.warn("[OfflineQueueDB] acquireLease failed closed:", err);
      emitTelemetry({
        event: "offline.lease.failed",
        level: "warning",
        operation: "acquireLease",
        errorCode: "LEASE_STORAGE_ERROR",
        metadata: { reason: "lease_storage_error" },
      });
      return { acquired: false, reason: "lease_storage_error" };
    }
  },

  /**
   * Renews an active lease ONLY in shared IndexedDB if `ownerTabId` and `leaseToken` still own it.
   * Never renews a lease using memory-only fallback.
   */
  async renewLease(
    queueId: string,
    ownerTabId: string,
    leaseToken: string,
    extendMs = 45000
  ): Promise<boolean> {
    if (!isIndexedDBAvailable()) {
      return false;
    }

    const now = Date.now();
    const applyRenewal = (existing: QueueRecord | undefined): QueueRecord | null => {
      if (
        !existing ||
        existing.leaseOwnerId !== ownerTabId ||
        existing.leaseToken !== leaseToken ||
        (existing.leaseExpiresAt && existing.leaseExpiresAt <= now)
      ) {
        return null;
      }
      return {
        ...existing,
        leaseExpiresAt: now + extendMs,
        updatedAt: new Date(now).toISOString(),
      };
    };

    try {
      return await runTransaction<boolean>("readwrite", (store, setResult) => {
        const getReq = store.get(queueId);
        getReq.onsuccess = () => {
          const updated = applyRenewal(getReq.result as QueueRecord | undefined);
          if (!updated) {
            setResult(false);
            return;
          }
          store.put(updated);
          setResult(true);
        };
      });
    } catch {
      return false;
    }
  },

  /**
   * Ownership-verified lease acknowledgement/release strictly in shared IndexedDB.
   * Never acknowledges or releases a lease using memory-only fallback.
   */
  async acknowledgeLease(
    queueId: string,
    ownerTabId: string,
    leaseToken: string,
    outcome:
      | { action: "complete"; deleteAfterComplete?: boolean }
      | {
          action: "release";
          status: Exclude<CanonicalQueueStatus, "processing">;
          lastError?: string | null;
          nextRetryAt?: number | null;
          decrementAttemptOnAuthPause?: boolean;
        }
  ): Promise<LeaseAckResult> {
    if (!isIndexedDBAvailable()) {
      return { ok: false, reason: "storage_unavailable" };
    }

    const nowIso = new Date().toISOString();

    const applyOutcome = (
      existing: QueueRecord | undefined
    ): { ok: boolean; reason?: "not_found" | "lease_lost"; updated?: QueueRecord; shouldDelete?: boolean } => {
      if (!existing) return { ok: false, reason: "not_found" };
      if (existing.leaseOwnerId !== ownerTabId || existing.leaseToken !== leaseToken) {
        return { ok: false, reason: "lease_lost" };
      }

      if (outcome.action === "complete") {
        const updated: QueueRecord = {
          ...existing,
          status: "completed",
          leaseOwnerId: null,
          leaseToken: null,
          leaseAcquiredAt: null,
          leaseExpiresAt: null,
          lastError: null,
          nextRetryAt: null,
          updatedAt: nowIso,
        };
        return { ok: true, updated, shouldDelete: outcome.deleteAfterComplete !== false };
      }

      const updated: QueueRecord = {
        ...existing,
        status: outcome.status,
        attemptCount: outcome.decrementAttemptOnAuthPause
          ? Math.max(0, existing.attemptCount - 1)
          : existing.attemptCount,
        leaseOwnerId: null,
        leaseToken: null,
        leaseAcquiredAt: null,
        leaseExpiresAt: null,
        lastError: outcome.lastError ?? existing.lastError,
        nextRetryAt: outcome.nextRetryAt ?? null,
        updatedAt: nowIso,
      };
      return { ok: true, updated, shouldDelete: false };
    };

    try {
      return await runTransaction<LeaseAckResult>("readwrite", (store, setResult) => {
        const getReq = store.get(queueId);
        getReq.onsuccess = () => {
          const existing = getReq.result as QueueRecord | undefined;
          const res = applyOutcome(existing);
          if (!res.ok) {
            setResult({ ok: false, reason: res.reason });
            return;
          }
          if (res.shouldDelete) {
            store.delete(queueId);
            memoryStore.delete(queueId);
          } else if (res.updated) {
            store.put(res.updated);
          }
          setResult({ ok: true, record: res.updated || null });
        };
      });
    } catch {
      return { ok: false, reason: "lease_storage_error" };
    }
  },

  /**
   * Atomically updates a queue record's status and metadata.
   */
  async updateRecord(
    queueId: string,
    updates: Partial<Omit<QueueRecord, "queueId" | "createdAt">>
  ): Promise<QueueRecord | null> {
    const now = new Date().toISOString();

    if (!isIndexedDBAvailable()) {
      const existing = memoryStore.get(queueId);
      if (!existing) return null;
      const updated: QueueRecord = {
        ...existing,
        ...updates,
        updatedAt: now,
      };
      memoryStore.set(queueId, updated);
      return updated;
    }

    try {
      return await runTransaction<QueueRecord | null>("readwrite", (store, setResult) => {
        const getReq = store.get(queueId);
        getReq.onsuccess = () => {
          const existing = (getReq.result as QueueRecord | undefined) || memoryStore.get(queueId);
          if (!existing) {
            setResult(null);
            return;
          }

          const updated: QueueRecord = {
            ...existing,
            ...updates,
            updatedAt: now,
          };
          store.put(updated);
          if (memoryStore.has(queueId)) memoryStore.set(queueId, updated);
          setResult(updated);
        };
      });
    } catch (err) {
      console.warn("[OfflineQueueDB] updateRecord error:", err);
      const existing = memoryStore.get(queueId);
      if (!existing) return null;
      const updated: QueueRecord = {
        ...existing,
        ...updates,
        updatedAt: now,
      };
      memoryStore.set(queueId, updated);
      return updated;
    }
  },

  /**
   * Manually resets a failed record back to "pending" for user-triggered retry,
   * preserving its stable operationId and idempotencyKey.
   */
  async retryRecord(queueId: string): Promise<QueueRecord | null> {
    return this.updateRecord(queueId, {
      status: "pending",
      attemptCount: 0,
      lastError: null,
      nextRetryAt: null,
      leaseOwnerId: null,
      leaseToken: null,
      leaseAcquiredAt: null,
      leaseExpiresAt: null,
    });
  },

  /**
   * Deletes a record from the queue once persistence is definitively confirmed.
   */
  async deleteRecord(queueId: string): Promise<void> {
    memoryStore.delete(queueId);

    if (!isIndexedDBAvailable()) return;

    try {
      await runTransaction<void>("readwrite", (store) => {
        store.delete(queueId);
      });
    } catch (err) {
      console.warn("[OfflineQueueDB] deleteRecord error:", err);
    }
  },

  /**
   * Crash Recovery: Recovers records stuck in "processing"/"syncing" whose leases expired.
   * Preserves idempotencyKey and operationId across recovery.
   */
  async recoverStaleSyncingRecords(staleThresholdMs = 60000): Promise<number> {
    const now = Date.now();
    let recoveredCount = 0;

    for (const [id, r] of memoryStore.entries()) {
      const norm = normalizeQueueStatus(r.status);
      const expired =
        !r.leaseExpiresAt ||
        r.leaseExpiresAt < now ||
        (r.leaseAcquiredAt && now - r.leaseAcquiredAt > staleThresholdMs);
      if (norm === "processing" && expired) {
        memoryStore.set(id, {
          ...r,
          status: "pending",
          leaseOwnerId: null,
          leaseToken: null,
          leaseAcquiredAt: null,
          leaseExpiresAt: null,
          updatedAt: new Date().toISOString(),
        });
        recoveredCount++;
      }
    }

    if (!isIndexedDBAvailable()) return recoveredCount;

    try {
      return await runTransaction<number>("readwrite", (store, setResult) => {
        const req = store.getAll();
        req.onsuccess = () => {
          const allRecords = (req.result as QueueRecord[]) || [];
          let idbRecovered = 0;
          for (const rec of allRecords) {
            const norm = normalizeQueueStatus(rec.status);
            const expired =
              !rec.leaseExpiresAt ||
              rec.leaseExpiresAt < now ||
              (rec.leaseAcquiredAt && now - rec.leaseAcquiredAt > staleThresholdMs);
            if (norm === "processing" && expired) {
              const recovered: QueueRecord = {
                ...rec,
                status: "pending",
                leaseOwnerId: null,
                leaseToken: null,
                leaseAcquiredAt: null,
                leaseExpiresAt: null,
                updatedAt: new Date().toISOString(),
              };
              store.put(recovered);
              idbRecovered++;
            }
          }
          setResult(Math.max(recoveredCount, idbRecovered));
        };
      });
    } catch (err) {
      console.warn("[OfflineQueueDB] recoverStaleSyncingRecords error:", err);
      return recoveredCount;
    }
  },

  /**
   * Prunes completed records for an account.
   */
  async clearCompleted(userId: string): Promise<number> {
    let deletedCount = 0;
    for (const [id, r] of memoryStore.entries()) {
      if (r.ownerUserId === userId && normalizeQueueStatus(r.status) === "completed") {
        memoryStore.delete(id);
        deletedCount++;
      }
    }

    if (!isIndexedDBAvailable()) return deletedCount;

    try {
      return await runTransaction<number>("readwrite", (store, setResult) => {
        const index = store.index("ownerUserId");
        const req = index.getAll(IDBKeyRange.only(userId));
        req.onsuccess = () => {
          const records = (req.result as QueueRecord[]) || [];
          let idbDeleted = 0;
          for (const rec of records) {
            if (normalizeQueueStatus(rec.status) === "completed") {
              store.delete(rec.queueId);
              idbDeleted++;
            }
          }
          setResult(Math.max(deletedCount, idbDeleted));
        };
      });
    } catch {
      return deletedCount;
    }
  },

  /**
   * Clears all queued records for a specific user (or "guest").
   */
  async clearAllForUser(userId?: string | null): Promise<number> {
    const targetUserId = userId || "guest";
    let deletedCount = 0;
    for (const [id, r] of memoryStore.entries()) {
      if (r.ownerUserId === targetUserId) {
        memoryStore.delete(id);
        deletedCount++;
      }
    }

    if (!isIndexedDBAvailable()) return deletedCount;

    try {
      return await runTransaction<number>("readwrite", (store, setResult) => {
        const index = store.index("ownerUserId");
        const req = index.getAll(IDBKeyRange.only(targetUserId));
        req.onsuccess = () => {
          const records = (req.result as QueueRecord[]) || [];
          let idbDeleted = 0;
          for (const rec of records) {
            store.delete(rec.queueId);
            idbDeleted++;
          }
          setResult(Math.max(deletedCount, idbDeleted));
        };
      });
    } catch {
      return deletedCount;
    }
  },

  /**
   * Clears the entire offline mutation store.
   */
  async clear(): Promise<void> {
    memoryStore.clear();
    if (!isIndexedDBAvailable()) return;

    try {
      await runTransaction<void>("readwrite", (store) => {
        store.clear();
      });
    } catch {
      // Non-fatal in offline fallback mode
    }
  },
};
