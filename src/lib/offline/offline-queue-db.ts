import { FigmaResource } from "@/data/figmaResources";

export type QueueStatus = "pending" | "syncing" | "failed" | "completed";

export interface QueueRecord {
  queueId: string;
  idempotencyKey: string;
  ownerUserId: string; // Specific user ID or "guest"
  resourcePayload: Partial<FigmaResource> & {
    remoteId?: string;
    title: string;
    url?: string;
  };
  status: QueueStatus;
  attemptCount: number;
  createdAt: string; // ISO
  updatedAt: string; // ISO
  lastError: string | null;
  nextRetryAt: number | null; // Timestamp ms
  leaseExpiresAt?: number | null; // For crash recovery
}

export interface EnqueuePayload {
  idempotencyKey: string;
  ownerUserId: string;
  resourcePayload: Partial<FigmaResource> & {
    remoteId?: string;
    title: string;
    url?: string;
  };
  status?: QueueStatus;
  lastError?: string | null;
  nextRetryAt?: number | null;
  leaseExpiresAt?: number | null;
}

const DB_NAME = "devvault_pwa_db";
const DB_VERSION = 1;
const STORE_NAME = "capture_queue";

// In-memory fallback if IndexedDB is blocked or unsupported
const memoryStore = new Map<string, QueueRecord>();
let hasIndexedDBFailed = false;

function isIndexedDBAvailable(): boolean {
  if (hasIndexedDBFailed) return false;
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

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!isIndexedDBAvailable()) {
      reject(new Error("IndexedDB is not available in this environment."));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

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

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      hasIndexedDBFailed = true;
      reject(request.error || new Error("Failed to open IndexedDB"));
    };
  });
}

