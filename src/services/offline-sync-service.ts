import { getBrowserSupabase } from "@/lib/supabase/client";
import { offlineQueueDB, QueueRecord } from "@/lib/offline/offline-queue-db";
import { normalizeUrl, mapRowToFigmaResource } from "./resource-service";
import { resourceCache } from "@/lib/cache/resource-cache";
import { FigmaResource } from "@/data/figmaResources";

export interface SyncProgressEvent {
  userId: string;
  isSyncing: boolean;
  pendingCount: number;
  syncedCount: number;
  failedCount: number;
  lastError: string | null;
}

type SyncListener = (event: SyncProgressEvent) => void;

class OfflineSyncService {
  private isSyncing = false;
  private listeners: Set<SyncListener> = new Set();
  private maxAttempts = 5;

  /**
   * Immediately aborts or cancels active synchronization (e.g. on user sign-out).
   */
  cancel(): void {
    this.isSyncing = false;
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
        // Halt immediately if sync was cancelled (e.g. on user sign-out)
        if (!this.isSyncing) {
          console.log("[OfflineSyncService] Synchronization cancelled mid-batch. Halting.");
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
          const isTransient = this.isTransientError(itemErr);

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
   * Idempotent single-record persistence against Supabase PostgreSQL.
   */
  private async persistSingleRecord(
    supabase: any,
    userId: string,
    record: QueueRecord
  ): Promise<boolean> {
    const payload = record.resourcePayload;
    const norm = normalizeUrl(payload.url);

    // Stable ID: Use the client-generated UUID as remoteId
    const stableId = payload.remoteId || record.idempotencyKey;

    // 1. Idempotency Check: Check if record already exists by ID or by (user_id, normalized_url)
    if (stableId) {
      const { data: existingById } = await supabase
        .from("resources")
        .select("id")
        .eq("id", stableId)
        .eq("user_id", userId)
        .maybeSingle();

      if (existingById) {
        console.log(`[OfflineSyncService] Idempotency match: resource ${stableId} already persisted.`);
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
        console.log(`[OfflineSyncService] Idempotency match: URL ${norm} already exists in user vault.`);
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
      // Check for PostgreSQL unique violation (code 23505)
      if (insertError.code === "23505") {
        // Confirm the conflicting row belongs to the same authenticated user and represents the same normalized URL
        const { data: conflictRow } = await supabase
          .from("resources")
          .select("id, user_id, normalized_url")
          .eq("user_id", userId)
          .eq("normalized_url", norm)
          .maybeSingle();

        if (conflictRow && conflictRow.user_id === userId) {
          console.log("[OfflineSyncService] Verified 23505 conflict: row belongs to authenticated user with matching normalized URL. Treated as idempotent success.");
          // Update local cache to clear isPendingSync and set remoteId
          try {
            if (typeof window !== "undefined" && window.localStorage) {
              const raw = localStorage.getItem("devvault-local-resources");
              if (raw) {
                const list = JSON.parse(raw);
                const updated = list.map((item: any) => {
                  if (
                    (stableId && item.remoteId === stableId) ||
                    (item.url && norm && normalizeUrl(item.url) === norm)
                  ) {
                    return { ...item, remoteId: conflictRow.id, isPendingSync: false };
                  }
                  return item;
                });
                localStorage.setItem("devvault-local-resources", JSON.stringify(updated));
              }
            }
          } catch {}
          return true;
        } else {
          console.warn("[OfflineSyncService] 23505 conflict detected but conflicting row does not belong to user or match URL. Failing operation.");
          throw new Error(`Unique constraint violation could not be verified for user ${userId} and URL ${norm}.`);
        }
      }
      throw new Error(`Database insert error: ${insertError.message}`);
    }

    if (!inserted || !inserted.id) {
      throw new Error("Supabase insert succeeded but returned no record.");
    }

    // Update local cache to clear isPendingSync and set remoteId
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        const raw = localStorage.getItem("devvault-local-resources");
        if (raw) {
          const list = JSON.parse(raw);
          const updated = list.map((item: any) => {
            if (
              (stableId && item.remoteId === stableId) ||
              (item.url && norm && normalizeUrl(item.url) === norm)
            ) {
              return { ...item, remoteId: inserted.id, isPendingSync: false };
            }
            return item;
          });
          localStorage.setItem("devvault-local-resources", JSON.stringify(updated));
        }
      }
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

  /**
   * Differentiates transient network/timeout errors from permanent schema/validation rejections.
   */
  private isTransientError(err: any): boolean {
    if (!err) return false;
    const msg = (err.message || "").toLowerCase();
    if (
      msg.includes("network") ||
      msg.includes("failed to fetch") ||
      msg.includes("timeout") ||
      msg.includes("503") ||
      msg.includes("502") ||
      msg.includes("504") ||
      msg.includes("econnrefused")
    ) {
      return true;
    }
    return false;
  }
}

export const offlineSyncService = new OfflineSyncService();
