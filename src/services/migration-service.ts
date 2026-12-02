import { getBrowserSupabase } from "@/lib/supabase/client";
import { normalizeUrl } from "./resource-service";
import { FigmaResource, CollectionItem } from "@/data/figmaResources";
import { partitionedStorage, isValidUuid } from "@/lib/storage/partitioned-storage";
import { unwrapAtomicRpcResource } from "@/lib/supabase/db-errors";

export type MigrationRecordStatus = "migrated" | "already_exists" | "failed" | "invalid";

export interface MigrationRecordOutcome {
  id?: string;
  resolvedId?: string;
  title: string;
  url?: string;
  status: MigrationRecordStatus;
  error?: string;
}

export interface MigrationResult {
  totalDetected: number;
  migratedCount: number;
  skippedDuplicates: number;
  failedCount: number;
  invalidCount: number;
  unresolvedCount: number;
  isComplete: boolean;
  errors: string[];
  records: MigrationRecordOutcome[];
}

export interface MigrationOptions {
  authEpoch?: number;
  getAuthEpoch?: () => number;
  onProgress?: (current: number, total: number) => void;
}

async function executeFallbackInsertion(
  supabase: any,
  userId: string,
  item: FigmaResource,
  candidateId: string | undefined,
  norm: string | null
): Promise<{ id?: string; isDuplicate: boolean }> {
  const insertPayload: Record<string, any> = {
    user_id: userId,
    title: item.title,
    original_url: item.url || null,
    normalized_url: norm,
    description: item.description || null,
    thumbnail_url: item.imageUrl || null,
    source_domain: item.domain || null,
    platform: item.source || "WEBSITE",
    category: item.category || "General",
    status: item.status || "To explore",
    personal_notes: item.notes || null,
    read_time: item.length || "5 min read",
    is_pinned: item.pinned || false,
    is_favorite: item.favorite || false,
    progress: item.progress || 0,
  };
  if (candidateId) {
    insertPayload.id = candidateId;
  }

  const { data: inserted, error } = await (supabase.from("resources") as any)
    .insert(insertPayload)
    .select("id")
    .single();

  if (error) {
    if (error.code === "23505") {
      return { isDuplicate: true };
    }
    throw error;
  }

  const resourceId = inserted?.id || candidateId;

  // Associate tags if any
  if (resourceId && item.tags && item.tags.length > 0) {
    for (const tagName of item.tags) {
      if (!tagName || !tagName.trim()) continue;
      const cleanTagName = tagName.trim();
      const { data: tagRow } = await (supabase.from("tags") as any)
        .upsert({ user_id: userId, name: cleanTagName }, { onConflict: "user_id,name" })
        .select("id")
        .single();

      if (tagRow?.id) {
        await (supabase.from("resource_tags") as any).upsert(
          {
            resource_id: resourceId,
            tag_id: tagRow.id,
          },
          { onConflict: "resource_id,tag_id", ignoreDuplicates: true }
        );
      }
    }
  }

  // Associate collection if specified
  if (resourceId && item.collection && item.collection.trim()) {
    const { data: colRow } = await (supabase.from("collections") as any)
      .select("id")
      .eq("user_id", userId)
      .eq("name", item.collection.trim())
      .maybeSingle();

    if (colRow?.id) {
      await (supabase.from("collection_resources") as any).upsert(
        {
          collection_id: colRow.id,
          resource_id: resourceId,
        },
        { onConflict: "collection_id,resource_id", ignoreDuplicates: true }
      );
    }
  }

  return { id: resourceId, isDuplicate: false };
}

