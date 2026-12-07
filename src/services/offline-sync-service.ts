import { getBrowserSupabase } from "@/lib/supabase/client";
import { emitTelemetry } from "@/lib/observability/telemetry";
import {
  offlineQueueDB,
  QueueRecord,
  QueueOperationType,
  QueueStatusSummary,
  normalizeQueueStatus,
  generateStableUuid,
} from "@/lib/offline/offline-queue-db";
import {
  normalizeUrl,
  deriveUpdateActivityEventTypes,
} from "./resource-service";
import { resourceCache } from "@/lib/cache/resource-cache";
import { partitionedStorage, isValidUuid } from "@/lib/storage/partitioned-storage";
import { storageReliability } from "@/lib/storage/storage-reliability";
import {
  classifyDbError,
  toRemotePersistenceError,
  unwrapAtomicRpcResource,
} from "@/lib/supabase/db-errors";
import { crossTabSync } from "@/lib/sync/cross-tab-sync";

export interface SyncProgressEvent {
  userId: string;
  isSyncing: boolean;
  pendingCount: number;
  processingCount: number;
  failedRetryableCount: number;
  failedPermanentCount: number;
  completedCount: number;
  conflictCount: number;
  syncedCount: number;
  failedCount: number;
  lastError: string | null;
  storageDegraded?: boolean;
  storageWarning?: string | null;
}

export type SyncListener = (event: SyncProgressEvent) => void;

const OPERATION_PRIORITY: Record<QueueOperationType, number> = {
  collection_create: 0,
  collection_update: 1,
  resource_create: 2,
  resource_update: 3,
  collection_link: 4,
  resource_delete: 5,
  collection_delete: 6,
};

export function sortQueueRecordsByDependency(records: QueueRecord[]): QueueRecord[] {
  return [...records].sort((a, b) => {
    const pA = OPERATION_PRIORITY[a.operationType || "resource_create"] ?? 2;
    const pB = OPERATION_PRIORITY[b.operationType || "resource_create"] ?? 2;
    if (pA !== pB) return pA - pB;
    return (a.sequence ?? 0) - (b.sequence ?? 0);
  });
}

/**
 * Distinguishes authentication and session expiration errors
 * from transient and permanent data errors.
 */
export function isAuthSyncError(err: any): boolean {
  return classifyDbError(err).category === "auth";
}

/**
 * Differentiates transient network/timeout/retryable server errors
 * from permanent schema/validation/authorization rejections.
 */
export function isTransientSyncError(err: any): boolean {
  return classifyDbError(err).retryable;
}

class OfflineSyncService {
  private isSyncing = false;
  private currentSyncUserId: string | null = null;
  private listeners: Set<SyncListener> = new Set();
  private maxAttempts = 5;
  private readonly tabOwnerId = generateStableUuid();

  constructor() {
    offlineQueueDB.onDegradedWrite((result) => {
      void this.notifyDegradedQueueWrite(
        result.ownerUserId,
        "Offline storage unavailable — changes are held in temporary tab memory only. Keep this tab open until storage recovers."
      );
    });
  }

  public getTabOwnerId(): string {
    return this.tabOwnerId;
  }

  /**
   * Immediately aborts or cancels active synchronization (e.g. on user sign-out).
   */
  cancel(): void {
    this.isSyncing = false;
    this.currentSyncUserId = null;
  }

  /**
   * Subscribe to live synchronization progress events.
   */
  subscribe(listener: SyncListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: SyncProgressEvent) {
    this.listeners.forEach((fn) => {
      try {
        fn(event);
      } catch (err) {
        console.warn("[OfflineSyncService] Listener error:", err);
      }
    });
  }

  private async emitSummaryForUser(
    userId: string,
    opts: {
      isSyncing: boolean;
      syncedCount: number;
      failedCount: number;
      lastError: string | null;
      storageDegraded?: boolean;
      storageWarning?: string | null;
    }
  ): Promise<QueueStatusSummary> {
    const summary = await this.getQueueSummary(userId);
    const storageDegraded = opts.storageDegraded ?? !offlineQueueDB.isDurable();
    this.emit({
      userId,
      isSyncing: opts.isSyncing,
      pendingCount: summary.activePendingTotal,
      processingCount: summary.processing,
      failedRetryableCount: summary.failedRetryable,
      failedPermanentCount: summary.failedPermanent,
      completedCount: summary.completed,
      conflictCount: summary.conflict,
      syncedCount: opts.syncedCount,
      failedCount: opts.failedCount,
      lastError: opts.lastError,
      storageDegraded,
      storageWarning: opts.storageWarning ?? null,
    });
    return summary;
  }

