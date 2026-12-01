import { getBrowserSupabase } from "@/lib/supabase/client";
import { FigmaResource } from "@/data/figmaResources";
import { mapRowToFigmaResource } from "./resource-service";
import { toRemotePersistenceError } from "@/lib/supabase/db-errors";

export const tagService = {
  // Get all unique tags for user
  async getTags(userId?: string): Promise<string[]> {
    const supabase = getBrowserSupabase();
    if (!supabase || !userId) return [];

    try {
      const { data, error } = await supabase
        .from("tags")
        .select("name")
        .eq("user_id", userId)
        .order("name", { ascending: true });

      if (error || !data) return [];
      return data.map((t: any) => t.name);
    } catch (err) {
      console.warn("getTags error:", err);
      return [];
    }
  },

  // Create or reuse tag (case-insensitive canonical reuse to reduce DB-05 race/duplicates)
  async createTag(userId: string, name: string): Promise<string | null> {
    const supabase = getBrowserSupabase();
    if (!supabase || !userId || !name.trim()) return null;

    const cleanName = name.trim();
    const { data: existingList, error: lookupError } = await (supabase.from("tags") as any)
      .select("id")
      .eq("user_id", userId)
      .ilike("name", cleanName)
      .order("created_at", { ascending: true })
      .limit(1);

    if (lookupError) {
      throw toRemotePersistenceError(lookupError, "createTag:lookup");
    }
    if (Array.isArray(existingList) && existingList[0]?.id) {
      return existingList[0].id;
    }

    const { data, error } = await (supabase.from("tags") as any)
      .upsert({ user_id: userId, name: cleanName }, { onConflict: "user_id,name" })
      .select("id")
      .single();

    if (error) {
      throw toRemotePersistenceError(error, "createTag:upsert");
    }
    return data ? data.id : null;
  },

  // Assign tags to a resource
  async assignTagsToResource(
    userId: string,
    resourceRemoteId: string,
    tagNames: string[]
  ): Promise<void> {
    const supabase = getBrowserSupabase();
    if (!supabase || !userId || !resourceRemoteId || tagNames.length === 0) return;

    for (const name of tagNames) {
      const cleanName = name.trim();
      if (!cleanName) continue;

      const tagId = await this.createTag(userId, cleanName);
      if (tagId) {
        const { error: linkError } = await (supabase.from("resource_tags") as any).upsert(
          {
            resource_id: resourceRemoteId,
            tag_id: tagId,
          },
          { onConflict: "resource_id,tag_id" }
        );
        if (linkError) {
          throw toRemotePersistenceError(linkError, "assignTagsToResource");
        }
      }
    }
  },

  // Remove a tag from a resource
  async removeTagFromResource(
    userId: string,
    resourceRemoteId: string,
    tagName: string
  ): Promise<void> {
    const supabase = getBrowserSupabase();
    if (!supabase || !userId || !resourceRemoteId) return;

    const { data: tagRow, error: lookupErr } = await (supabase.from("tags") as any)
      .select("id")
      .eq("user_id", userId)
      .ilike("name", tagName.trim())
      .maybeSingle();

    if (lookupErr) {
      throw toRemotePersistenceError(lookupErr, "removeTagFromResource:lookup");
    }

    if (tagRow) {
      const { error: delErr } = await (supabase.from("resource_tags") as any)
        .delete()
        .eq("resource_id", resourceRemoteId)
        .eq("tag_id", tagRow.id);
      if (delErr) {
        throw toRemotePersistenceError(delErr, "removeTagFromResource:delete");
      }
    }
  },

  // Search resources by tag name
  async searchByTag(userId: string, tagName: string): Promise<FigmaResource[]> {
    const supabase = getBrowserSupabase();
    if (!supabase || !userId) return [];

    try {
      const { data, error } = await supabase
        .from("tags")
        .select(`
          id,
          name,
          resource_tags (
            resources (
              *,
              resource_tags (
                tags ( name )
              ),
              collection_resources (
                collections ( name )
              )
            )
          )
        `)
        .eq("user_id", userId)
        .eq("name", tagName)
        .single();

      if (error || !data) return [];

      const list: any[] = data.resource_tags || [];
      return list
        .map((item: any) => {
          const r = item.resources;
          if (!r) return null;
          const tags = (r.resource_tags || [])
            .map((rt: any) => rt.tags?.name)
            .filter(Boolean);
          const colName = r.collection_resources?.[0]?.collections?.name;
          return mapRowToFigmaResource(r, tags, colName);
        })
        .filter(Boolean) as FigmaResource[];
    } catch (err) {
      console.warn("searchByTag error:", err);
      return [];
    }
  },
};