export const offlineQueueDB = {
  /**
   * Returns whether durable IndexedDB storage is available and active.
   * If false, operations fall back to temporary in-memory store (will not survive refresh).
   */
  isDurable(): boolean {
    return isIndexedDBAvailable();
  },

  /**
   * Allows marking IndexedDB as degraded/failed for testing or runtime recovery.
   */
  setDegradedMode(degraded: boolean): void {
    hasIndexedDBFailed = degraded;
  },

  /**
   * Enqueues a new resource capture operation with durable IndexedDB persistence.
   */
  async enqueue(payload: EnqueuePayload): Promise<QueueRecord> {
    const now = new Date().toISOString();
    const queueId =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `queue_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

    const record: QueueRecord = {
      queueId,
      idempotencyKey: payload.idempotencyKey,
      ownerUserId: payload.ownerUserId,
      resourcePayload: payload.resourcePayload,
      status: payload.status || "pending",
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
      lastError: payload.lastError || null,
      nextRetryAt: payload.nextRetryAt || null,
      leaseExpiresAt: payload.leaseExpiresAt || null,
    };

    if (!isIndexedDBAvailable()) {
      memoryStore.set(queueId, record);
      return record;
    }

    try {
      const db = await openDB();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const req = store.put(record);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error || new Error("IndexedDB put failed"));
        tx.oncomplete = () => db.close();
      });
      return record;
    } catch (err) {
      console.warn("[OfflineQueueDB] IndexedDB error, using memory fallback:", err);
      memoryStore.set(queueId, record);
      return record;
    }
  },

  /**
   * Retrieves all records owned by a specific account (or guest) in pending/syncing/failed states.
   */
  async getPendingForUser(userId: string): Promise<QueueRecord[]> {
    if (!isIndexedDBAvailable()) {
      return Array.from(memoryStore.values()).filter(
        (r) => r.ownerUserId === userId && r.status !== "completed"
      );
    }

    try {
      const db = await openDB();
      return await new Promise<QueueRecord[]>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const store = tx.objectStore(STORE_NAME);
        const index = store.index("ownerUserId");
        const req = index.getAll(IDBKeyRange.only(userId));

        req.onsuccess = () => {
          const results = (req.result as QueueRecord[]).filter(
            (r) => r.status !== "completed"
          );
          resolve(results);
        };
        req.onerror = () => reject(req.error || new Error("IndexedDB getAll failed"));
        tx.oncomplete = () => db.close();
      });
    } catch (err) {
      console.warn("[OfflineQueueDB] Error querying pending records:", err);
      return Array.from(memoryStore.values()).filter(
        (r) => r.ownerUserId === userId && r.status !== "completed"
      );
    }
  },

  /**
   * Retrieves all records (including completed) for a given account.
   */
  async getAllForUser(userId: string): Promise<QueueRecord[]> {
    if (!isIndexedDBAvailable()) {
      return Array.from(memoryStore.values()).filter((r) => r.ownerUserId === userId);
    }

    try {
      const db = await openDB();
      return await new Promise<QueueRecord[]>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const store = tx.objectStore(STORE_NAME);
        const index = store.index("ownerUserId");
        const req = index.getAll(IDBKeyRange.only(userId));
        req.onsuccess = () => resolve(req.result as QueueRecord[]);
        req.onerror = () => reject(req.error || new Error("IndexedDB getAll failed"));
        tx.oncomplete = () => db.close();
      });
    } catch (err) {
      return Array.from(memoryStore.values()).filter((r) => r.ownerUserId === userId);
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
      const db = await openDB();
      return await new Promise<QueueRecord | null>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const getReq = store.get(queueId);

        getReq.onsuccess = () => {
          const existing = getReq.result as QueueRecord | undefined;
          if (!existing) {
            resolve(null);
            return;
          }

          const updated: QueueRecord = {
            ...existing,
            ...updates,
            updatedAt: now,
          };

          const putReq = store.put(updated);
          putReq.onsuccess = () => resolve(updated);
          putReq.onerror = () => reject(putReq.error || new Error("Failed to update record"));
        };
        getReq.onerror = () => reject(getReq.error || new Error("Failed to read record"));
        tx.oncomplete = () => db.close();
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
   * Deletes a record from the queue once persistence is definitively confirmed.
   */
  async deleteRecord(queueId: string): Promise<void> {
    memoryStore.delete(queueId);

    if (!isIndexedDBAvailable()) return;

    try {
      const db = await openDB();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const req = store.delete(queueId);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error || new Error("Failed to delete record"));
        tx.oncomplete = () => db.close();
      });
    } catch (err) {
      console.warn("[OfflineQueueDB] deleteRecord error:", err);
    }
  },

  /**
   * Crash Recovery: Recovers records stuck in "syncing" due to browser reload/crash.
   * If a record's lease has expired (> 60s), resets status to "pending".
   */
  async recoverStaleSyncingRecords(staleThresholdMs = 60000): Promise<number> {
    const now = Date.now();
    let recoveredCount = 0;

    // Memory store recovery
    for (const [id, r] of memoryStore.entries()) {
      if (
        r.status === "syncing" &&
        r.leaseExpiresAt &&
        r.leaseExpiresAt < now
      ) {
        memoryStore.set(id, {
          ...r,
          status: "pending",
          leaseExpiresAt: null,
          updatedAt: new Date().toISOString(),
        });
        recoveredCount++;
      }
    }

    if (!isIndexedDBAvailable()) return recoveredCount;

    try {
      const db = await openDB();
      return await new Promise<number>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const index = store.index("status");
        const req = index.getAll(IDBKeyRange.only("syncing"));

        req.onsuccess = () => {
          const syncingRecords = req.result as QueueRecord[];
          for (const rec of syncingRecords) {
            const leaseExpired = !rec.leaseExpiresAt || rec.leaseExpiresAt < now;
            if (leaseExpired) {
              rec.status = "pending";
              rec.leaseExpiresAt = null;
              rec.updatedAt = new Date().toISOString();
              store.put(rec);
              recoveredCount++;
            }
          }
          resolve(recoveredCount);
        };
        req.onerror = () => reject(req.error || new Error("Failed to scan syncing records"));
        tx.oncomplete = () => db.close();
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
      if (r.ownerUserId === userId && r.status === "completed") {
        memoryStore.delete(id);
        deletedCount++;
      }
    }

    if (!isIndexedDBAvailable()) return deletedCount;

    try {
      const db = await openDB();
      return await new Promise<number>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const index = store.index("ownerUserId");
        const req = index.getAll(IDBKeyRange.only(userId));

        req.onsuccess = () => {
          const records = req.result as QueueRecord[];
          for (const rec of records) {
            if (rec.status === "completed") {
              store.delete(rec.queueId);
              deletedCount++;
            }
          }
          resolve(deletedCount);
        };
        req.onerror = () => reject(req.error || new Error("Failed to clear completed"));
        tx.oncomplete = () => db.close();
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
      const db = await openDB();
      return await new Promise<number>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const index = store.index("ownerUserId");
        const req = index.getAll(IDBKeyRange.only(targetUserId));

        req.onsuccess = () => {
          const records = req.result as QueueRecord[];
          for (const rec of records) {
            store.delete(rec.queueId);
            deletedCount++;
          }
          resolve(deletedCount);
        };
        req.onerror = () => reject(req.error || new Error("Failed to clear queue for user"));
        tx.oncomplete = () => db.close();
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
      const db = await openDB();
      return await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const req = store.clear();
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error || new Error("Failed to clear store"));
        tx.oncomplete = () => db.close();
      });
    } catch {
      // Ignored in offline degradation
    }
  },
};