  /**
   * Notifies UI listeners immediately when a queue write fell back to volatile memory.
   */
  async notifyDegradedQueueWrite(userId: string, warningMessage: string): Promise<void> {
    if (!userId || userId === "guest") return;
    await this.emitSummaryForUser(userId, {
      isSyncing: this.isSyncing,
      syncedCount: 0,
      failedCount: 0,
      lastError: warningMessage,
      storageDegraded: true,
      storageWarning: warningMessage,
    });
  }

  /**
   * Attempts durable recovery for degraded storage: promotes memory-fallback
   * records to IndexedDB, clears `isMemoryOnlyPending` ONLY after confirmed
   * promotion, and triggers remote synchronization if online.
   */
  async attemptStorageRecovery(userId?: string | null): Promise<boolean> {
    const owner = userId && userId.trim() ? userId.trim() : "guest";
    const beforeCount = offlineQueueDB.getMemoryFallbackCountForUser(owner);

    if (beforeCount > 0) {
      await offlineQueueDB.promoteMemoryFallbackToIDB(owner);
      const afterCount = offlineQueueDB.getMemoryFallbackCountForUser(owner);
      if (afterCount > 0) {
        return false;
      }

      // Clear memory-only flag on cached resources and collections now that they are durable in IDB
      const cachedRes = partitionedStorage.getUserResources(userId);
      if (cachedRes.some((r) => r.isMemoryOnlyPending)) {
        partitionedStorage.setUserResources(
          userId,
          cachedRes.map((r) => (r.isMemoryOnlyPending ? { ...r, isMemoryOnlyPending: false } : r))
        );
      }
      const cachedCols = partitionedStorage.getUserCollections(userId);
      if (cachedCols.some((c) => c.isMemoryOnlyPending)) {
        partitionedStorage.setUserCollections(
          userId,
          cachedCols.map((c) => (c.isMemoryOnlyPending ? { ...c, isMemoryOnlyPending: false } : c))
        );
      }
    } else {
      // Probe localStorage write if quota was previously exceeded
      const snap = storageReliability.getSnapshot(owner);
      if (snap.quotaExceeded || snap.writeUnconfirmed) {
        const currentCols = partitionedStorage.getUserCollections(userId);
        const probeRes = partitionedStorage.setUserCollections(userId, currentCols);
        if (!probeRes.ok) {
          storageReliability.failRecovery(owner, probeRes.errorName || "storage_write_failed", 0);
          return false;
        }
      }
    }

    if (userId && userId !== "guest" && (typeof navigator === "undefined" || navigator.onLine !== false)) {
      await this.synchronize(userId).catch(() => {});
    }

    const finalSnap = storageReliability.getSnapshot(owner);
    return finalSnap.status === "recovered" || finalSnap.status === "healthy";
  }

  /**
   * Authoritative status summary for UI accounting (never counts failed_permanent as syncing).
   */
  async getQueueSummary(userId: string): Promise<QueueStatusSummary> {
    return offlineQueueDB.getQueueSummary(userId);
  }

  /**
   * Returns the count of actively pending/retryable/processing records for an account.
   * Permanently failed and conflict items are excluded so they never appear "syncing".
   */
  async getPendingCount(userId: string): Promise<number> {
    if (!userId || userId === "guest") return 0;
    try {
      const summary = await offlineQueueDB.getQueueSummary(userId);
      return summary.activePendingTotal;
    } catch {
      return 0;
    }
  }

  /**
   * Manually resets a failed item back to pending and notifies UI & sibling tabs.
   */
  async retryFailedItem(userId: string, queueId: string): Promise<void> {
    if (!userId || userId === "guest") return;
    await offlineQueueDB.retryRecord(queueId);
    crossTabSync.publish("QUEUE_UPDATED", userId);
    await this.emitSummaryForUser(userId, {
      isSyncing: false,
      syncedCount: 0,
      failedCount: 0,
      lastError: null,
    });
  }

  /**
   * Primary synchronization orchestrator.
   * Uses atomic IndexedDB leases, dependency ordering, and strict account isolation.
   */
  async synchronize(userId: string): Promise<{
    processed: number;
    synced: number;
    failed: number;
    skipped: number;
  }> {
    if (!userId || userId === "guest") {
      return { processed: 0, synced: 0, failed: 0, skipped: 0 };
    }

    if (this.isSyncing) {
      console.log("[OfflineSyncService] Synchronization already in progress, skipping.");
      return { processed: 0, synced: 0, failed: 0, skipped: 0 };
    }

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      console.log("[OfflineSyncService] Device is offline, skipping sync.");
      return { processed: 0, synced: 0, failed: 0, skipped: 0 };
    }

    const supabase = getBrowserSupabase();
    if (!supabase) {
      console.warn("[OfflineSyncService] Supabase client unavailable.");
      return { processed: 0, synced: 0, failed: 0, skipped: 0 };
    }

