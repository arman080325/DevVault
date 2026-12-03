/**
 * DevVault — In-Memory Metadata Cache
 * 
 * Bounded LRU cache with URL canonicalization, TTL-based expiration,
 * and memory-safe eviction.
 */

import { NormalizedMetadata } from './types';

interface CacheEntry {
  data: NormalizedMetadata;
  expiresAt: number;
}

const DEFAULT_MAX_ITEMS = 1000;
const DEFAULT_TTL_MS = 60 * 60 * 1000; // 1 hour

/**
 * Marketing attribution tracking query parameters stripped during URL canonicalization.
 * Note: Generic parameters like 'ref' or 'source' are intentionally preserved to prevent
 * cache collisions across version branches (e.g. GitHub ?ref=v1.0.0) or custom query parameters.
 */
const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'gclsrc',
  'dclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  '_hsenc',
  '_hsmi',
  '_openstat',
  'twclid',
  'igshid',
  'wbraid',
  'gbraid',
]);

/**
 * Normalizes a URL for use as a deterministic cache key.
 */
export function normalizeUrlForCache(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());

    // Normalize protocol and hostname
    parsed.protocol = parsed.protocol.toLowerCase();
    parsed.hostname = parsed.hostname.toLowerCase();

    // Strip fragment
    parsed.hash = '';

    // Strip common tracking parameters and sort remaining query params
    const searchParams = new URLSearchParams(parsed.search);
    const sortedKeys = Array.from(searchParams.keys())
      .filter((key) => !TRACKING_PARAMS.has(key.toLowerCase()))
      .sort();

    const cleanedParams = new URLSearchParams();
    for (const key of sortedKeys) {
      const values = searchParams.getAll(key);
      for (const val of values) {
        cleanedParams.append(key, val);
      }
    }

    parsed.search = cleanedParams.toString();

    // Remove trailing slash if path is longer than '/'
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }

    return parsed.href;
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

export type CacheEnforcementMode = 'process-local' | 'distributed';

export interface MetadataCacheStats {
  size: number;
  maxItems: number;
  inFlightCount: number;
  mode: CacheEnforcementMode;
}

export interface MetadataCacheBackend {
  readonly mode: CacheEnforcementMode;
  get(rawUrl: string): NormalizedMetadata | null;
  set(rawUrl: string, data: NormalizedMetadata, ttlMs?: number): void;
  has(rawUrl: string): boolean;
  delete(rawUrl: string): boolean;
  clear(): void;
  size(): number;
}

export class MetadataCache implements MetadataCacheBackend {
  readonly mode: CacheEnforcementMode = 'process-local';
  private cache: Map<string, CacheEntry>;
  private inFlightPromises: Map<string, Promise<NormalizedMetadata>>;
  private maxItems: number;
  private defaultTtlMs: number;

  constructor(maxItems: number = DEFAULT_MAX_ITEMS, defaultTtlMs: number = DEFAULT_TTL_MS) {
    this.cache = new Map();
    this.inFlightPromises = new Map();
    this.maxItems = Math.max(1, maxItems);
    this.defaultTtlMs = defaultTtlMs;
  }

  /**
   * Retrieves an item from the cache. Updates LRU order if valid.
   */
  get(rawUrl: string): NormalizedMetadata | null {
    const key = normalizeUrlForCache(rawUrl);
    const entry = this.cache.get(key);

    if (!entry) {
      return null;
    }

    // Check expiration
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }

    // Refresh LRU order: delete and re-insert at end of Map
    this.cache.delete(key);
    this.cache.set(key, entry);

    return entry.data;
  }

  /**
   * Removes all expired entries deterministically.
   */
  pruneExpired(now: number = Date.now()): number {
    let removed = 0;
    for (const [key, entry] of this.cache.entries()) {
      if (now > entry.expiresAt) {
        this.cache.delete(key);
        removed++;
      }
    }
    return removed;
  }

  /**
   * Stores an item with TTL. Prunes expired entries first, then evicts LRU if at capacity.
   */
  set(rawUrl: string, data: NormalizedMetadata, ttlMs?: number): void {
    const key = normalizeUrlForCache(rawUrl);
    const effectiveTtl = ttlMs ?? this.defaultTtlMs;
    const now = Date.now();
    const expiresAt = now + effectiveTtl;

    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxItems) {
      this.pruneExpired(now);
      if (this.cache.size >= this.maxItems) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey) {
          this.cache.delete(oldestKey);
        }
      }
    }

    this.cache.set(key, { data, expiresAt });
  }

  /**
   * Deduplicates concurrent in-flight extractions for the same canonical URL
   * within this runtime instance.
   */
  async dedupeInFlight(
    rawUrl: string,
    fetcher: () => Promise<NormalizedMetadata>
  ): Promise<NormalizedMetadata> {
    const key = normalizeUrlForCache(rawUrl);
    const existing = this.inFlightPromises.get(key);
    if (existing) {
      return existing;
    }

    let promise!: Promise<NormalizedMetadata>;
    promise = (async () => {
      try {
        return await fetcher();
      } finally {
        if (this.inFlightPromises.get(key) === promise) {
          this.inFlightPromises.delete(key);
        }
      }
    })();

    this.inFlightPromises.set(key, promise);
    return promise;
  }

  /**
   * Check whether key exists and is unexpired without altering LRU order.
   */
  has(rawUrl: string): boolean {
    const key = normalizeUrlForCache(rawUrl);
    const entry = this.cache.get(key);
    if (!entry) return false;
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return false;
    }
    return true;
  }

  /**
   * Deletes a specific entry.
   */
  delete(rawUrl: string): boolean {
    const key = normalizeUrlForCache(rawUrl);
    return this.cache.delete(key);
  }

  /**
   * Clear all cache entries.
   */
  clear(): void {
    this.cache.clear();
    this.inFlightPromises.clear();
  }

  /**
   * Current number of stored entries.
   */
  size(): number {
    return this.cache.size;
  }

  getStats(): MetadataCacheStats {
    return {
      size: this.cache.size,
      maxItems: this.maxItems,
      inFlightCount: this.inFlightPromises.size,
      mode: this.mode,
    };
  }
}

/**
 * Global singleton cache instance for the application process.
 */
export const metadataCache = new MetadataCache();
