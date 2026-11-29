import { getBrowserSupabase } from "@/lib/supabase/client";
import { offlineQueueDB, QueueRecord } from "@/lib/offline/offline-queue-db";
import { normalizeUrl } from "./resource-service";
import { resourceCache } from "@/lib/cache/resource-cache";
import { partitionedStorage, isValidUuid } from "@/lib/storage/partitioned-storage";

export interface SyncProgressEvent {
  userId: string;
  isSyncing: boolean;
  pendingCount: number;
  syncedCount: number;
  failedCount: number;
  lastError: string | null;
}

export type SyncListener = (event: SyncProgressEvent) => void;

/**
 * Distinguishes authentication and session expiration errors
 * from transient and permanent data errors.
 */
export function isAuthSyncError(err: any): boolean {
  if (!err) return false;
  const msg = (err.message || "").toLowerCase();
  const code = String(err.code || "").toUpperCase();
  return (
    code === "28000" ||
    code === "401" ||
    msg.includes("auth.uid() is null") ||
    msg.includes("authentication required") ||
    msg.includes("jwt expired") ||
    msg.includes("invalid claim")
  );
}

/**
 * Differentiates transient network/timeout errors from permanent schema/validation rejections.
 */
export function isTransientSyncError(err: any): boolean {
  if (!err) return false;
  if (isAuthSyncError(err)) return false;
  const msg = (err.message || "").toLowerCase();
  const code = String(err.code || "");
  if (
    msg.includes("network") ||
    msg.includes("failed to fetch") ||
    msg.includes("timeout") ||
    msg.includes("503") ||
    msg.includes("502") ||
    msg.includes("504") ||
    msg.includes("econnrefused") ||
    code === "503" ||
    code === "502" ||
    code === "504"
  ) {
    return true;
  }
  return false;
}

class OfflineSyncService {
  private isSyncing = false;
  private currentSyncUserId: string | null = null;
  private listeners: Set<SyncListener> = new Set();
  private maxAttempts = 5;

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

  /**
   * Returns the count of pending or failed records for a specific account.
   */
  async getPendingCount(userId: string): Promise<number> {
    if (!userId || userId === "guest") return 0;
    try {
      const records = await offlineQueueDB.getPendingForUser(userId);
      return records.filter((r) => r.status === "pending" || r.status === "failed").length;
    } catch {
      return 0;
    }
  }

  /**
   * Primary synchronization orchestrator.
   * Processes all pending items for the authenticated user with strict account isolation.
   */
  async synchronize(userId: string): Promise<{
    processed: number;
    synced: number;
    failed: number;
    skipped: number;
  }> {
    // 1. Guard against concurrent sync runs or guest execution
    if (!userId || userId === "guest") {
      return { processed: 0, synced: 0, failed: 0, skipped: 0 };
    }

    if (this.isSyncing) {
      console.log("[OfflineSyncService] Synchronization already in progress, skipping.");
      return { processed: 0, synced: 0, failed: 0, skipped: 0 };
    }

    // 2. Check network connectivity
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      console.log("[OfflineSyncService] Device is offline, skipping sync.");
      return { processed: 0, synced: 0, failed: 0, skipped: 0 };
    }

    // 3. Confirm active Supabase session matches userId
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

