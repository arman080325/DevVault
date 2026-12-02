import { getBrowserSupabase } from "@/lib/supabase/client";
import { CollectionItem, FigmaResource } from "@/data/figmaResources";
import { mapRowToFigmaResource } from "./resource-service";
import { partitionedStorage } from "@/lib/storage/partitioned-storage";
import { toRemotePersistenceError } from "@/lib/supabase/db-errors";

export const collectionService = {
  // Fetch all collections with accurate counts derived from collection_resources
  async fetchCollections(userId?: string): Promise<CollectionItem[]> {
    const result = await this.fetchCollectionsWithStatus(userId);
    return result.items;
  },

  /**
   * AUTH-02: Distinguishes an authoritative empty cloud collection list (`fromRemote: true`)
   * from a failed remote fetch (`fromRemote: false`, preserving cached local data).
   */
  async fetchCollectionsWithStatus(
    userId?: string
  ): Promise<{ items: CollectionItem[]; fromRemote: boolean; error?: unknown }> {
    const supabase = getBrowserSupabase();

    if (!supabase || !userId) {
      return { items: partitionedStorage.getUserCollections(userId), fromRemote: false };
    }

    try {
      const { data, error } = await supabase
        .from("collections")
        .select(`
          id,
          name,
          description,
          cover_tone,
          collection_resources ( count )
        `)
        .eq("user_id", userId)
        .order("created_at", { ascending: true });

      if (error) throw error;

      const cols = (data || []).map((c: any) => ({
        id: c.id,
        name: c.name,
        note: c.description || "",
        tone: c.cover_tone || "rust",
        count: c.collection_resources?.[0]?.count || 0,
      }));
      partitionedStorage.setUserCollections(userId, cols);
      return { items: cols, fromRemote: true };
    } catch (err) {
      console.warn("fetchCollections remote error:", err);
      return {
        items: partitionedStorage.getUserCollections(userId),
        fromRemote: false,
        error: err,
      };
    }
  },

  // Create a new collection
  async createCollection(
    userId: string | null,
    item: CollectionItem
  ): Promise<CollectionItem> {
    const supabase = getBrowserSupabase();
    let createdItem: CollectionItem = { ...item };

    if (supabase && userId) {
      const { data, error } = await (supabase.from("collections") as any)
        .upsert(
          {
            user_id: userId,
            name: item.name,
            description: item.note,
            cover_tone: item.tone,
          },
          { onConflict: "user_id,name" }
        )
        .select("id, name, description, cover_tone")
        .single();

      if (error) {
        throw toRemotePersistenceError(error, "createCollection");
      }
      if (data) {
        createdItem.id = data.id;

        // Log Activity: COLLECTION_CREATED (non-fatal telemetry)
        try {
          await (supabase.from("activity_events") as any).insert({
            user_id: userId,
            event_type: "COLLECTION_CREATED",
            metadata: { name: item.name },
          });
        } catch (telemetryErr) {
          console.warn("createCollection activity telemetry warning:", telemetryErr);
        }
      }
    }

    try {
      const existing = partitionedStorage.getUserCollections(userId);
      const updated = [createdItem, ...existing.filter((c) => c.name !== item.name)];
      partitionedStorage.setUserCollections(userId, updated);
    } catch {}

    return createdItem;
  },

  // Rename a collection
  async renameCollection(
    userId: string | null,
    oldName: string,
    newName: string
  ): Promise<void> {
    const supabase = getBrowserSupabase();

    if (supabase && userId) {
      const { error } = await (supabase.from("collections") as any)
        .update({ name: newName })
        .eq("user_id", userId)
        .eq("name", oldName);
      if (error) {
        throw toRemotePersistenceError(error, "renameCollection");
      }
    }

    try {
      const list = partitionedStorage.getUserCollections(userId);
      const updated = list.map((c) => (c.name === oldName ? { ...c, name: newName } : c));
      partitionedStorage.setUserCollections(userId, updated);

      // Synchronize resource collection references in partitioned cache
      const resList = partitionedStorage.getUserResources(userId);
      if (resList.length > 0) {
        const updatedRes = resList.map((r) =>
          r.collection === oldName ? { ...r, collection: newName } : r
        );
        partitionedStorage.setUserResources(userId, updatedRes);
      }
    } catch {}
  },

  // Update collection note and tone
  async updateCollection(
    userId: string | null,
    name: string,
    updates: { note?: string; tone?: CollectionItem["tone"] }
  ): Promise<void> {
    const supabase = getBrowserSupabase();

    if (supabase && userId) {
      const payload: any = {};
      if (updates.note !== undefined) payload.description = updates.note;
      if (updates.tone !== undefined) payload.cover_tone = updates.tone;

      const { error } = await (supabase.from("collections") as any)
        .update(payload)
        .eq("user_id", userId)
        .eq("name", name);
      if (error) {
        throw toRemotePersistenceError(error, "updateCollection");
      }
    }

    try {
      const list = partitionedStorage.getUserCollections(userId);
      const updated = list.map((c) =>
        c.name === name ? { ...c, ...updates } : c
      );
      partitionedStorage.setUserCollections(userId, updated);
    } catch {}
  },

  // Delete a collection
  async deleteCollection(
    userId: string | null,
    name: string,
    collectionId?: string
  ): Promise<void> {
    const supabase = getBrowserSupabase();

    if (supabase && userId) {
      let query = (supabase.from("collections") as any).delete().eq("user_id", userId);
      if (collectionId) {
        query = query.eq("id", collectionId);
      } else {
        query = query.eq("name", name);
      }
      const { error } = await query;
      if (error) {
        throw toRemotePersistenceError(error, "deleteCollection");
      }
    }

    try {
      const list = partitionedStorage.getUserCollections(userId);
      const filtered = list.filter((c) =>
        collectionId ? c.id !== collectionId : c.name !== name
      );
      partitionedStorage.setUserCollections(userId, filtered);

      // Clear collection references from resources in partitioned cache
      const resList = partitionedStorage.getUserResources(userId);
      if (resList.length > 0) {
        const updatedRes = resList.map((r) =>
          r.collection === name ? { ...r, collection: undefined } : r
        );
        partitionedStorage.setUserResources(userId, updatedRes);
      }
    } catch {}
  },

  // Add resource to collection
  async addResourceToCollection(
    userId: string | null,
    collectionName: string,
    resourceRemoteId: string
  ): Promise<void> {
    const supabase = getBrowserSupabase();
    if (!supabase || !userId) return;

    // Find collection id
    const { data: col, error: findErr } = await (supabase.from("collections") as any)
      .select("id")
      .eq("user_id", userId)
      .eq("name", collectionName)
      .single();

    if (findErr) {
      throw toRemotePersistenceError(findErr, "addResourceToCollection:find");
    }
    if (!col) return;

    const { error: linkErr } = await (supabase.from("collection_resources") as any).insert({
      collection_id: col.id,
      resource_id: resourceRemoteId,
    });
    if (linkErr && linkErr.code !== "23505") {
      throw toRemotePersistenceError(linkErr, "addResourceToCollection:insert");
    }

    // Log activity (non-fatal telemetry)
    try {
      await (supabase.from("activity_events") as any).insert({
        user_id: userId,
        resource_id: resourceRemoteId,
        event_type: "COLLECTION_ADDED",
        metadata: { collection: collectionName },
      });
    } catch (telemetryErr) {
      console.warn("addResourceToCollection activity telemetry warning:", telemetryErr);
    }
  },

  // Remove resource from collection
  async removeResourceFromCollection(
    userId: string | null,
    collectionName: string,
    resourceRemoteId: string
  ): Promise<void> {
    const supabase = getBrowserSupabase();
    if (!supabase || !userId) return;

    const { data: col, error: findErr } = await (supabase.from("collections") as any)
      .select("id")
      .eq("user_id", userId)
      .eq("name", collectionName)
      .single();

    if (findErr) {
      throw toRemotePersistenceError(findErr, "removeResourceFromCollection:find");
    }
    if (!col) return;

    const { error: delErr } = await (supabase.from("collection_resources") as any)
      .delete()
      .eq("collection_id", col.id)
      .eq("resource_id", resourceRemoteId);
    if (delErr) {
      throw toRemotePersistenceError(delErr, "removeResourceFromCollection:delete");
    }
  },

  // Fetch collection contents (all resources inside a collection)
  async fetchCollectionContents(
    userId: string | null,
    collectionName: string
  ): Promise<FigmaResource[]> {
    const supabase = getBrowserSupabase();
    if (!supabase || !userId) return [];

    try {
      const { data, error } = await supabase
        .from("collections")
        .select(`
          id,
          name,
          collection_resources (
            resources (
              *,
              resource_tags (
                tags ( name )
              )
            )
          )
        `)
        .eq("user_id", userId)
        .eq("name", collectionName)
        .single();

      if (error || !data) return [];

      const collectionResources: any[] = data.collection_resources || [];
      return collectionResources
        .map((cr: any) => {
          const r = cr.resources;
          if (!r) return null;
          const tags = (r.resource_tags || [])
            .map((rt: any) => rt.tags?.name)
            .filter(Boolean);
          return mapRowToFigmaResource(r, tags, collectionName);
        })
        .filter(Boolean) as FigmaResource[];
    } catch (err) {
      console.warn("fetchCollectionContents error:", err);
      return [];
    }
  },

  // Save collections to partitioned local cache
  saveLocalCollections(collections: CollectionItem[], userId?: string | null) {
    try {
      partitionedStorage.setUserCollections(userId, collections);
    } catch {}
  },
};
