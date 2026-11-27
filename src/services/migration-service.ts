import { getBrowserSupabase } from "@/lib/supabase/client";
import { normalizeUrl } from "./resource-service";
import { FigmaResource, CollectionItem } from "@/data/figmaResources";
import { partitionedStorage } from "@/lib/storage/partitioned-storage";

export interface MigrationResult {
  totalDetected: number;
  migratedCount: number;
  skippedDuplicates: number;
  errors: string[];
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

  // Perform migration for an authenticated user
  async migrateLocalToCloud(
    userId: string,
    resources: FigmaResource[],
    collections: CollectionItem[],
    onProgress?: (current: number, total: number) => void
  ): Promise<MigrationResult> {
    const supabase = getBrowserSupabase();
    if (!supabase) {
      throw new Error("Supabase is not configured. Cannot perform cloud migration.");
    }

    const result: MigrationResult = {
      totalDetected: resources.length,
      migratedCount: 0,
      skippedDuplicates: 0,
      errors: [],
    };

    // 1. Create safety backup before touching anything
    try {
      const backupKey = `devvault-backup-${userId}-${Date.now()}`;
      if (typeof window !== "undefined" && window.localStorage) {
        localStorage.setItem(
          backupKey,
          JSON.stringify({
            userId,
            timestamp: new Date().toISOString(),
            resources,
            collections,
          })
        );
      }
    } catch (err) {
      console.warn("Could not save backup:", err);
    }

    // 2. Migrate collections first
    for (const col of collections) {
      try {
        await (supabase.from("collections") as any).upsert(
          {
            user_id: userId,
            name: col.name,
            description: col.note,
            cover_tone: col.tone,
          },
          { onConflict: "user_id,name" }
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        result.errors.push(`Collection ${col.name}: ${msg}`);
      }
    }

    // 3. Migrate resources with duplicate detection
    for (let i = 0; i < resources.length; i++) {
      const item = resources[i];
      onProgress?.(i + 1, resources.length);

      const norm = normalizeUrl(item.url);

      // Check for duplicate in DB
      if (norm) {
        const { data: existing } = await (supabase.from("resources") as any)
          .select("id")
          .eq("user_id", userId)
          .eq("normalized_url", norm)
          .maybeSingle();

        if (existing) {
          result.skippedDuplicates++;
          continue;
        }
      }

      try {
        const { data: inserted, error } = await (supabase.from("resources") as any)
          .insert({
            user_id: userId,
            title: item.title,
            original_url: item.url || null,
            normalized_url: norm,
            description: item.description || null,
            thumbnail_url: item.imageUrl || null,
            source_domain: item.domain || null,
            platform: item.source || "WEBSITE",
            category: item.category || "General",
            status: item.status,
            personal_notes: item.notes || null,
            read_time: item.length || null,
            is_pinned: item.pinned || false,
            is_favorite: item.favorite || false,
            progress: item.progress || 0,
          })
          .select()
          .single();

        if (error) throw error;

        // Associate tags
        if (inserted && item.tags && item.tags.length > 0) {
          for (const tagName of item.tags) {
            const { data: tagRow } = await (supabase.from("tags") as any)
              .upsert({ user_id: userId, name: tagName }, { onConflict: "user_id,name" })
              .select("id")
              .single();

            if (tagRow) {
              await (supabase.from("resource_tags") as any).insert({
                resource_id: inserted.id,
                tag_id: tagRow.id,
              });
            }
          }
        }

        // Associate collection if specified
        if (inserted && item.collection) {
          const { data: colRow } = await (supabase.from("collections") as any)
            .select("id")
            .eq("user_id", userId)
            .eq("name", item.collection)
            .maybeSingle();

          if (colRow) {
            await (supabase.from("collection_resources") as any).insert({
              collection_id: colRow.id,
              resource_id: inserted.id,
            });
          }
        }

        result.migratedCount++;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        result.errors.push(`Resource "${item.title}": ${msg}`);
      }
    }

    // Mark migration complete in partitioned storage ONLY if no errors occurred
    if (result.errors.length === 0) {
      partitionedStorage.markGuestDataMigratedTo(userId);
    } else {
      console.warn(
        `[MigrationService] Cloud migration encountered ${result.errors.length} error(s). Partial migration not marked complete.`
      );
    }

    return result;
  },
};
