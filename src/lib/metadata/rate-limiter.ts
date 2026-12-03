/**
 * DevVault — Sliding Window Rate Limiter with Runtime Isolation Contract
 *
 * Provides a provider-independent rate-limiting contract supporting an optional
 * distributed backend adapter (e.g., Redis/Upstash/Postgres) and a bounded
 * process-local sliding-window fallback. Process-local limits are explicitly
 * labeled `enforcementMode: 'process-local'` so multi-instance deployments never
 * mistake per-process limits for globally enforced limits.
 */

export type RateLimitEnforcementMode = 'process-local' | 'distributed';

export interface RateLimitResult {
  limited: boolean;
  remaining: number;
  resetMs: number;
  totalLimit: number;
  enforcementMode: RateLimitEnforcementMode;
}

export interface RateLimiterBackend {
  readonly mode: RateLimitEnforcementMode;
  check(key: string): Promise<RateLimitResult> | RateLimitResult;
  reset(key?: string): Promise<void> | void;
}

const DEFAULT_MAX_REQUESTS = 30;
const DEFAULT_WINDOW_MS = 60 * 1000;
const DEFAULT_MAX_KEYS = 5000;

export class SlidingWindowRateLimiter implements RateLimiterBackend {
  readonly mode: RateLimitEnforcementMode = 'process-local';
  private requests: Map<string, number[]> = new Map();
  private maxRequests: number;
  private windowMs: number;
  private maxKeys: number;
  private lastPrunedAt: number = Date.now();

  constructor(
    maxRequests: number = DEFAULT_MAX_REQUESTS,
    windowMs: number = DEFAULT_WINDOW_MS,
    maxKeys: number = DEFAULT_MAX_KEYS
  ) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.maxKeys = Math.max(1, maxKeys);
  }

  /**
   * Evaluates if a request from the given key should be rate limited.
   * Bounded to `maxKeys` entries with expired-window pruning and oldest-key eviction.
   */
  check(key: string): RateLimitResult {
    const now = Date.now();
    const windowStart = now - this.windowMs;

    if (now - this.lastPrunedAt > 5 * 60 * 1000 || this.requests.size >= this.maxKeys) {
      this.prune(windowStart);
      this.lastPrunedAt = now;
    }

    let timestamps = this.requests.get(key);
    if (!timestamps && this.requests.size >= this.maxKeys) {
      const oldestKey = this.requests.keys().next().value;
      if (oldestKey !== undefined) {
        this.requests.delete(oldestKey);
      }
    }

    timestamps = (timestamps || []).filter((ts) => ts > windowStart);

    if (timestamps.length >= this.maxRequests) {
      const oldest = timestamps[0];
      const resetMs = Math.max(0, oldest + this.windowMs - now);
      // Refresh insertion order for LRU-like key retention
      this.requests.delete(key);
      this.requests.set(key, timestamps);
      return {
        limited: true,
        remaining: 0,
        resetMs,
        totalLimit: this.maxRequests,
        enforcementMode: 'process-local',
      };
    }

    timestamps.push(now);
    this.requests.delete(key);
    this.requests.set(key, timestamps);

    return {
      limited: false,
      remaining: this.maxRequests - timestamps.length,
      resetMs: this.windowMs,
      totalLimit: this.maxRequests,
      enforcementMode: 'process-local',
    };
  }

  /**
   * Removes stale keys whose timestamps are all outside the sliding window.
   */
  private prune(cutoff: number): void {
    for (const [key, timestamps] of this.requests.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.requests.delete(key);
      } else {
        this.requests.set(key, active);
      }
    }
  }

  /**
   * Resets rate limits for a specific key or all keys.
   */
  reset(key?: string): void {
    if (key) {
      this.requests.delete(key);
    } else {
      this.requests.clear();
    }
  }

  size(): number {
    return this.requests.size;
  }
}

/**
 * Runtime-configurable rate limiter wrapper. Uses an injected distributed backend
 * when provided; otherwise falls back safely to process-local sliding window
 * without misrepresenting enforcement as distributed.
 */
export class ConfigurableMetadataRateLimiter implements RateLimiterBackend {
  private backend: RateLimiterBackend;
  private fallback: SlidingWindowRateLimiter;

  constructor(
    distributedBackend?: RateLimiterBackend | null,
    fallback: SlidingWindowRateLimiter = new SlidingWindowRateLimiter(
      DEFAULT_MAX_REQUESTS,
      DEFAULT_WINDOW_MS,
      DEFAULT_MAX_KEYS
    )
  ) {
    this.fallback = fallback;
    this.backend = distributedBackend ?? fallback;
  }

  get mode(): RateLimitEnforcementMode {
    return this.backend.mode;
  }

  setBackend(backend: RateLimiterBackend | null): void {
    this.backend = backend ?? this.fallback;
  }

  async check(key: string): Promise<RateLimitResult> {
    if (this.backend.mode === 'distributed') {
      try {
        const res = await this.backend.check(key);
        return { ...res, enforcementMode: 'distributed' };
      } catch (err) {
        console.warn(
          '[MetadataRateLimiter] Distributed backend unavailable; falling back to process-local limit:',
          err instanceof Error ? err.message : String(err)
        );
        return this.fallback.check(key);
      }
    }
    return this.backend.check(key);
  }

  async reset(key?: string): Promise<void> {
    await this.backend.reset(key);
    if (this.backend !== this.fallback) {
      this.fallback.reset(key);
    }
  }
}

/**
 * Global rate limiter instance: 30 requests per 60 seconds per user.
 * Defaults to bounded process-local enforcement unless a distributed backend
 * adapter is attached at runtime.
 */
export const metadataRateLimiter = new ConfigurableMetadataRateLimiter();