    const { data: sessionData } = await supabase.auth.getSession();
    const currentSessionUser = sessionData?.session?.user;

    if (!currentSessionUser || currentSessionUser.id !== userId) {
      console.warn(
        `[OfflineSyncService] Account isolation safeguard: current session user (${currentSessionUser?.id}) does not match sync request (${userId}). Halting sync.`
      );
      return { processed: 0, synced: 0, failed: 0, skipped: 0 };
    }

    this.isSyncing = true;
    this.currentSyncUserId = userId;
    let syncedCount = 0;
    let failedCount = 0;
    let skippedCount = 0;
    let lastError: string | null = null;
    let storageDegraded = false;
    let storageWarning: string | null = null;

    // Maps local collection UUID / lowercase name -> canonical remote collection UUID
    const reconciledCollectionIds = new Map<string, string>();

    try {
      if (!offlineQueueDB.isDurable()) {
        await offlineQueueDB.promoteMemoryFallbackToIDB();
      }
      // 1. Recover any expired leases from previous crashed tabs
      await offlineQueueDB.recoverStaleSyncingRecords();

      // 2. Load pending items for this user sorted in strict dependency order
      const rawRecords = await offlineQueueDB.getPendingForUser(userId);
      const records = sortQueueRecordsByDependency(rawRecords);

      await this.emitSummaryForUser(userId, {
        isSyncing: true,
        syncedCount: 0,
        failedCount: 0,
        lastError: null,
      });

      const now = Date.now();
      const failedKeysInBatch = new Set<string>();
      const pendingKeys = new Set<string>(
        records
          .filter((r) => normalizeQueueStatus(r.status) !== "completed")
          .map((r) => r.idempotencyKey)
      );

      for (const record of records) {
        if (!this.isSyncing || this.currentSyncUserId !== userId) {
          console.log("[OfflineSyncService] Synchronization cancelled or identity switched mid-batch. Halting.");
          break;
        }

        const normStatus = normalizeQueueStatus(record.status);

        // Strict Account Isolation
        if (record.ownerUserId !== userId || record.ownerUserId === "guest") {
          skippedCount++;
          continue;
        }

        // Never automatically retry permanently failed or conflicted records
        if (normStatus === "failed_permanent" || normStatus === "conflict") {
          skippedCount++;
          continue;
        }

        // Bounded Backoff check
        if (record.nextRetryAt && record.nextRetryAt > now) {
          skippedCount++;
          continue;
        }

        // Exceeded max attempts -> transition cleanly to failed_permanent
        if (record.attemptCount >= this.maxAttempts) {
          await offlineQueueDB.updateRecord(record.queueId, {
            status: "failed_permanent",
            leaseOwnerId: null,
            leaseToken: null,
            leaseExpiresAt: null,
          });
          failedKeysInBatch.add(record.idempotencyKey);
          failedCount++;
          continue;
        }

        // Dependency prerequisite check
        if (Array.isArray(record.dependsOnKeys) && record.dependsOnKeys.length > 0) {
          const unmetPermanent = record.dependsOnKeys.some((k) => failedKeysInBatch.has(k));
          if (unmetPermanent) {
            await offlineQueueDB.updateRecord(record.queueId, {
              status: "failed_permanent",
              lastError: "Prerequisite offline operation failed permanently.",
            });
            failedKeysInBatch.add(record.idempotencyKey);
            failedCount++;
            continue;
          }
          const stillPending = record.dependsOnKeys.some((k) => pendingKeys.has(k));
          if (stillPending) {
            skippedCount++;
            continue;
          }
        }

        // Verify session user again before acquiring lease & hitting Supabase
        const { data: freshSession } = await supabase.auth.getSession();
        if (freshSession?.session?.user?.id !== userId || !this.isSyncing) {
          console.warn("[OfflineSyncService] Session invalidated during sync loop. Aborting sync batch.");
          emitTelemetry({
            event: "offline.sync.auth_paused",
            level: "warning",
            operation: "syncAll",
            metadata: { reason: "session_invalidated" },
          });
          break;
        }

        // Atomic cross-tab lease acquisition (fails closed if IndexedDB is unavailable)
        const lease = await offlineQueueDB.acquireLease(record.queueId, this.tabOwnerId, 45000);
        if (!lease.acquired || !lease.record || !lease.leaseToken) {
          if (lease.reason === "storage_unavailable" || lease.reason === "lease_storage_error") {
            storageDegraded = true;
            storageWarning =
              "Offline queue storage is unavailable or degraded. Sync paused to prevent duplicate cross-tab writes.";
            lastError = storageWarning;
            emitTelemetry({
              event: "offline.lease.failed",
              level: "warning",
              operation: "syncAll",
              errorCode: lease.reason.toUpperCase(),
              metadata: { reason: lease.reason, operationType: record.operationType },
            });
            skippedCount++;
            break;
          }
          skippedCount++;
          continue;
        }

        try {
          const success = await this.persistSingleRecord(
            supabase,
            userId,
            lease.record,
            reconciledCollectionIds
          );

          if (!success) {
            throw new Error("Backend did not confirm persistent mutation.");
          }

          // Ownership-verified completion acknowledgement
          const ack = await offlineQueueDB.acknowledgeLease(
            record.queueId,
            this.tabOwnerId,
            lease.leaseToken,
            { action: "complete", deleteAfterComplete: true }
          );

          if (!ack.ok) {
            if (ack.reason === "storage_unavailable" || ack.reason === "lease_storage_error") {
              storageDegraded = true;
              storageWarning =
                "Offline queue storage failed during lease acknowledgement. Item remains pending recovery.";
              lastError = storageWarning;
              skippedCount++;
              break;
            }
            console.warn(`[OfflineSyncService] Lease lost before acknowledging ${record.queueId}`);
            skippedCount++;
            continue;
          }

          pendingKeys.delete(record.idempotencyKey);
          syncedCount++;
        } catch (itemErr: any) {
          failedCount++;
          const errMsg = itemErr?.message || "Unknown synchronization error";
          lastError = errMsg;
          const isAuth = isAuthSyncError(itemErr);
          const isTransient = !isAuth && isTransientSyncError(itemErr);

          if (isAuth) {
            emitTelemetry({
              event: "offline.sync.auth_paused",
              level: "warning",
              operation: "syncAll",
              errorCode: "AUTH_REQUIRED",
              metadata: { operationType: record.operationType },
            });
            await offlineQueueDB.acknowledgeLease(
              record.queueId,
              this.tabOwnerId,
              lease.leaseToken,
              {
                action: "release",
                status: "pending",
                decrementAttemptOnAuthPause: true,
                lastError: "Authentication required or session expired during sync.",
                nextRetryAt: null,
              }
            );
            this.isSyncing = false;
            break;
          }

          const exhausted = lease.record.attemptCount >= this.maxAttempts;
          const nextStatus =
            isTransient && !exhausted ? "failed_retryable" : "failed_permanent";
          const delay =
            nextStatus === "failed_retryable"
              ? Math.min(60000, 1000 * Math.pow(2, Math.max(0, lease.record.attemptCount - 1)) + Math.random() * 500)
              : null;

          await offlineQueueDB.acknowledgeLease(
            record.queueId,
            this.tabOwnerId,
            lease.leaseToken,
            {
              action: "release",
              status: nextStatus,
              lastError: errMsg,
              nextRetryAt: delay ? Date.now() + delay : null,
            }
          );

          if (nextStatus === "failed_permanent") {
            failedKeysInBatch.add(record.idempotencyKey);
            emitTelemetry({
              event: "offline.sync.dead_letter",
              level: "error",
              operation: "syncAll",
              errorCode: itemErr?.code || "PERMANENT_SYNC_FAILURE",
              metadata: {
                operationType: record.operationType,
                attempt: lease.record.attemptCount,
                queueStatus: nextStatus,
                retryable: false,
              },
            });
          } else {
            emitTelemetry({
              event: "offline.sync.retry_scheduled",
              level: "warning",
              operation: "syncAll",
              errorCode: itemErr?.code || "TRANSIENT_SYNC_FAILURE",
              metadata: {
                operationType: record.operationType,
                attempt: lease.record.attemptCount,
                queueStatus: nextStatus,
                retryable: true,
              },
            });
          }

          console.warn(
            `[OfflineSyncService] Failed to sync ${record.operationType} ${record.queueId} (attempt ${lease.record.attemptCount}):`,
            errMsg
          );
        }
      }

      if (syncedCount > 0) {
        resourceCache.invalidateUser(userId);
      }
      if (syncedCount > 0 || failedCount > 0) {
        crossTabSync.publish("QUEUE_UPDATED", userId);
      }
    } finally {
      this.isSyncing = false;
      this.currentSyncUserId = null;
      await this.emitSummaryForUser(userId, {
        isSyncing: false,
        syncedCount,
        failedCount,
        lastError,
        storageDegraded,
        storageWarning,
      });
    }