    try {
      // 4. Recover any stale syncing records from previous crash
      await offlineQueueDB.recoverStaleSyncingRecords();

      // 5. Query pending items belonging strictly to this user
      const records = await offlineQueueDB.getPendingForUser(userId);

      this.emit({
        userId,
        isSyncing: true,
        pendingCount: records.length,
        syncedCount: 0,
        failedCount: 0,
        lastError: null,
      });

      const now = Date.now();

      for (const record of records) {
        // Halt immediately if sync was cancelled (e.g. on user sign-out) or auth switched
        if (!this.isSyncing || this.currentSyncUserId !== userId) {
          console.log("[OfflineSyncService] Synchronization cancelled or identity switched mid-batch. Halting.");
          break;
        }

        // Strict Account Isolation: Ensure record is owned by this user
        if (record.ownerUserId !== userId || record.ownerUserId === "guest") {
          skippedCount++;
          continue;
        }

        // Bounded Backoff: Check if retry delay is still active
        if (record.nextRetryAt && record.nextRetryAt > now) {
          skippedCount++;
          continue;
        }

        // Permanent failure: Skip if max attempts exceeded
        if (record.attemptCount >= this.maxAttempts) {
          failedCount++;
          continue;
        }

        // Verify session user again before remote network call to prevent cross-account writes
        const { data: freshSession } = await supabase.auth.getSession();
        if (freshSession?.session?.user?.id !== userId || !this.isSyncing) {
          console.warn("[OfflineSyncService] Session invalidated during sync loop. Aborting sync batch.");
          break;
        }

        // Acquire lease and mark syncing
        await offlineQueueDB.updateRecord(record.queueId, {
          status: "syncing",
          leaseExpiresAt: now + 45000, // 45s lease
          attemptCount: record.attemptCount + 1,
        });

        try {
          const success = await this.persistSingleRecord(supabase, userId, record);
          if (success) {
            // Definitively confirmed by Supabase: mark completed and delete from queue
            await offlineQueueDB.updateRecord(record.queueId, {
              status: "completed",
              leaseExpiresAt: null,
              lastError: null,
            });
            await offlineQueueDB.deleteRecord(record.queueId);
            syncedCount++;
          } else {
            throw new Error("Backend did not confirm persistent insertion.");
          }
        } catch (itemErr: any) {
          failedCount++;
          const errMsg = itemErr?.message || "Unknown synchronization error";
          const isAuth = isAuthSyncError(itemErr);
          const isTransient = !isAuth && isTransientSyncError(itemErr);

          if (isAuth) {
            // Authentication failure: keep pending, release lease, halt sync batch
            await offlineQueueDB.updateRecord(record.queueId, {
              status: "pending",
              leaseExpiresAt: null,
              lastError: "Authentication required or session expired during sync.",
            });
            console.warn(`[OfflineSyncService] Auth error syncing item ${record.queueId}:`, errMsg);
            this.isSyncing = false;
            break;
          }

          // Exponential backoff with jitter
          const delay = isTransient
            ? Math.min(60000, 1000 * Math.pow(2, record.attemptCount) + Math.random() * 500)
            : null;

          await offlineQueueDB.updateRecord(record.queueId, {
            status: isTransient ? "pending" : "failed",
            leaseExpiresAt: null,
            lastError: errMsg,
            nextRetryAt: delay ? Date.now() + delay : null,
          });

          console.warn(
            `[OfflineSyncService] Failed to sync item ${record.queueId} (attempt ${record.attemptCount + 1}):`,
            errMsg
          );
        }
      }

      // Invalidate query caches once sync batch finishes
      if (syncedCount > 0) {
        resourceCache.invalidateUser(userId);
      }
    } finally {
      this.isSyncing = false;
      this.currentSyncUserId = null;
      const remainingPending = await this.getPendingCount(userId);
      this.emit({
        userId,
        isSyncing: false,
        pendingCount: remainingPending,
        syncedCount,
        failedCount,
        lastError: null,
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
   * Atomic single-record persistence using deployed PostgreSQL RPC function.
   * Routes through create_resource_atomic to guarantee transactional boundary across
   * resource insertion, tag junction, collection linking, and activity logging.
   */
  public async persistSingleRecord(
    supabase: any,
    userId: string,
    record: QueueRecord
  ): Promise<boolean> {
    const payload = record.resourcePayload;
    const norm = normalizeUrl(payload.url);

    // Stable ID: Use the client-generated UUID
    const rawId = payload.remoteId || record.idempotencyKey || payload.id;
    const stableId = rawId && isValidUuid(rawId) ? rawId : undefined;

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
      p_collection_id: null,
      p_collection_name: payload.collection || null,
      p_event_metadata: { offline_sync: true },
    };

    try {
      const { data: rpcResult, error: rpcError } = await (supabase.rpc as any)(
        "create_resource_atomic",
        rpcArgs
      );

      if (rpcError) {
        // If create_resource_atomic is not yet deployed on remote PostgreSQL (PGRST202),
        // fallback strictly to the legacy multi-step sequence with explicit documentation
        if (
          rpcError.code === "PGRST202" ||
          rpcError.message?.includes("create_resource_atomic")
        ) {
          console.warn(
            "[OfflineSyncService] create_resource_atomic RPC not yet deployed remotely. Falling back to legacy multi-step insertion for compatibility."
          );
          return await this._persistSingleRecordLegacy(supabase, userId, record, stableId, norm);
        }

        // Check for 23505 unique constraint conflict
        if (rpcError.code === "23505") {
          return await this._handleUniqueConstraintRecovery(supabase, userId, stableId, norm);
        }

        throw rpcError;
      }

      if (rpcResult && rpcResult.resource) {
        const serverResource = rpcResult.resource;
        const resolvedId = serverResource.id;

        // Synchronize partitioned local storage for this user
        try {
          const list = partitionedStorage.getUserResources(userId);
          const updated = list.map((item: any) => {
            const matchesId =
              (stableId && (item.remoteId === stableId || item.id === stableId)) ||
              (item.id === payload.id);
            const matchesUrl = item.url && norm && normalizeUrl(item.url) === norm;

            if (matchesId || matchesUrl) {
              return {
                ...item,
                remoteId: resolvedId,
                isPendingSync: false,
                createdAt: serverResource.created_at || item.createdAt,
                updatedAt: serverResource.updated_at || item.updatedAt,
                tags: Array.isArray(rpcResult.tags) && rpcResult.tags.length > 0 ? rpcResult.tags : item.tags,
                collection: rpcResult.collection_name || item.collection,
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

  /**
   * Recovery handler for PostgreSQL 23505 unique constraint conflicts.
   * Verifies whether the existing conflicting row belongs to the authenticated user.
   */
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

  /**
   * Compatibility fallback strictly for un-migrated legacy databases
   * where migration 20261128000000 has not been applied.
   */
  private async _persistSingleRecordLegacy(
    supabase: any,
    userId: string,
    record: QueueRecord,
    stableId?: string,
    norm?: string | null
  ): Promise<boolean> {
    const payload = record.resourcePayload;

    // 1. Idempotency Check
    if (stableId) {
      const { data: existingById } = await supabase
        .from("resources")
        .select("id")
        .eq("id", stableId)
        .eq("user_id", userId)
        .maybeSingle();

      if (existingById) {
        console.log(`[OfflineSyncService] Legacy fallback: resource ${stableId} already persisted.`);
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
        console.log(`[OfflineSyncService] Legacy fallback: URL ${norm} already exists in user vault.`);
        return true;
      }
    }

    // 2. Perform Insert into public.resources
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

    // Update partitioned local cache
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

    // 3. Log Activity Event
    try {
      await supabase.from("activity_events").insert({
        user_id: userId,
        resource_id: inserted.id,
        event_type: "CAPTURED",
        metadata: { title: inserted.title, platform: inserted.platform, offline_sync: true },
      });
    } catch {}

    // 4. Handle Tags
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

    // 5. Handle Collection Shelf Assignment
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
