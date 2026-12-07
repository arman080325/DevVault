/**
 * DevVault — Shared Storage Reliability & Degraded-Storage State
 *
 * Tracks per-user durability state across IndexedDB fallback, localStorage quota
 * failures, and recovery lifecycles (`memory_fallback -> recovery_pending -> recovered/healthy`).
 *
 * Guarantees:
 * - User-scoped isolation (account switches/logout reset stale warnings).
 * - Never clears warnings merely because the browser is online.
 * - Never logs PII, resource contents, URLs, notes, or auth tokens.
 */

export type StorageReliabilityStatus =
  | "healthy"
  | "memory_fallback"
  | "quota_exceeded"
  | "recovery_pending"
  | "recovered";

export type StorageTelemetryEventName =
  | "storage.degraded"
  | "storage.quota_exceeded"
  | "storage.recovery.started"
  | "storage.recovery.completed"
  | "storage.recovery.failed";

export interface StorageTelemetryEvent {
  event: StorageTelemetryEventName;
  level: "info" | "warning" | "error";
  timestamp: string;
  status: StorageReliabilityStatus;
  scope: "user" | "guest";
  memoryOnlyCount: number;
  quotaExceeded: boolean;
  reason?: string;
}

export interface StorageReliabilitySnapshot {
  userId: string; // normalized: UUID or "guest"
  authEpoch: number;
  status: StorageReliabilityStatus;
  memoryOnlyCount: number;
  quotaExceeded: boolean;
  writeUnconfirmed: boolean;
  lastError: string | null;
  updatedAt: number;
}

type StateListener = (snapshot: StorageReliabilitySnapshot) => void;
type TelemetryListener = (event: StorageTelemetryEvent) => void;

function normalizeOwner(userId?: string | null): string {
  const trimmed = typeof userId === "string" ? userId.trim() : "";
  return trimmed.length > 0 ? trimmed : "guest";
}

function classifyScope(normalizedUserId: string): "user" | "guest" {
  return normalizedUserId === "guest" ? "guest" : "user";
}

class StorageReliabilityStore {
  private activeUserId = "guest";
  private activeAuthEpoch = 0;
  private snapshotsByUser = new Map<string, StorageReliabilitySnapshot>();
  private listeners = new Set<StateListener>();
  private telemetryListeners = new Set<TelemetryListener>();
  private lastEmittedKey = new Map<string, string>();

  private getOrCreateSnapshot(userId?: string | null): StorageReliabilitySnapshot {
    const owner = normalizeOwner(userId);
    const existing = this.snapshotsByUser.get(owner);
    if (existing) return existing;

    const fresh: StorageReliabilitySnapshot = {
      userId: owner,
      authEpoch: owner === this.activeUserId ? this.activeAuthEpoch : 0,
      status: "healthy",
      memoryOnlyCount: 0,
      quotaExceeded: false,
      writeUnconfirmed: false,
      lastError: null,
      updatedAt: Date.now(),
    };
    this.snapshotsByUser.set(owner, fresh);
    return fresh;
  }

  public getSnapshot(userId?: string | null): StorageReliabilitySnapshot {
    const target = userId !== undefined ? normalizeOwner(userId) : this.activeUserId;
    return { ...this.getOrCreateSnapshot(target) };
  }