    return {
      processed: syncedCount + failedCount + skippedCount,
      synced: syncedCount,
      failed: failedCount,
      skipped: skippedCount,
    };
  }

  /**
   * Dispatches a queued offline mutation to Supabase according to `operationType`.
   */
  public async persistSingleRecord(
    supabase: any,
    userId: string,
    record: QueueRecord,
    reconciledCollectionIds?: Map<string, string>
  ): Promise<boolean> {
    const opType: QueueOperationType = record.operationType || "resource_create";

    switch (opType) {
      case "collection_create":
        return this._persistCollectionCreate(supabase, userId, record, reconciledCollectionIds);
      case "collection_update":
        return this._persistCollectionUpdate(supabase, userId, record);
      case "collection_delete":
        return this._persistCollectionDelete(supabase, userId, record);
      case "resource_update":
        return this._persistResourceUpdate(supabase, userId, record);
      case "resource_delete":
        return this._persistResourceDelete(supabase, userId, record);
      case "collection_link":
        return this._persistCollectionLink(supabase, userId, record, reconciledCollectionIds);
      case "resource_create":
      default:
        return this._persistResourceCreate(supabase, userId, record, reconciledCollectionIds);
    }
  }

  private async _persistCollectionCreate(
    supabase: any,
    userId: string,
    record: QueueRecord,
    reconciledCollectionIds?: Map<string, string>
  ): Promise<boolean> {
    const mp = record.mutationPayload || {};
    const name = String(mp.name || record.resourcePayload.title || "").trim();
    if (!name) throw toRemotePersistenceError({ code: "23502", message: "Collection name cannot be empty" }, "offlineSync:collection_create");

    const localId = typeof mp.collectionId === "string" && isValidUuid(mp.collectionId) ? mp.collectionId : undefined;

    const { data, error } = await (supabase.from("collections") as any)
      .upsert(
        {
          ...(localId ? { id: localId } : {}),
          user_id: userId,
          name,
          description: mp.note ?? null,
          cover_tone: mp.tone ?? "rust",
        },
        { onConflict: "user_id,name" }
      )
      .select("id, name, description, cover_tone")
      .single();

    if (error) {
      throw toRemotePersistenceError(error, "offlineSync:collection_create");
    }

    const remoteId = data?.id || localId;
    if (remoteId && reconciledCollectionIds) {
      reconciledCollectionIds.set(name.toLowerCase(), remoteId);
      if (localId) reconciledCollectionIds.set(localId, remoteId);
    }

    // Reconcile canonical remote collection ID in partitionedStorage without duplicating
    if (remoteId) {
      try {
        const list = partitionedStorage.getUserCollections(userId);
        const updated = list.map((c) =>
          c.name.toLowerCase() === name.toLowerCase() || (localId && c.id === localId)
            ? { ...c, id: remoteId, name: data?.name || c.name }
            : c
        );
        partitionedStorage.setUserCollections(userId, updated);
      } catch {}
    }

    return true;
  }

  private async _persistCollectionUpdate(
    supabase: any,
    userId: string,
    record: QueueRecord
  ): Promise<boolean> {
    const mp = record.mutationPayload || {};
    const oldName = String(mp.oldName || mp.name || "").trim();
    const updates = mp.updates || {};
    const payload: Record<string, any> = {};
    if (updates.name !== undefined) payload.name = String(updates.name).trim();
    if (updates.note !== undefined) payload.description = updates.note;
    if (updates.tone !== undefined) payload.cover_tone = updates.tone;

    let query = (supabase.from("collections") as any)
      .update(payload)
      .eq("user_id", userId);

    if (mp.collectionId && isValidUuid(mp.collectionId)) {
      query = query.eq("id", mp.collectionId);
    } else if (oldName) {
      query = query.eq("name", oldName);
    }

    const { error } = await query;
    if (error) {
      throw toRemotePersistenceError(error, "offlineSync:collection_update");
    }
    return true;
  }

  private async _persistCollectionDelete(
    supabase: any,
    userId: string,
    record: QueueRecord
  ): Promise<boolean> {
    const mp = record.mutationPayload || {};
    let query = (supabase.from("collections") as any)
      .delete()
      .eq("user_id", userId);

    if (mp.collectionId && isValidUuid(mp.collectionId)) {
      query = query.eq("id", mp.collectionId);
    } else if (mp.name) {
      query = query.eq("name", String(mp.name).trim());
    }

    const { error } = await query;
    if (error) {
      throw toRemotePersistenceError(error, "offlineSync:collection_delete");
    }
    return true;
  }

  private async _persistResourceUpdate(
    supabase: any,
    userId: string,
    record: QueueRecord
  ): Promise<boolean> {
    const mp = record.mutationPayload || {};
    const updates = mp.updates || {};
    const updatePayload: Record<string, any> = {
      updated_at: new Date().toISOString(),
    };
    if (updates.status !== undefined) updatePayload.status = updates.status;
    if (updates.progress !== undefined) updatePayload.progress = updates.progress;
    if (updates.notes !== undefined) updatePayload.personal_notes = updates.notes;
    if (updates.pinned !== undefined) updatePayload.is_pinned = updates.pinned;
    if (updates.favorite !== undefined) updatePayload.is_favorite = updates.favorite;
    if (updates.title !== undefined) updatePayload.title = updates.title;
    if (updates.description !== undefined) updatePayload.description = updates.description;
    if (updates.category !== undefined) updatePayload.category = updates.category;
    if (updates.length !== undefined) updatePayload.read_time = updates.length;
    if (updates.url !== undefined) {
      updatePayload.original_url = updates.url;
      updatePayload.normalized_url = normalizeUrl(updates.url);
    }
    if (updates.status === "Completed" || updates.status === "Exploring") {
      updatePayload.explored_at = new Date().toISOString();
    }

    const targetId =
      (mp.remoteId && isValidUuid(mp.remoteId) ? mp.remoteId : undefined) ||
      (mp.resourceId && isValidUuid(mp.resourceId) ? mp.resourceId : undefined);
    const norm = mp.url ? normalizeUrl(mp.url) : null;

    let query = (supabase.from("resources") as any)
      .update(updatePayload)
      .eq("user_id", userId);

    if (targetId) query = query.eq("id", targetId);
    else if (norm) query = query.eq("normalized_url", norm);
    else throw toRemotePersistenceError({ code: "23502", message: "Missing resource identifier for offline update" }, "offlineSync:resource_update");

    const { error } = await query;
    if (error) {
      throw toRemotePersistenceError(error, "offlineSync:resource_update");
    }

    // Non-fatal activity telemetry
    try {
      const eventTypes = deriveUpdateActivityEventTypes(updates);
      const rows = eventTypes.map((eventType) => ({
        user_id: userId,
        resource_id: targetId || null,
        event_type: eventType,
        metadata: { title: updates.title, id: targetId || mp.resourceId, offline_sync: true },
      }));
      await (supabase.from("activity_events") as any).insert(rows.length === 1 ? rows[0] : rows);
    } catch {}

    // Clear isPendingSync on matching local resource
    try {
      const list = partitionedStorage.getUserResources(userId);
      const updated = list.map((item) =>
        item.id === mp.resourceId || (targetId && (item.id === targetId || item.remoteId === targetId))
          ? { ...item, isPendingSync: false }
          : item
      );
      partitionedStorage.setUserResources(userId, updated);
    } catch {}

    return true;
  }

  private async _persistResourceDelete(
    supabase: any,
    userId: string,
    record: QueueRecord
  ): Promise<boolean> {
    const mp = record.mutationPayload || {};
    const targetId =
      (mp.remoteId && isValidUuid(mp.remoteId) ? mp.remoteId : undefined) ||
      (mp.resourceId && isValidUuid(mp.resourceId) ? mp.resourceId : undefined);
    const norm = mp.url ? normalizeUrl(mp.url) : null;

    let query = (supabase.from("resources") as any)
      .delete()
      .eq("user_id", userId);

    if (targetId) query = query.eq("id", targetId);
    else if (norm) query = query.eq("normalized_url", norm);
    else throw toRemotePersistenceError({ code: "23502", message: "Missing resource identifier for offline delete" }, "offlineSync:resource_delete");

    const { error } = await query;
    if (error) {
      throw toRemotePersistenceError(error, "offlineSync:resource_delete");
    }
    return true;
  }

  private async _persistCollectionLink(
    supabase: any,
    userId: string,
    record: QueueRecord,
    reconciledCollectionIds?: Map<string, string>
  ): Promise<boolean> {
    const mp = record.mutationPayload || {};
    const resId =
      (mp.resourceRemoteId && isValidUuid(mp.resourceRemoteId) ? mp.resourceRemoteId : undefined) ||
      (mp.resourceId && isValidUuid(mp.resourceId) ? mp.resourceId : undefined);
    if (!resId) {
      throw toRemotePersistenceError({ code: "23502", message: "Missing resource UUID for collection link" }, "offlineSync:collection_link");
    }

    let colId: string | undefined =
      (mp.collectionId && reconciledCollectionIds?.get(mp.collectionId)) ||
      (mp.collectionName && reconciledCollectionIds?.get(String(mp.collectionName).toLowerCase())) ||
      (mp.collectionId && isValidUuid(mp.collectionId) ? mp.collectionId : undefined);

    if (!colId && mp.collectionName) {
      const { data: colRow, error: colLookupErr } = await (supabase.from("collections") as any)
        .select("id")
        .eq("user_id", userId)
        .ilike("name", String(mp.collectionName).trim())
        .maybeSingle();
      if (colLookupErr) throw toRemotePersistenceError(colLookupErr, "offlineSync:collection_link:lookup");
      colId = colRow?.id;
    }

    if (!colId) {
      throw toRemotePersistenceError(
        { code: "23503", message: `Target collection "${mp.collectionName || mp.collectionId}" not found remotely` },
        "offlineSync:collection_link"
      );
    }

    if (mp.action === "remove") {
      const { error } = await (supabase.from("collection_resources") as any)
        .delete()
        .eq("collection_id", colId)
        .eq("resource_id", resId);
      if (error) throw toRemotePersistenceError(error, "offlineSync:collection_link:remove");
    } else {
      const { error } = await (supabase.from("collection_resources") as any)
        .upsert({ collection_id: colId, resource_id: resId }, { onConflict: "collection_id,resource_id" });
      if (error) throw toRemotePersistenceError(error, "offlineSync:collection_link:add");
    }

    return true;
  }

  /**
   * Atomic resource creation using PostgreSQL create_resource_atomic RPC.
   */
  private async _persistResourceCreate(
    supabase: any,
    userId: string,
    record: QueueRecord,
    reconciledCollectionIds?: Map<string, string>
  ): Promise<boolean> {
    const payload = record.resourcePayload;
    const norm = normalizeUrl(payload.url);

    // Stable ID: Use the client-generated UUID
    const rawId = payload.remoteId || record.idempotencyKey || payload.id;
    const stableId = rawId && isValidUuid(rawId) ? rawId : undefined;

    const reconciledColId =
      (payload.collection && reconciledCollectionIds?.get(payload.collection.toLowerCase())) ||
      null;

    // Build parameters for create_resource_atomic RPC
    const rpcArgs = {
      p_title: payload.title || "Untitled resource",
      p_id: stableId || null,
      p_original_url: payload.url || null,
      p_normalized_url: norm,
      p_description: payload.description || null,
      p_thumbnail_url: payload.imageUrl || null,
      p_source_domain: payload.domain || null,
      p_platform: payload.source || "WEBSITE",
      p_category: payload.category || "General",
      p_status: payload.status || "To explore",
      p_personal_notes: payload.notes || null,
      p_read_time: payload.length || "5 min read",
      p_is_pinned: payload.pinned || false,
      p_is_favorite: payload.favorite || false,
      p_progress: payload.progress || 0,
      p_tags: Array.isArray(payload.tags) ? payload.tags : [],
      p_collection_id: reconciledColId,
      p_collection_name: payload.collection || null,
      p_event_metadata: { offline_sync: true },
    };

    try {
      const { data: rpcResult, error: rpcError } = await supabase.rpc(
        "create_resource_atomic",
        rpcArgs
      );

      if (rpcError) {
        const classified = classifyDbError(rpcError);

        if (rpcError.code === "PGRST202" || classified.category === "rpc_missing") {
          console.warn(
            "[OfflineSyncService] create_resource_atomic RPC not yet deployed remotely. Falling back to legacy multi-step insertion for compatibility."
          );
          return await this._persistSingleRecordLegacy(supabase, userId, record, stableId, norm);
        }

        if (classified.category === "duplicate") {
          return await this._handleUniqueConstraintRecovery(supabase, userId, stableId, norm);
        }

        throw toRemotePersistenceError(rpcError, "offlineSync:create_resource_atomic");
      }

      const serverResource = unwrapAtomicRpcResource<Record<string, any>>(rpcResult?.resource);
      if (serverResource && serverResource.id) {
        const resolvedId = serverResource.id;

        // Preserve client-assigned stable id (`item.id`) while syncing canonical `remoteId`
        try {
          const list = partitionedStorage.getUserResources(userId);
          const updated = list.map((item: any) => {
            const matchesId =
              (stableId && (item.remoteId === stableId || item.id === stableId)) ||
              item.id === payload.id;
            const matchesUrl = item.url && norm && normalizeUrl(item.url) === norm;

            if (matchesId || matchesUrl) {
              return {
                ...item,
                remoteId: resolvedId,
                isPendingSync: false,
                createdAt: serverResource.created_at || item.createdAt,
                updatedAt: serverResource.updated_at || item.updatedAt,
                tags: Array.isArray(rpcResult?.tags) && rpcResult.tags.length > 0 ? rpcResult.tags : item.tags,
                collection: rpcResult?.collection_name || item.collection,
              };
            }
            return item;
          });
          partitionedStorage.setUserResources(userId, updated);
        } catch {}

        return true;
      }

      throw new Error("RPC returned successfully but payload did not contain resource data.");
    } catch (err: any) {
      throw err;
    }
  }

  private async _handleUniqueConstraintRecovery(
    supabase: any,
    userId: string,
    stableId?: string,
    norm?: string | null
  ): Promise<boolean> {
    let existingRow: any = null;
    if (stableId) {
      const { data } = await supabase
        .from("resources")
        .select("id, user_id, normalized_url, created_at, updated_at")
        .eq("id", stableId)
        .eq("user_id", userId)
        .maybeSingle();
      existingRow = data;
    }
    if (!existingRow && norm) {
      const { data } = await supabase
        .from("resources")
        .select("id, user_id, normalized_url, created_at, updated_at")
        .eq("user_id", userId)
        .eq("normalized_url", norm)
        .maybeSingle();
      existingRow = data;
    }

    if (existingRow && existingRow.user_id === userId) {
      console.log(
        "[OfflineSyncService] Verified 23505 conflict: row belongs to authenticated user with matching URL/ID. Treated as idempotent success."
      );
      try {
        const list = partitionedStorage.getUserResources(userId);
        const updated = list.map((item: any) => {
          if (
            (stableId && (item.remoteId === stableId || item.id === stableId)) ||
            (item.url && norm && normalizeUrl(item.url) === norm)
          ) {
            return {
              ...item,
              remoteId: existingRow.id,
              isPendingSync: false,
              createdAt: existingRow.created_at || item.createdAt,
              updatedAt: existingRow.updated_at || item.updatedAt,
            };
          }
          return item;
        });
        partitionedStorage.setUserResources(userId, updated);
      } catch {}
      return true;
    }

    throw new Error(
      `Unique constraint violation could not be verified for user ${userId} and URL ${norm}.`
    );
  }

  private async _persistSingleRecordLegacy(
    supabase: any,
    userId: string,
    record: QueueRecord,
    stableId?: string,
    norm?: string | null
  ): Promise<boolean> {
    const payload = record.resourcePayload;

    if (stableId) {
      const { data: existingById } = await supabase
        .from("resources")
        .select("id")
        .eq("id", stableId)
        .eq("user_id", userId)
        .maybeSingle();

      if (existingById) {
        return true;
      }
    }

    if (norm) {
      const { data: existingByUrl } = await supabase
        .from("resources")
        .select("id")
        .eq("user_id", userId)
        .eq("normalized_url", norm)
        .maybeSingle();

      if (existingByUrl) {
        return true;
      }
    }

    const insertPayload: any = {
      id: stableId,
      user_id: userId,
      title: payload.title || "Untitled resource",
      original_url: payload.url || null,
      normalized_url: norm,
      description: payload.description || null,
      thumbnail_url: payload.imageUrl || null,
      source_domain: payload.domain || null,
      platform: payload.source || "WEBSITE",
      category: payload.category || "General",
      status: payload.status || "To explore",
      personal_notes: payload.notes || null,
      read_time: payload.length || null,
      is_pinned: payload.pinned || false,
      is_favorite: payload.favorite || false,
      progress: payload.progress || 0,
    };

    const { data: inserted, error: insertError } = await supabase
      .from("resources")
      .insert(insertPayload)
      .select()
      .single();

    if (insertError) {
      if (insertError.code === "23505") {
        return await this._handleUniqueConstraintRecovery(supabase, userId, stableId, norm);
      }
      throw new Error(`Database insert error: ${insertError.message}`);
    }

    if (!inserted || !inserted.id) {
      throw new Error("Supabase insert succeeded but returned no record.");
    }

    try {
      const list = partitionedStorage.getUserResources(userId);
      const updated = list.map((item: any) => {
        if (
          (stableId && item.remoteId === stableId) ||
          (item.url && norm && normalizeUrl(item.url) === norm)
        ) {
          return {
            ...item,
            remoteId: inserted.id,
            isPendingSync: false,
            createdAt: inserted.created_at || item.createdAt,
            updatedAt: inserted.updated_at || item.updatedAt,
          };
        }
        return item;
      });
      partitionedStorage.setUserResources(userId, updated);
    } catch {}

    try {
      await supabase.from("activity_events").insert({
        user_id: userId,
        resource_id: inserted.id,
        event_type: "CAPTURED",
        metadata: { title: inserted.title, platform: inserted.platform, offline_sync: true },
      });
    } catch {}

    if (payload.tags && payload.tags.length > 0) {
      for (const tagName of payload.tags) {
        try {
          const { data: tagRow } = await supabase
            .from("tags")
            .upsert({ user_id: userId, name: tagName }, { onConflict: "user_id,name" })
            .select("id")
            .single();

          if (tagRow) {
            await supabase.from("resource_tags").insert({
              resource_id: inserted.id,
              tag_id: tagRow.id,
            });
          }
        } catch {}
      }
    }

    if (payload.collection) {
      try {
        const { data: colRow } = await supabase
          .from("collections")
          .select("id")
          .eq("user_id", userId)
          .eq("name", payload.collection)
          .maybeSingle();

        if (colRow) {
          await supabase.from("collection_resources").insert({
            collection_id: colRow.id,
            resource_id: inserted.id,
          });
        }
      } catch {}
    }

    return true;
  }

  public isAuthError(err: any): boolean {
    return isAuthSyncError(err);
  }

  public isTransientError(err: any): boolean {
    return isTransientSyncError(err);
  }
}

export const offlineSyncService = new OfflineSyncService();
