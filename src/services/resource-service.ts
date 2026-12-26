import { getBrowserSupabase } from "@/lib/supabase/client";
import { emitTelemetry } from "@/lib/observability/telemetry";
import { type ResourceRow } from "@/lib/supabase/types";
import {
  FigmaResource,
  SortOption,
  PaginatedResult,
  PaginationParams,
} from "@/data/figmaResources";
import { ResourceKind } from "@/components/resources/resource-art";
import {
  searchResources as searchMatcherResources,
  sortResources,
  SearchMatchOptions,
  resolveDatePresetBoundaries,
  paginateResources,
} from "@/lib/search/search-matcher";
import { resourceCache } from "@/lib/cache/resource-cache";
import { offlineQueueDB, generateStableUuid, normalizeQueueStatus } from "@/lib/offline/offline-queue-db";
import { partitionedStorage, isValidUuid } from "@/lib/storage/partitioned-storage";
import {
  classifyDbError,
  RemotePersistenceError,
  resolveOrCreateCanonicalTagId,
  toRemotePersistenceError,
  unwrapAtomicRpcResource,
} from "@/lib/supabase/db-errors";

export type ResourceActivityEventType =
  | "COMPLETED"
  | "EXPLORED"
  | "FAVORITED"
  | "PINNED"
  | "UNPINNED"
  | "UPDATED";

/**
 * Derives canonical DB-checked activity_events types for resource updates.
 * Supports EXPLORED (`status === "Exploring"`), COMPLETED (`status === "Completed"`),
 * FAVORITED (`favorite === true`), PINNED/UNPINNED, and falls back to UPDATED.
 */
export function deriveUpdateActivityEventTypes(
  updates: Partial<FigmaResource>
): ResourceActivityEventType[] {
  const events: ResourceActivityEventType[] = [];

  if (updates.status === "Completed") {
    events.push("COMPLETED");
  } else if (updates.status === "Exploring") {
    events.push("EXPLORED");
  }

  if (updates.favorite === true) {
    events.push("FAVORITED");
  } else if (updates.pinned !== undefined) {
    events.push(updates.pinned ? "PINNED" : "UNPINNED");
  }

  return events.length > 0 ? events : ["UPDATED"];
}

export interface SearchResourceCriteria {
  query?: string;
  platform?: string;
  category?: string;
  status?: string;
  collection?: string;
  tag?: string;
  tags?: string[];
  favorite?: boolean;
  pinned?: boolean;
  bookmarked?: boolean;
  dateFrom?: string | Date;
  dateTo?: string | Date;
  datePreset?: "all" | "today" | "7d" | "30d" | "year";
  sortOrder?: SortOption;
  signal?: AbortSignal;
  page?: number;
  pageSize?: number;
}

export function normalizeUrl(rawUrl?: string): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    // Lowercase host and pathname, trim trailing slash
    let clean = (parsed.hostname + parsed.pathname).toLowerCase();
    if (clean.endsWith("/")) {
      clean = clean.slice(0, -1);
    }
    return clean;
  } catch {
    return rawUrl.trim().toLowerCase().replace(/\/$/, "");
  }
}

export function formatDisplayDate(dateInput?: string | Date | null): string {
  if (!dateInput) return "Recently";
  const date = typeof dateInput === "string" ? new Date(dateInput) : dateInput;
  if (isNaN(date.getTime())) return typeof dateInput === "string" ? dateInput : "Recently";

  const now = new Date();
  const isCurrentYear = date.getFullYear() === now.getFullYear();

  if (isCurrentYear) {
    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    });
  }
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function mapRowToFigmaResource(
  row: ResourceRow,
  tags: string[] = [],
  collectionName?: string
): FigmaResource {
  // Map platform to ResourceKind
  let kind: ResourceKind = "article";
  const p = (row.platform || "").toUpperCase();
  if (p === "GITHUB") kind = "github";
  else if (p === "YOUTUBE") kind = "video";
  else if (p === "INSTAGRAM") kind = "instagram";
  else if (p === "DOCS") kind = "docs";
  else if (p === "MOTION") kind = "motion";
  else if (p === "DESIGN" || p === "TOOL") kind = "article";

  const createdAt = row.created_at;
  const updatedAt = row.updated_at || row.created_at;

  return {
    id: row.id,
    remoteId: row.id,
    kind,
    source: row.platform || "Web",
    domain: row.source_domain || "web",
    title: row.title,
    description: row.description || "",
    category: row.category || "General",
    length: row.read_time || "5 min read",
    saved: formatDisplayDate(createdAt),
    status: row.status,
    progress: row.progress || 0,
    collection: collectionName,
    url: row.original_url || undefined,
    notes: row.personal_notes || undefined,
    tags: tags.length > 0 ? tags : [row.category || "General"],
    pinned: row.is_pinned,
    favorite: row.is_favorite,
    imageUrl: row.thumbnail_url || undefined,
    createdAt: createdAt || undefined,
    updatedAt: updatedAt || undefined,
  };
}