  public getActiveUserId(): string {
    return this.activeUserId;
  }

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    try {
      listener(this.getSnapshot());
    } catch {}
    return () => {
      this.listeners.delete(listener);
    };
  }

  public subscribeTelemetry(listener: TelemetryListener): () => void {
    this.telemetryListeners.add(listener);
    return () => {
      this.telemetryListeners.delete(listener);
    };
  }

  private notifyActive(snapshot: StorageReliabilitySnapshot): void {
    if (snapshot.userId !== this.activeUserId) return;
    const copy = { ...snapshot };
    this.listeners.forEach((fn) => {
      try {
        fn(copy);
      } catch {}
    });
  }

  private emitTelemetry(
    snapshot: StorageReliabilitySnapshot,
    event: StorageTelemetryEventName,
    level: "info" | "warning" | "error",
    reason?: string
  ): void {
    // Deduplicate identical consecutive emissions for the same user/event/status
    const dedupeKey = `${snapshot.userId}:${event}:${snapshot.status}:${snapshot.memoryOnlyCount}:${snapshot.quotaExceeded}`;
    if (this.lastEmittedKey.get(snapshot.userId) === dedupeKey && event !== "storage.recovery.failed") {
      return;
    }
    this.lastEmittedKey.set(snapshot.userId, dedupeKey);

    const payload: StorageTelemetryEvent = {
      event,
      level,
      timestamp: new Date().toISOString(),
      status: snapshot.status,
      scope: classifyScope(snapshot.userId),
      memoryOnlyCount: snapshot.memoryOnlyCount,
      quotaExceeded: snapshot.quotaExceeded,
      ...(reason ? { reason } : {}),
    };

    this.telemetryListeners.forEach((fn) => {
      try {
        fn(payload);
      } catch {}
    });
  }

  /**
   * Switches active user context cleanly. Rejects stale cross-account leaks
   * and clears transient `recovered` state from previous sessions.
   */
  public setActiveUser(userId: string | null, authEpoch?: number): StorageReliabilitySnapshot {
    const nextOwner = normalizeOwner(userId);
    const nextEpoch = typeof authEpoch === "number" ? authEpoch : this.activeAuthEpoch + 1;
    this.activeUserId = nextOwner;
    this.activeAuthEpoch = nextEpoch;

    const snap = this.getOrCreateSnapshot(nextOwner);
    snap.authEpoch = nextEpoch;
    if (snap.status === "recovered") {
      snap.status = "healthy";
      snap.lastError = null;
    }
    snap.updatedAt = Date.now();
    this.notifyActive(snap);
    return { ...snap };
  }

  private isStaleEpoch(userId: string, authEpoch?: number): boolean {
    if (typeof authEpoch === "number" && userId === this.activeUserId && authEpoch < this.activeAuthEpoch) {
      return true;
    }
    return false;
  }

  public reportMemoryFallback(
    userId: string | null | undefined,
    memoryOnlyCount: number,
    options?: { authEpoch?: number; reason?: string }
  ): StorageReliabilitySnapshot {
    const owner = normalizeOwner(userId);
    const snap = this.getOrCreateSnapshot(owner);
    if (this.isStaleEpoch(owner, options?.authEpoch)) {
      return { ...snap };
    }

    const safeCount = Math.max(1, memoryOnlyCount);
    snap.memoryOnlyCount = safeCount;
    snap.status = snap.quotaExceeded ? "quota_exceeded" : "memory_fallback";
    snap.lastError = options?.reason || "IndexedDB unavailable; changes held in temporary memory.";
    snap.updatedAt = Date.now();

    this.emitTelemetry(snap, "storage.degraded", "warning", options?.reason || "memory_fallback");
    this.notifyActive(snap);
    return { ...snap };
  }

  public reportQuotaExceeded(
    userId: string | null | undefined,
    options?: { authEpoch?: number; errorName?: string }
  ): StorageReliabilitySnapshot {
    const owner = normalizeOwner(userId);
    const snap = this.getOrCreateSnapshot(owner);
    if (this.isStaleEpoch(owner, options?.authEpoch)) {
      return { ...snap };
    }

    snap.quotaExceeded = true;
    snap.writeUnconfirmed = true;
    snap.status = "quota_exceeded";
    snap.lastError = options?.errorName || "QuotaExceededError";
    snap.updatedAt = Date.now();

    this.emitTelemetry(snap, "storage.quota_exceeded", "error", options?.errorName || "QuotaExceededError");
    this.notifyActive(snap);
    return { ...snap };
  }

  public reportWriteFailure(
    userId: string | null | undefined,
    options?: { authEpoch?: number; errorName?: string }
  ): StorageReliabilitySnapshot {
    const owner = normalizeOwner(userId);
    const snap = this.getOrCreateSnapshot(owner);
    if (this.isStaleEpoch(owner, options?.authEpoch)) {
      return { ...snap };
    }

    snap.writeUnconfirmed = true;
    if (snap.status === "healthy" || snap.status === "recovered") {
      snap.status = "memory_fallback";
    }
    snap.lastError = options?.errorName || "StorageWriteFailed";
    snap.updatedAt = Date.now();

    this.emitTelemetry(snap, "storage.degraded", "warning", options?.errorName || "write_unconfirmed");
    this.notifyActive(snap);
    return { ...snap };
  }

  public confirmCacheWriteSuccess(
    userId: string | null | undefined,
    options?: { authEpoch?: number }
  ): StorageReliabilitySnapshot {
    const owner = normalizeOwner(userId);
    const snap = this.getOrCreateSnapshot(owner);
    if (this.isStaleEpoch(owner, options?.authEpoch)) {
      return { ...snap };
    }

    if (!snap.quotaExceeded && !snap.writeUnconfirmed) {
      return { ...snap };
    }

    snap.quotaExceeded = false;
    snap.writeUnconfirmed = false;
    if (snap.memoryOnlyCount > 0) {
      snap.status = "memory_fallback";
    } else if (snap.status === "quota_exceeded" || snap.status === "memory_fallback") {
      snap.status = "recovered";
      snap.lastError = null;
      this.emitTelemetry(snap, "storage.recovery.completed", "info", "cache_write_confirmed");
    }
    snap.updatedAt = Date.now();
    this.notifyActive(snap);
    return { ...snap };
  }

  public beginRecovery(
    userId: string | null | undefined,
    options?: { authEpoch?: number }
  ): StorageReliabilitySnapshot {
    const owner = normalizeOwner(userId);
    const snap = this.getOrCreateSnapshot(owner);
    if (this.isStaleEpoch(owner, options?.authEpoch)) {
      return { ...snap };
    }

    snap.status = "recovery_pending";
    snap.updatedAt = Date.now();
    this.emitTelemetry(snap, "storage.recovery.started", "info");
    this.notifyActive(snap);
    return { ...snap };
  }

  /**
   * Transitions to `recovered` ONLY when zero volatile memory-only records
   * remain and no unresolved quota/write failure persists.
   */
  public completeRecovery(
    userId: string | null | undefined,
    remainingMemoryOnlyCount: number,
    options?: { authEpoch?: number }
  ): StorageReliabilitySnapshot {
    const owner = normalizeOwner(userId);
    const snap = this.getOrCreateSnapshot(owner);
    if (this.isStaleEpoch(owner, options?.authEpoch)) {
      return { ...snap };
    }

    snap.memoryOnlyCount = Math.max(0, remainingMemoryOnlyCount);
    snap.updatedAt = Date.now();

    if (snap.quotaExceeded) {
      snap.status = "quota_exceeded";
      this.notifyActive(snap);
      return { ...snap };
    }

    if (snap.memoryOnlyCount > 0) {
      snap.status = "memory_fallback";
      this.notifyActive(snap);
      return { ...snap };
    }

    snap.writeUnconfirmed = false;
    snap.lastError = null;
    snap.status = "recovered";
    this.emitTelemetry(snap, "storage.recovery.completed", "info");
    this.notifyActive(snap);
    return { ...snap };
  }

  public failRecovery(
    userId: string | null | undefined,
    reason: string,
    remainingMemoryOnlyCount?: number,
    options?: { authEpoch?: number }
  ): StorageReliabilitySnapshot {
    const owner = normalizeOwner(userId);
    const snap = this.getOrCreateSnapshot(owner);
    if (this.isStaleEpoch(owner, options?.authEpoch)) {
      return { ...snap };
    }

    if (typeof remainingMemoryOnlyCount === "number") {
      snap.memoryOnlyCount = Math.max(0, remainingMemoryOnlyCount);
    }
    snap.status = snap.quotaExceeded ? "quota_exceeded" : "memory_fallback";
    snap.lastError = reason;
    snap.updatedAt = Date.now();
    this.emitTelemetry(snap, "storage.recovery.failed", "error", reason);
    this.notifyActive(snap);
    return { ...snap };
  }

  public acknowledgeRecovery(userId?: string | null): StorageReliabilitySnapshot {
    const owner = userId !== undefined ? normalizeOwner(userId) : this.activeUserId;
    const snap = this.getOrCreateSnapshot(owner);
    if (snap.status === "recovered" && snap.memoryOnlyCount === 0 && !snap.quotaExceeded) {
      snap.status = "healthy";
      snap.lastError = null;
      snap.updatedAt = Date.now();
      this.notifyActive(snap);
    }
    return { ...snap };
  }

  public resetForTests(): void {
    this.activeUserId = "guest";
    this.activeAuthEpoch = 0;
    this.snapshotsByUser.clear();
    this.lastEmittedKey.clear();
  }
}

export const storageReliability = new StorageReliabilityStore();