export const migrationService = {
  // Detect whether there is local guest data that hasn't been migrated to targetUserId yet
  detectLocalData(targetUserId?: string): {
    resources: FigmaResource[];
    collections: CollectionItem[];
    hasData: boolean;
  } {
    const eligibility = partitionedStorage.detectGuestMigrationEligibility(targetUserId);
    return {
      resources: eligibility.resources,
      collections: eligibility.collections,
      hasData: eligibility.hasData,
    };
  },

  // Perform migration for an authenticated user with idempotent retry & per-record outcome tracking
  async migrateLocalToCloud(
    userId: string,
    resources: FigmaResource[],
    collections: CollectionItem[],
    optionsOrProgress?: ((current: number, total: number) => void) | MigrationOptions
  ): Promise<MigrationResult> {
    const supabase = getBrowserSupabase();
    if (!supabase) {
      throw new Error("Supabase is not configured. Cannot perform cloud migration.");
    }

    const onProgress =
      typeof optionsOrProgress === "function"
        ? optionsOrProgress
        : optionsOrProgress?.onProgress;
    const authEpoch =
      typeof optionsOrProgress === "function" ? undefined : optionsOrProgress?.authEpoch;
    const getAuthEpoch =
      typeof optionsOrProgress === "function" ? undefined : optionsOrProgress?.getAuthEpoch;

    const isAuthAborted = (): boolean => {
      if (authEpoch !== undefined && getAuthEpoch) {
        return getAuthEpoch() !== authEpoch;
      }
      return false;
    };

    const result: MigrationResult = {
      totalDetected: resources.length,
      migratedCount: 0,
      skippedDuplicates: 0,
      failedCount: 0,
      invalidCount: 0,
      unresolvedCount: 0,
      isComplete: false,
      errors: [],
      records: [],
    };

    // 1. Create safety backup with bounded retention & expiry before touching anything (LS-02)
    const backupRes = partitionedStorage.saveUserMigrationBackup(userId, {
      userId,
      timestamp: new Date().toISOString(),
      resources,
      collections,
    });
    if (!backupRes.ok) {
      console.warn(
        backupRes.quotaExceeded
          ? "Could not persist safety backup due to localStorage quota limit; proceeding with non-destructive migration."
          : "Could not persist safety backup; proceeding with non-destructive migration."
      );
    }

    // 2. Migrate collections first
    for (const col of collections) {
      if (isAuthAborted()) {
        result.errors.push("Migration aborted: active account changed during collection migration");
        result.unresolvedCount = result.totalDetected - result.migratedCount - result.skippedDuplicates;
        result.isComplete = false;
        return result;
      }

      if (!col.name || !col.name.trim()) continue;

      try {
        const { error: colErr } = await (supabase.from("collections") as any).upsert(
          {
            user_id: userId,
            name: col.name.trim(),
            description: col.note || null,
            cover_tone: col.tone || "amber",
          },
          { onConflict: "user_id,name" }
        );
        if (colErr) {
          result.errors.push(`Collection ${col.name}: ${colErr.message}`);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        result.errors.push(`Collection ${col.name}: ${msg}`);
      }
    }

    // 3. Migrate resources with duplicate detection & per-record outcome tracking
    for (let i = 0; i < resources.length; i++) {
      if (isAuthAborted()) {
        result.errors.push("Migration aborted: active account changed during resource migration");
        result.unresolvedCount = result.totalDetected - result.migratedCount - result.skippedDuplicates;
        result.isComplete = false;
        return result;
      }

      const item = resources[i];
      onProgress?.(i + 1, resources.length);

      // Validate title
      if (!item || !item.title || typeof item.title !== "string" || item.title.trim().length === 0) {
        result.invalidCount++;
        result.errors.push(`Resource at index ${i}: Invalid or missing title`);
        result.records.push({
          id: item?.id ? String(item.id) : undefined,
          title: item?.title || "Untitled resource",
          url: item?.url,
          status: "invalid",
          error: "Resource title cannot be empty",
        });
        continue;
      }

      const norm = normalizeUrl(item.url);

      // Resolve candidate UUID (must be valid RFC 4122 UUID)
      let candidateId: string | undefined = undefined;
      if (item.remoteId && isValidUuid(item.remoteId)) {
        candidateId = item.remoteId.trim();
      } else if (item.id && typeof item.id === "string" && isValidUuid(item.id)) {
        candidateId = item.id.trim();
      } else if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        candidateId = crypto.randomUUID();
      }

      // Pre-check for duplicate in cloud DB: both by UUID and normalized URL
      let isDuplicate = false;
      let matchedRemoteId: string | undefined = undefined;

      if (candidateId) {
        try {
          const { data: existingById, error: errId } = await (supabase.from("resources") as any)
            .select("id")
            .eq("user_id", userId)
            .eq("id", candidateId)
            .maybeSingle();

          if (!errId && existingById?.id) {
            isDuplicate = true;
            matchedRemoteId = existingById.id;
          }
        } catch {
          // Ignore error and continue to URL check
        }
      }

      if (!isDuplicate && norm) {
        try {
          const { data: existingByUrl, error: errUrl } = await (supabase.from("resources") as any)
            .select("id")
            .eq("user_id", userId)
            .eq("normalized_url", norm)
            .maybeSingle();

          if (!errUrl && existingByUrl?.id) {
            isDuplicate = true;
            matchedRemoteId = existingByUrl.id;
          }
        } catch {
          // Ignore error and continue
        }
      }

      if (isDuplicate) {
        result.skippedDuplicates++;
        result.records.push({
          id: String(item.id ?? ""),
          resolvedId: matchedRemoteId || candidateId,
          title: item.title,
          url: item.url,
          status: "already_exists",
        });
        continue;
      }

      // Attempt atomic creation via RPC, fallback to multi-step PostgREST if RPC not deployed
      try {
        let insertedId: string | undefined = undefined;
        let duplicateOnInsert = false;

        const { data: rpcResult, error: rpcError } = await (supabase.rpc as any)(
          "create_resource_atomic",
          {
            p_title: item.title.trim(),
            p_id: candidateId,
            p_original_url: item.url || null,
            p_normalized_url: norm,
            p_description: item.description || null,
            p_thumbnail_url: item.imageUrl || null,
            p_source_domain: item.domain || null,
            p_platform: item.source || "WEBSITE",
            p_category: item.category || "General",
            p_status: item.status || "To explore",
            p_personal_notes: item.notes || null,
            p_read_time: item.length || "5 min read",
            p_is_pinned: item.pinned || false,
            p_is_favorite: item.favorite || false,
            p_progress: item.progress || 0,
            p_tags: item.tags || [],
            p_collection_name: item.collection || null,
          }
        );

        if (rpcError) {
          if (
            rpcError.code === "PGRST202" ||
            rpcError.message?.includes("create_resource_atomic")
          ) {
            // RPC not deployed remotely; fallback to multi-step insertion
            const fallback = await executeFallbackInsertion(supabase, userId, item, candidateId, norm);
            duplicateOnInsert = fallback.isDuplicate;
            insertedId = fallback.id;
          } else if (rpcError.code === "23505") {
            // Unique constraint violation (e.g., duplicate URL or ID)
            duplicateOnInsert = true;
          } else {
            throw rpcError;
          }
        } else {
          const unwrappedResource = unwrapAtomicRpcResource<Record<string, any>>(rpcResult?.resource);
          if (rpcResult?.is_duplicate) {
            duplicateOnInsert = true;
            insertedId = unwrappedResource?.id;
          } else {
            insertedId = unwrappedResource?.id || candidateId;
          }
        }

        if (duplicateOnInsert) {
          result.skippedDuplicates++;
          result.records.push({
            id: String(item.id ?? ""),
            resolvedId: insertedId || candidateId,
            title: item.title,
            url: item.url,
            status: "already_exists",
          });
        } else {
          result.migratedCount++;
          result.records.push({
            id: String(item.id ?? ""),
            resolvedId: insertedId || candidateId,
            title: item.title,
            url: item.url,
            status: "migrated",
          });
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        result.failedCount++;
        result.errors.push(`Resource "${item.title}": ${msg}`);
        result.records.push({
          id: String(item.id ?? ""),
          title: item.title,
          url: item.url,
          status: "failed",
          error: msg,
        });
      }
    }

    result.unresolvedCount = result.failedCount + result.invalidCount;
    result.isComplete = result.unresolvedCount === 0 && result.errors.length === 0;

    // Mark migration complete in partitioned storage ONLY if unresolvedCount === 0 and no errors
    if (result.isComplete) {
      partitionedStorage.markGuestDataMigratedTo(userId);
    } else {
      console.warn(
        `[MigrationService] Cloud migration incomplete: ${result.unresolvedCount} unresolved record(s), ${result.errors.length} error(s). Guest data not marked complete.`
      );
    }

    return result;
  },
};