export const resourceService = {
  // Check if resource already exists by URL
  async checkDuplicateUrl(
    userId: string,
    url?: string
  ): Promise<boolean> {
    const norm = normalizeUrl(url);
    if (!norm) return false;

    const supabase = getBrowserSupabase();
    if (!supabase) {
      // Local fallback check
      try {
        const list = partitionedStorage.getUserResources(userId);
        return list.some((r) => normalizeUrl(r.url) === norm);
      } catch {}
      return false;
    }

    try {
      const { data, error } = await supabase
        .from("resources")
        .select("id")
        .eq("user_id", userId)
        .eq("normalized_url", norm)
        .maybeSingle();

      if (error) return false;
      return Boolean(data);
    } catch {
      return false;
    }
  },

  // Helper to read partitioned local cache
  getLocalResources(userId?: string | null): FigmaResource[] {
    return partitionedStorage.getUserResources(userId);
  },

  // Explicit cache invalidation trigger
  invalidateCache(userId?: string | null): void {
    resourceCache.invalidateUser(userId);
  },

  // Fetch all resources with tags & collections for current user
  async fetchResources(
    userId?: string | null,
    params?: PaginationParams
  ): Promise<FigmaResource[]> {
    if (params?.page !== undefined || params?.pageSize !== undefined) {
      const paginated = await this.fetchResourcesPaginated(userId, params);
      return paginated.items;
    }

    const result = await this.fetchResourcesWithStatus(userId);
    return result.items;
  },

  /**
   * AUTH-02: Distinguishes an authoritative empty cloud vault (`fromRemote: true, items: []`)
   * from a failed remote fetch (`fromRemote: false`, preserving cached local data).
   */
  async fetchResourcesWithStatus(
    userId?: string | null
  ): Promise<{ items: FigmaResource[]; fromRemote: boolean; error?: unknown }> {
    const supabase = getBrowserSupabase();
    if (!supabase || !userId) {
      return { items: this.getLocalResources(userId), fromRemote: false };
    }

    try {
      const { data: rows, error } = await supabase
        .from("resources")
        .select(`
          *,
          resource_tags (
            tags ( name )
          ),
          collection_resources (
            collections ( name )
          )
        `)
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false });

      if (error) throw error;

      const items = (rows || []).map((r: any) => {
        const tags = (r.resource_tags || [])
          .map((rt: any) => rt.tags?.name)
          .filter(Boolean);
        const colName = r.collection_resources?.[0]?.collections?.name;
        return mapRowToFigmaResource(r, tags, colName);
      });

      // Authoritatively sync partitioned local cache (including [] when vault is empty)
      partitionedStorage.setUserResources(userId, items);
      return { items, fromRemote: true };
    } catch (err) {
      console.warn("fetchResources error, falling back to local storage:", err);
      return { items: this.getLocalResources(userId), fromRemote: false, error: err };
    }
  },

  // Paginated user resources retrieval
  async fetchResourcesPaginated(
    userId?: string | null,
    params?: PaginationParams
  ): Promise<PaginatedResult<FigmaResource>> {
    const page = Math.max(1, params?.page ?? 1);
    const pageSize = Math.max(1, params?.pageSize ?? 24);
    const supabase = getBrowserSupabase();

    if (!supabase || !userId) {
      const local = this.getLocalResources(userId);
      return paginateResources(local, page, pageSize);
    }

    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    try {
      const { data: rows, count, error } = await supabase
        .from("resources")
        .select(`
          *,
          resource_tags (
            tags ( name )
          ),
          collection_resources (
            collections ( name )
          )
        `, { count: "exact" })
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to);

      if (error) throw error;

      const totalCount = count ?? (rows ? rows.length : 0);
      const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

      const items = (rows || []).map((r: any) => {
        const tags = (r.resource_tags || [])
          .map((rt: any) => rt.tags?.name)
          .filter(Boolean);
        const colName = r.collection_resources?.[0]?.collections?.name;
        return mapRowToFigmaResource(r, tags, colName);
      });

      return {
        items,
        totalCount,
        page,
        pageSize,
        totalPages,
        hasMore: page < totalPages,
      };
    } catch (err) {
      console.warn("fetchResourcesPaginated error, falling back to local storage:", err);
      const local = this.getLocalResources(userId);
      return paginateResources(local, page, pageSize);
    }
  },

  // Local cache search fallback using normalized search-matcher
  searchLocalCache(
    criteria?: SearchResourceCriteria,
    userId?: string | null
  ): FigmaResource[] {
    const paginated = this.searchLocalCachePaginated(criteria, userId);
    return paginated.items;
  },

  // Local cache search fallback with pagination
  searchLocalCachePaginated(
    criteria?: SearchResourceCriteria,
    userId?: string | null
  ): PaginatedResult<FigmaResource> {
    const list = this.getLocalResources(userId);
    const cleanQ = (criteria?.query || "").trim();
    const combinedTags: string[] = [];
    if (Array.isArray(criteria?.tags) && criteria.tags.length > 0) {
      combinedTags.push(...criteria.tags.filter(Boolean));
    }
    if (criteria?.tag && !combinedTags.includes(criteria.tag)) {
      combinedTags.push(criteria.tag);
    }

    const matched = searchMatcherResources(list, cleanQ, {
      platform: criteria?.platform,
      status: criteria?.status,
      category: criteria?.category,
      collection: criteria?.collection,
      tag: criteria?.tag,
      tags: combinedTags,
      favorite: criteria?.favorite,
      pinned: criteria?.pinned,
      bookmarked: criteria?.bookmarked,
      dateFrom: criteria?.dateFrom,
      dateTo: criteria?.dateTo,
      datePreset: criteria?.datePreset,
      sortOrder: criteria?.sortOrder,
    });

    const page = Math.max(1, criteria?.page ?? 1);
    const pageSize = Math.max(1, criteria?.pageSize ?? 24);
    return paginateResources(matched, page, pageSize);
  },

  // Dedicated search service supporting Supabase RLS, AbortSignal, and local fallback
  async searchResources(
    userId?: string | null,
    criteria?: SearchResourceCriteria
  ): Promise<FigmaResource[]> {
    const paginated = await this.searchResourcesPaginated(userId, criteria);
    return paginated.items;
  },

  // Paginated search service with LRU query caching, request deduplication, and RLS
  async searchResourcesPaginated(
    userId?: string | null,
    criteria?: SearchResourceCriteria
  ): Promise<PaginatedResult<FigmaResource>> {
    const page = Math.max(1, criteria?.page ?? 1);
    const pageSize = Math.max(1, criteria?.pageSize ?? 24);

    if (criteria?.signal?.aborted) {
      return {
        items: [],
        totalCount: 0,
        page,
        pageSize,
        totalPages: 1,
        hasMore: false,
      };
    }

    const cacheKey = resourceCache.generateKey(userId, criteria);
    const cached = resourceCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const inFlight = resourceCache.getInFlight(cacheKey);
    if (inFlight) {
      return inFlight;
    }

    const executionPromise = (async (): Promise<PaginatedResult<FigmaResource>> => {
      const supabase = getBrowserSupabase();
      if (!supabase || !userId) {
        return this.searchLocalCachePaginated(criteria, userId);
      }

      if (criteria?.signal?.aborted) {
        return {
          items: [],
          totalCount: 0,
          page,
          pageSize,
          totalPages: 1,
          hasMore: false,
        };
      }

      const cleanQ = (criteria?.query || "").trim();
      const combinedTags: string[] = [];
      if (Array.isArray(criteria?.tags) && criteria.tags.length > 0) {
        combinedTags.push(...criteria.tags.filter(Boolean));
      }
      if (criteria?.tag && !combinedTags.includes(criteria.tag)) {
        combinedTags.push(criteria.tag);
      }

      const dateBoundaries = resolveDatePresetBoundaries(criteria?.datePreset);
      const resolvedFrom = criteria?.dateFrom
        ? new Date(criteria.dateFrom).toISOString()
        : dateBoundaries.dateFrom
        ? dateBoundaries.dateFrom.toISOString()
        : null;
      const resolvedTo = criteria?.dateTo
        ? new Date(criteria.dateTo).toISOString()
        : dateBoundaries.dateTo
        ? dateBoundaries.dateTo.toISOString()
        : null;

      const hasActiveFilters = Boolean(
        cleanQ ||
        (criteria?.platform && criteria.platform !== "All") ||
        (criteria?.category && criteria.category !== "All") ||
        (criteria?.status && criteria.status !== "All") ||
        (criteria?.collection && criteria.collection !== "All") ||
        combinedTags.length > 0 ||
        typeof criteria?.favorite === "boolean" ||
        typeof criteria?.pinned === "boolean" ||
        typeof criteria?.bookmarked === "boolean" ||
        resolvedFrom ||
        resolvedTo
      );

      if (!hasActiveFilters) {
        return this.fetchResourcesPaginated(userId, { page, pageSize });
      }

      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      // 1. Try PostgreSQL search RPC function if available
      try {
        const rpcParams: Record<string, any> = {
          search_query: cleanQ || null,
          filter_platform:
            criteria?.platform && criteria.platform !== "All"
              ? criteria.platform
              : null,
          filter_category:
            criteria?.category && criteria.category !== "All"
              ? criteria.category
              : null,
          filter_status:
            criteria?.status && criteria.status !== "All"
              ? criteria.status
              : null,
          filter_collection:
            criteria?.collection && criteria.collection !== "All"
              ? criteria.collection
              : null,
          filter_tags: combinedTags.length > 0 ? combinedTags : null,
          filter_favorite:
            typeof criteria?.favorite === "boolean" ? criteria.favorite : null,
          filter_pinned:
            typeof criteria?.pinned === "boolean" ? criteria.pinned : null,
          filter_date_from: resolvedFrom,
          filter_date_to: resolvedTo,
          filter_bookmarked:
            typeof criteria?.bookmarked === "boolean" ? criteria.bookmarked : null,
        };

        let rpcBuilder = supabase.rpc("search_user_resources", rpcParams, {
          count: "exact",
        });

        if (criteria?.signal && typeof rpcBuilder.abortSignal === "function") {
          rpcBuilder = rpcBuilder.abortSignal(criteria.signal);
        }

        rpcBuilder = rpcBuilder.range(from, to);

        const { data: rpcRows, error: rpcError, count } = await rpcBuilder;

        if (!rpcError && Array.isArray(rpcRows)) {
          const totalCount = count ?? rpcRows.length;
          const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

          if (rpcRows.length === 0) {
            return {
              items: [],
              totalCount: totalCount || 0,
              page,
              pageSize,
              totalPages,
              hasMore: false,
            };
          }

          // Fetch junction tags and collections ONLY for the active page slice
          const resourceIds = rpcRows.map((r: any) => r.id);
          let junctionQuery = supabase
            .from("resources")
            .select(`
              id,
              resource_tags ( tags ( name ) ),
              collection_resources ( collections ( name ) )
            `)
            .in("id", resourceIds)
            .eq("user_id", userId);

          if (criteria?.signal && typeof (junctionQuery as any).abortSignal === "function") {
            junctionQuery = (junctionQuery as any).abortSignal(criteria.signal);
          }

          const { data: junctionRows } = await junctionQuery;
          const junctionMap = new Map<string, { tags: string[]; colName?: string }>();
          if (junctionRows) {
            for (const jr of junctionRows as any[]) {
              const tags = (jr.resource_tags || [])
                .map((t: any) => t.tags?.name)
                .filter(Boolean);
              const colName = jr.collection_resources?.[0]?.collections?.name;
              junctionMap.set(jr.id, { tags, colName });
            }
          }

          let mapped = rpcRows.map((r: any) => {
            const j = junctionMap.get(r.id);
            return mapRowToFigmaResource(r, j?.tags || [], j?.colName);
          });

          if (criteria?.sortOrder && criteria.sortOrder !== "relevance") {
            mapped = sortResources(mapped, criteria.sortOrder, cleanQ);
          }

          return {
            items: mapped,
            totalCount,
            page,
            pageSize,
            totalPages,
            hasMore: page < totalPages,
          };
        }
      } catch {
        // Fallback to PostgREST query if RPC is unavailable
      }

      if (criteria?.signal?.aborted) {
        return {
          items: [],
          totalCount: 0,
          page,
          pageSize,
          totalPages: 1,
          hasMore: false,
        };
      }

      // 2. Fallback PostgREST query with range pagination and RLS enforcement
      // DB-04: Honor relational collection and tag filters in fallback path
      let scopedIds: string[] | null = null;

      if (criteria?.collection && criteria.collection !== "All" && criteria.collection.trim()) {
        const colFilter = criteria.collection.trim();
        let colQuery = supabase
          .from("collections")
          .select("id")
          .eq("user_id", userId);
        colQuery = isValidUuid(colFilter)
          ? colQuery.or(`id.eq.${colFilter},name.ilike.${colFilter}`)
          : colQuery.ilike("name", colFilter);

        const { data: matchedCols } = await colQuery;
        const colIds = (matchedCols || []).map((c: any) => c.id);
        if (colIds.length === 0) {
          return {
            items: [],
            totalCount: 0,
            page,
            pageSize,
            totalPages: 1,
            hasMore: false,
          };
        }

        const { data: colLinks } = await supabase
          .from("collection_resources")
          .select("resource_id")
          .in("collection_id", colIds);
        const colResIds = Array.from(new Set((colLinks || []).map((l: any) => l.resource_id)));
        if (colResIds.length === 0) {
          return {
            items: [],
            totalCount: 0,
            page,
            pageSize,
            totalPages: 1,
            hasMore: false,
          };
        }
        scopedIds = colResIds;
      }

      if (combinedTags.length > 0) {
        const cleanReqTags = Array.from(
          new Set(combinedTags.map((t) => t.trim().toLowerCase()).filter(Boolean))
        );
        if (cleanReqTags.length > 0) {
          const { data: userTags } = await supabase
            .from("tags")
            .select("id, name")
            .eq("user_id", userId);

          const tagIdMap = new Map<string, string[]>();
          for (const t of (userTags || []) as any[]) {
            const key = String(t.name || "").trim().toLowerCase();
            if (!tagIdMap.has(key)) tagIdMap.set(key, []);
            tagIdMap.get(key)!.push(t.id);
          }

          let intersectingResourceIds: Set<string> | null = null;
          for (const reqTag of cleanReqTags) {
            const matchingTagIds = tagIdMap.get(reqTag) || [];
            if (matchingTagIds.length === 0) {
              return {
                items: [],
                totalCount: 0,
                page,
                pageSize,
                totalPages: 1,
                hasMore: false,
              };
            }
            const { data: tagLinks } = await supabase
              .from("resource_tags")
              .select("resource_id")
              .in("tag_id", matchingTagIds);

            const resIdsForTag = new Set<string>(
              (tagLinks || []).map((l: any) => String(l.resource_id))
            );
            if (intersectingResourceIds === null) {
              intersectingResourceIds = resIdsForTag;
            } else {
              const prevSet: Set<string> = intersectingResourceIds;
              intersectingResourceIds = new Set(
                Array.from(prevSet).filter((id) => resIdsForTag.has(id))
              );
            }
            if (intersectingResourceIds.size === 0) {
              return {
                items: [],
                totalCount: 0,
                page,
                pageSize,
                totalPages: 1,
                hasMore: false,
              };
            }
          }

          if (intersectingResourceIds !== null) {
            const tagResIds = Array.from(intersectingResourceIds);
            scopedIds =
              scopedIds === null
                ? tagResIds
                : scopedIds.filter((id) => intersectingResourceIds!.has(id));
            if (scopedIds.length === 0) {
              return {
                items: [],
                totalCount: 0,
                page,
                pageSize,
                totalPages: 1,
                hasMore: false,
              };
            }
          }
        }
      }

      let queryBuilder = supabase
        .from("resources")
        .select(`
          *,
          resource_tags (
            tags ( name )
          ),
          collection_resources (
            collections ( name )
          )
        `, { count: "exact" })
        .eq("user_id", userId);

      if (scopedIds !== null) {
        queryBuilder = queryBuilder.in("id", scopedIds);
      }

      if (criteria?.signal && typeof (queryBuilder as any).abortSignal === "function") {
        queryBuilder = (queryBuilder as any).abortSignal(criteria.signal);
      }

      if (criteria?.platform && criteria.platform !== "All") {
        queryBuilder = queryBuilder.ilike("platform", criteria.platform);
      }
      if (criteria?.category && criteria.category !== "All") {
        queryBuilder = queryBuilder.ilike("category", criteria.category);
      }
      if (criteria?.status && criteria.status !== "All") {
        queryBuilder = queryBuilder.ilike("status", criteria.status);
      }
      if (typeof criteria?.favorite === "boolean") {
        queryBuilder = queryBuilder.eq("is_favorite", criteria.favorite);
      }
      if (typeof criteria?.pinned === "boolean") {
        queryBuilder = queryBuilder.eq("is_pinned", criteria.pinned);
      }
      if (criteria?.bookmarked === true) {
        queryBuilder = queryBuilder.or("is_favorite.eq.true,is_pinned.eq.true");
      }
      if (resolvedFrom) {
        queryBuilder = queryBuilder.gte("created_at", resolvedFrom);
      }
      if (resolvedTo) {
        queryBuilder = queryBuilder.lte("created_at", resolvedTo);
      }

      if (cleanQ) {
        const sanitized = cleanQ.replace(/[%_,]/g, " ").trim();
        if (sanitized) {
          queryBuilder = queryBuilder.or(
            `title.ilike.%${sanitized}%,description.ilike.%${sanitized}%,personal_notes.ilike.%${sanitized}%,original_url.ilike.%${sanitized}%,source_domain.ilike.%${sanitized}%`
          );
        }
      }

      queryBuilder = queryBuilder
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to);

      const { data: rows, error, count } = await queryBuilder;

      if (error) {
        if (criteria?.signal?.aborted) {
          return {
            items: [],
            totalCount: 0,
            page,
            pageSize,
            totalPages: 1,
            hasMore: false,
          };
        }
        throw error;
      }

      const totalCount = count ?? (rows ? rows.length : 0);
      const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

      let results: FigmaResource[] = (rows || []).map((r: any) => {
        const tags = (r.resource_tags || [])
          .map((rt: any) => rt.tags?.name)
          .filter(Boolean);
        const colName = r.collection_resources?.[0]?.collections?.name;
        return mapRowToFigmaResource(r, tags, colName);
      });

      if (criteria?.sortOrder) {
        results = sortResources(results, criteria.sortOrder, cleanQ);
      }

      return {
        items: results,
        totalCount,
        page,
        pageSize,
        totalPages,
        hasMore: page < totalPages,
      };
    })();

    resourceCache.setInFlight(cacheKey, executionPromise);

    try {
      const result = await executionPromise;
      if (!criteria?.signal?.aborted) {
        resourceCache.set(cacheKey, result, userId);
      }
      return result;
    } catch (err: any) {
      if (criteria?.signal?.aborted || err?.name === "AbortError") {
        return {
          items: [],
          totalCount: 0,
          page,
          pageSize,
          totalPages: 1,
          hasMore: false,
        };
      }
      console.warn("searchResourcesPaginated error, falling back to local storage:", err);
      return this.searchLocalCachePaginated(criteria, userId);
    }
  },

  // Create a new resource
  async createResource(
    userId: string | null,
    resource: Partial<FigmaResource>,
    options?: { skipLocalCache?: boolean }
  ): Promise<FigmaResource> {
    const norm = normalizeUrl(resource.url);
    const clientUuid =
      resource.remoteId ||
      (resource.id && isValidUuid(resource.id) ? resource.id : undefined) ||
      generateStableUuid();

    const nowIso = new Date().toISOString();
    const clientCreatedAt = resource.createdAt || nowIso;
    const clientUpdatedAt = resource.updatedAt || nowIso;

    // Default object
    const created: FigmaResource = {
      id: clientUuid,
      remoteId: clientUuid,
      kind: resource.kind || "article",
      source: resource.source || "Web",
      domain: resource.domain || "example.com",
      title: resource.title || "Untitled resource",
      description: resource.description || "A captured resource.",
      category: resource.category || "General",
      length: resource.length || "5 min read",
      saved: resource.saved || formatDisplayDate(clientCreatedAt),
      status: resource.status || "To explore",
      progress: resource.progress || 0,
      collection: resource.collection,
      url: resource.url,
      notes: resource.notes,
      tags: resource.tags || [resource.category || "General"],
      pinned: resource.pinned || false,
      favorite: resource.favorite || false,
      imageUrl: resource.imageUrl,
      isPendingSync: Boolean(userId),
      createdAt: clientCreatedAt,
      updatedAt: clientUpdatedAt,
    };

    const isOnline = typeof navigator !== "undefined" ? navigator.onLine : true;
    const supabase = getBrowserSupabase();
    let remoteSaved = false;

    if (supabase && userId && isOnline) {
      try {
        const { data: rpcResult, error: rpcError } = await supabase.rpc(
          "create_resource_atomic",
          {
            p_title: created.title,
            p_id: clientUuid,
            p_original_url: created.url || null,
            p_normalized_url: norm,
            p_description: created.description || null,
            p_thumbnail_url: created.imageUrl || null,
            p_source_domain: created.domain || null,
            p_platform: created.source || "WEBSITE",
            p_category: created.category || "General",
            p_status: created.status || "To explore",
            p_personal_notes: created.notes || null,
            p_read_time: created.length || "5 min read",
            p_is_pinned: created.pinned || false,
            p_is_favorite: created.favorite || false,
            p_progress: created.progress || 0,
            p_tags: created.tags || [],
            p_collection_name: created.collection || null,
          }
        );

        const hydrateCanonicalFields = (
          row: Record<string, any>,
          hydrateAll: boolean
        ) => {
          created.id = row.id;
          created.remoteId = row.id;
          created.isPendingSync = false;
          remoteSaved = true;

          if (hydrateAll) {
            if (typeof row.title === "string") created.title = row.title;
            if (typeof row.original_url === "string") created.url = row.original_url;
            if (typeof row.description === "string") created.description = row.description;
            if (typeof row.status === "string") created.status = row.status as FigmaResource["status"];
            if (typeof row.personal_notes === "string") created.notes = row.personal_notes;
            if (typeof row.thumbnail_url === "string") created.imageUrl = row.thumbnail_url;
            if (typeof row.source_domain === "string") created.domain = row.source_domain;
            if (typeof row.platform === "string") created.source = row.platform;
            if (typeof row.category === "string") created.category = row.category;
            if (typeof row.read_time === "string") created.length = row.read_time;
            if (typeof row.is_pinned === "boolean") created.pinned = row.is_pinned;
            if (typeof row.is_favorite === "boolean") created.favorite = row.is_favorite;
            if (typeof row.progress === "number") created.progress = row.progress;
          }

          if (row.created_at) {
            created.createdAt = row.created_at;
            created.saved = formatDisplayDate(row.created_at);
          }
          if (row.updated_at) {
            created.updatedAt = row.updated_at;
          }
        };

        if (rpcError) {
          const classified = classifyDbError(rpcError);
          if (classified.category === "rpc_missing") {
            console.warn(
              "[ResourceService] create_resource_atomic RPC not yet deployed remotely. Falling back to multi-step creation."
            );
            await this._createResourceLegacy(supabase, userId, created, clientUuid, norm);
            remoteSaved = !created.isPendingSync;
          } else if (classified.category === "duplicate") {
            const conflictRow = await this._findOwnedDuplicateResource(
              supabase,
              userId,
              clientUuid,
              norm
            );
            if (conflictRow) {
              hydrateCanonicalFields(conflictRow, true);
            } else {
              throw toRemotePersistenceError(rpcError, "createResource");
            }
          } else {
            throw toRemotePersistenceError(rpcError, "createResource");
          }
        } else {
          const serverResource = unwrapAtomicRpcResource<Record<string, any>>(rpcResult?.resource);
          if (!serverResource || !serverResource.id) {
            throw new RemotePersistenceError(
              "Atomic resource RPC returned without a valid resource ID",
              {
                category: "unknown",
                retryable: false,
                code: "INVALID_RPC_RESPONSE",
                operation: "createResource",
              }
            );
          }

          const isDup = Boolean(rpcResult?.is_duplicate);
          hydrateCanonicalFields(serverResource, isDup);

          if (isDup) {
            created.tags = Array.isArray(rpcResult.tags) ? rpcResult.tags : [];
            created.collection = rpcResult.collection_name || undefined;
          } else {
            if (Array.isArray(rpcResult?.tags) && rpcResult.tags.length > 0) {
              created.tags = rpcResult.tags;
            }
            if (rpcResult?.collection_name) {
              created.collection = rpcResult.collection_name;
            }
          }
        }
      } catch (err) {
        const classified = classifyDbError(err);
        if (!classified.retryable && classified.category !== "auth") {
          emitTelemetry({
            event: "persistence.remote.rejected_non_retryable",
            level: "error",
            operation: "createResource",
            errorCode: classified.code || "NON_RETRYABLE_PERSISTENCE_ERROR",
            metadata: { category: classified.category, retryable: false },
          });
          throw toRemotePersistenceError(err, "createResource");
        }
        emitTelemetry({
          event: "persistence.remote.failed",
          level: "warning",
          operation: "createResource",
          errorCode: classified.code || "TRANSIENT_PERSISTENCE_ERROR",
          metadata: { category: classified.category, retryable: classified.retryable },
        });
        console.warn("createResource transient/auth error, queueing locally:", err);
      }
    }

    // If authenticated and not confirmed remotely (offline or retryable/auth failure), enqueue in durable IndexedDB queue
    if (userId && !remoteSaved) {
      try {
        created.isPendingSync = true;
        // Link dependency if collection was created offline and is still pending sync (WS3-G)
        let dependsOnKeys: string[] | undefined;
        if (created.collection) {
          const pendingQueue = await offlineQueueDB.getPendingForUser(userId);
          const pendingCol = pendingQueue.find(
            (q) =>
              q.operationType === "collection_create" &&
              String(q.mutationPayload?.name || "").toLowerCase() === created.collection!.toLowerCase()
          );
          if (pendingCol) {
            dependsOnKeys = [pendingCol.idempotencyKey];
          }
        }

        const queueResult = await offlineQueueDB.enqueue({
          idempotencyKey: clientUuid,
          operationType: "resource_create",
          dependsOnKeys,
          ownerUserId: userId,
          resourcePayload: created,
          status: "pending",
        });
        if (queueResult && queueResult.durable === false) {
          created.isMemoryOnlyPending = true;
          console.warn(
            "[ResourceService] IndexedDB unavailable; resource queued in volatile memory only."
          );
        }
      } catch (qErr) {
        created.isMemoryOnlyPending = true;
        console.warn("Failed to enqueue offline capture:", qErr);
      }
    } else if (!userId) {
      created.isPendingSync = false;
    }

    // Update partitioned local cache for user/guest unless caller handles batch cache persistence (LS-03)
    if (!options?.skipLocalCache) {
      const existing = partitionedStorage.getUserResources(userId);
      const writeRes = partitionedStorage.setUserResources(userId, [created, ...existing]);
      if (!writeRes.ok && !writeRes.quotaExceeded) {
        console.warn("[ResourceService] Resource cache write could not be confirmed:", writeRes.errorName);
      }
    }

    // Invalidate query cache on mutation
    resourceCache.invalidateUser(userId);

    return created;
  },

  async _findOwnedDuplicateResource(
    supabase: any,
    userId: string,
    clientUuid?: string,
    norm?: string | null
  ): Promise<any | null> {
    if (clientUuid && isValidUuid(clientUuid)) {
      const { data: byId } = await (supabase.from("resources") as any)
        .select("id, user_id, normalized_url, created_at, updated_at")
        .eq("user_id", userId)
        .eq("id", clientUuid)
        .maybeSingle();
      if (byId && byId.user_id === userId) {
        return byId;
      }
    }

    if (norm) {
      const { data: byUrl } = await (supabase.from("resources") as any)
        .select("id, user_id, normalized_url, created_at, updated_at")
        .eq("user_id", userId)
        .eq("normalized_url", norm)
        .maybeSingle();
      if (byUrl && byUrl.user_id === userId) {
        return byUrl;
      }
    }

    return null;
  },

  // Fallback for when atomic RPC is not yet deployed on remote PostgreSQL
  async _createResourceLegacy(
    supabase: any,
    userId: string,
    created: FigmaResource,
    clientUuid?: string,
    norm?: string | null
  ): Promise<void> {
    const { data: inserted, error } = await (supabase.from("resources") as any)
      .insert({
        id: clientUuid,
        user_id: userId,
        title: created.title,
        original_url: created.url || null,
        normalized_url: norm,
        description: created.description || null,
        thumbnail_url: created.imageUrl || null,
        source_domain: created.domain || null,
        platform: created.source || "WEBSITE",
        category: created.category || "General",
        status: created.status,
        personal_notes: created.notes || null,
        read_time: created.length || null,
        is_pinned: created.pinned || false,
        is_favorite: created.favorite || false,
        progress: created.progress || 0,
      })
      .select()
      .single();

    if (error) {
      if (error.code === "23505") {
        // Confirm ownership and matching ID/normalized URL before treating as idempotent success
        const conflictRow = await this._findOwnedDuplicateResource(
          supabase,
          userId,
          clientUuid,
          norm
        );

        if (conflictRow && conflictRow.user_id === userId) {
          created.remoteId = conflictRow.id;
          created.isPendingSync = false;
          if (conflictRow.created_at) {
            created.createdAt = conflictRow.created_at;
            created.saved = formatDisplayDate(conflictRow.created_at);
          }
          if (conflictRow.updated_at) {
            created.updatedAt = conflictRow.updated_at;
          }
          return;
        }
        throw toRemotePersistenceError(error, "createResourceLegacy:duplicate");
      }
      throw toRemotePersistenceError(error, "createResourceLegacy");
    }

    if (!inserted || !inserted.id) {
      throw new RemotePersistenceError(
        "Legacy resource insert returned no record",
        {
          category: "unknown",
          retryable: false,
          code: "EMPTY_INSERT_RESULT",
          operation: "createResourceLegacy",
        }
      );
    }

    created.remoteId = inserted.id;
    created.isPendingSync = false;
    if (inserted.created_at) {
      created.createdAt = inserted.created_at;
      created.saved = formatDisplayDate(inserted.created_at);
    }
    if (inserted.updated_at) {
      created.updatedAt = inserted.updated_at;
    }

    // Log Activity Event: CAPTURED (non-fatal telemetry)
    try {
      await (supabase.from("activity_events") as any).insert({
        user_id: userId,
        resource_id: inserted.id,
        event_type: "CAPTURED",
        metadata: { title: created.title, platform: created.source },
      });
    } catch (telemetryErr) {
      console.warn("[ResourceService] Activity telemetry warning:", telemetryErr);
    }

    // Insert tags (DB-05: case-insensitive canonical reuse + 23505 race recovery)
    if (created.tags && created.tags.length > 0) {
      for (const rawTag of created.tags) {
        const tagName = (rawTag || "").trim();
        if (!tagName) continue;
        try {
          const tagId = await resolveOrCreateCanonicalTagId(supabase, userId, tagName);

          if (tagId) {
            const { error: linkErr } = await (supabase.from("resource_tags") as any).upsert(
              {
                resource_id: inserted.id,
                tag_id: tagId,
              },
              { onConflict: "resource_id,tag_id" }
            );
            if (linkErr) {
              console.warn(`[ResourceService] Legacy tag link warning for "${tagName}":`, linkErr);
            }
          }
        } catch (tagErr) {
          console.warn(`[ResourceService] Legacy tag warning for "${tagName}":`, tagErr);
        }
      }
    }

    // Link collection if specified
    if (created.collection) {
      try {
        const { data: colRow } = await (supabase.from("collections") as any)
          .select("id")
          .eq("user_id", userId)
          .ilike("name", created.collection.trim())
          .maybeSingle();

        if (colRow) {
          await (supabase.from("collection_resources") as any).upsert(
            {
              collection_id: colRow.id,
              resource_id: inserted.id,
            },
            { onConflict: "collection_id,resource_id" }
          );
        }
      } catch (colErr) {
        console.warn("[ResourceService] Legacy collection warning:", colErr);
      }
    }
  },

  // Update resource status, notes, pinned, favorite, title, description, category
  async updateResource(
    userId: string | null,
    id: string,
    updates: Partial<FigmaResource>,
    remoteId?: string
  ): Promise<void> {
    const supabase = getBrowserSupabase();

    if (userId) {
      const targetId = remoteId || (isValidUuid(id) ? id : undefined);
      const norm = updates.url ? normalizeUrl(updates.url) : null;
      if (!targetId && !norm) {
        throw new RemotePersistenceError(
          "Cannot update remote resource without a valid UUID or URL",
          {
            category: "validation",
            retryable: false,
            code: "MISSING_RESOURCE_IDENTIFIER",
            operation: "updateResource",
          }
        );
      }

      const isOnline = typeof navigator !== "undefined" ? navigator.onLine !== false : true;
      let queuedOffline = !supabase || !isOnline;

      if (!queuedOffline && supabase) {
        const updatePayload: any = {
          updated_at: new Date().toISOString(),
        };
        if (updates.title !== undefined) updatePayload.title = updates.title;
        if (updates.description !== undefined) updatePayload.description = updates.description;
        if (updates.category !== undefined) updatePayload.category = updates.category;
        if (updates.status !== undefined) updatePayload.status = updates.status;
        if (updates.progress !== undefined) updatePayload.progress = updates.progress;
        if (updates.notes !== undefined) updatePayload.personal_notes = updates.notes;
        if (updates.pinned !== undefined) updatePayload.is_pinned = updates.pinned;
        if (updates.favorite !== undefined) updatePayload.is_favorite = updates.favorite;
        if (updates.length !== undefined) updatePayload.read_time = updates.length;
        if (updates.url !== undefined) {
          updatePayload.original_url = updates.url;
          updatePayload.normalized_url = norm;
        }
        if (updates.status === "Completed" || updates.status === "Exploring") {
          updatePayload.explored_at = new Date().toISOString();
        }

        let query = supabase.from("resources").update(updatePayload).eq("user_id", userId);
        if (targetId) {
          query = query.eq("id", targetId);
        } else if (norm) {
          query = query.eq("normalized_url", norm);
        }

        try {
          const { error } = await query;
          if (error) {
            throw toRemotePersistenceError(error, "updateResource");
          }
        } catch (err) {
          const classified = classifyDbError(err);
          if (!classified.retryable && classified.category !== "auth") {
            throw toRemotePersistenceError(err, "updateResource");
          }
          queuedOffline = true;
        }
      }

      if (queuedOffline) {
        const pendingQueue = await offlineQueueDB.getPendingForUser(userId);
        const pendingCreate = pendingQueue.find(
          (q) =>
            q.operationType === "resource_create" &&
            normalizeQueueStatus(q.status) !== "completed" &&
            (q.idempotencyKey === id ||
              q.resourcePayload?.id === id ||
              (targetId && q.resourcePayload?.remoteId === targetId))
        );
        const queueResult = await offlineQueueDB.enqueue({
          idempotencyKey: generateStableUuid(),
          operationType: "resource_update",
          dependsOnKeys: pendingCreate ? [pendingCreate.idempotencyKey] : undefined,
          ownerUserId: userId,
          resourcePayload: {
            id,
            remoteId: targetId,
            title: updates.title || "Resource update",
            url: updates.url,
          },
          mutationPayload: {
            resourceId: id,
            remoteId: targetId,
            url: updates.url,
            updates,
          },
          status: "pending",
        });
        const isMemoryOnly = Boolean(queueResult && queueResult.durable === false);
        if (isMemoryOnly) {
          console.warn(
            "[ResourceService] IndexedDB unavailable; resource update queued in volatile memory only."
          );
        }

        try {
          const nowIso = new Date().toISOString();
          const list = partitionedStorage.getUserResources(userId);
          const updated = list.map((item) =>
            item.id === id || (remoteId && (item.remoteId === remoteId || item.id === remoteId))
              ? {
                  ...item,
                  ...updates,
                  isPendingSync: true,
                  isMemoryOnlyPending: isMemoryOnly || item.isMemoryOnlyPending,
                  updatedAt: updates.updatedAt || nowIso,
                }
              : item
          );
          partitionedStorage.setUserResources(userId, updated);
        } catch {}
        resourceCache.invalidateUser(userId);
        return;
      }

      // Log Activity Event(s) cleanly (non-fatal after resource row update succeeds)
      if (!queuedOffline && supabase) {
        try {
          const eventTypes = deriveUpdateActivityEventTypes(updates);
          const rows = eventTypes.map((eventType) => ({
            user_id: userId,
            resource_id: targetId || null,
            event_type: eventType,
            metadata: { title: updates.title, id: targetId || id },
          }));

          const { error: telemetryError } = await (supabase.from("activity_events") as any).insert(
            rows.length === 1 ? rows[0] : rows
          );
          if (telemetryError) {
            console.warn("[ResourceService] updateResource activity telemetry warning:", telemetryError);
          }
        } catch (telemetryErr) {
          console.warn("[ResourceService] updateResource activity telemetry warning:", telemetryErr);
        }
      }
    }

    // Sync to partitioned local cache ONLY after remote succeeds (or in guest/offline mode)
    try {
      const nowIso = new Date().toISOString();
      const list = partitionedStorage.getUserResources(userId);
      const updated = list.map((item) =>
        item.id === id || (remoteId && (item.remoteId === remoteId || item.id === remoteId))
          ? { ...item, ...updates, updatedAt: updates.updatedAt || nowIso }
          : item
      );
      partitionedStorage.setUserResources(userId, updated);
    } catch {}

    // Invalidate query cache on mutation
    resourceCache.invalidateUser(userId);
  },

  // Delete resource
  async deleteResource(
    userId: string | null,
    id: string,
    url?: string,
    remoteId?: string
  ): Promise<void> {
    const supabase = getBrowserSupabase();
    if (userId) {
      // Coalesce if resource was created offline and never synced to remote yet (NET-03)
      const pendingQueue = await offlineQueueDB.getPendingForUser(userId);
      const unsyncedCreates = pendingQueue.filter(
        (q) =>
          q.operationType === "resource_create" &&
          normalizeQueueStatus(q.status) !== "completed" &&
          (q.idempotencyKey === id ||
            q.resourcePayload?.id === id ||
            (remoteId && q.resourcePayload?.remoteId === remoteId))
      );
      if (unsyncedCreates.length > 0 && unsyncedCreates.every((q) => normalizeQueueStatus(q.status) !== "processing")) {
        for (const q of pendingQueue) {
          if (
            q.idempotencyKey === id ||
            q.resourcePayload?.id === id ||
            (remoteId && q.resourcePayload?.remoteId === remoteId) ||
            (q.mutationPayload?.resourceId === id)
          ) {
            await offlineQueueDB.deleteRecord(q.queueId);
          }
        }
        try {
          const list = partitionedStorage.getUserResources(userId);
          const filtered = list.filter((item) =>
            remoteId ? (item.remoteId !== remoteId && item.id !== remoteId) : item.id !== id
          );
          partitionedStorage.setUserResources(userId, filtered);
        } catch {}
        resourceCache.invalidateUser(userId);
        return;
      }
    }

    if (supabase && userId) {
      const targetId = remoteId || (isValidUuid(id) ? id : undefined);
      const norm = url ? normalizeUrl(url) : null;
      if (!targetId && !norm) {
        throw new RemotePersistenceError(
          "Cannot delete remote resource without a valid UUID or URL",
          {
            category: "validation",
            retryable: false,
            code: "MISSING_RESOURCE_IDENTIFIER",
            operation: "deleteResource",
          }
        );
      }

      let query = supabase.from("resources").delete().eq("user_id", userId);
      if (targetId) {
        query = query.eq("id", targetId);
      } else if (norm) {
        query = query.eq("normalized_url", norm);
      }

      const isOnline = typeof navigator !== "undefined" ? navigator.onLine !== false : true;
      let queuedOffline = false;

      if (!isOnline) {
        queuedOffline = true;
      } else {
        try {
          const { error } = await query;
          if (error) {
            throw toRemotePersistenceError(error, "deleteResource");
          }
        } catch (err) {
          const classified = classifyDbError(err);
          if (!classified.retryable && classified.category !== "auth") {
            throw toRemotePersistenceError(err, "deleteResource");
          }
          queuedOffline = true;
        }
      }

      if (queuedOffline) {
        await offlineQueueDB.enqueue({
          idempotencyKey: generateStableUuid(),
          operationType: "resource_delete",
          ownerUserId: userId,
          resourcePayload: {
            id,
            remoteId: targetId,
            title: "Delete resource",
            url,
          },
          mutationPayload: {
            resourceId: id,
            remoteId: targetId,
            url,
          },
          status: "pending",
        });
      }
    }

    // Remove from partitioned local cache ONLY after remote succeeds
    try {
      const list = partitionedStorage.getUserResources(userId);
      const filtered = list.filter((item) =>
        remoteId ? (item.remoteId !== remoteId && item.id !== remoteId) : item.id !== id
      );
      partitionedStorage.setUserResources(userId, filtered);
    } catch {}

    // Invalidate query cache on mutation
    resourceCache.invalidateUser(userId);
  },

  // Save full resource collection to partitioned local cache (for hydration)
  saveLocalCache(resources: FigmaResource[], userId?: string | null) {
    try {
      partitionedStorage.setUserResources(userId, resources);
    } catch {}

    // Invalidate all query caches on batch local update
    resourceCache.invalidateUser(userId);
  },
};
