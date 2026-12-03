import { generateStableUuid } from "@/lib/offline/offline-queue-db";

export type CrossTabEventType =
  | "RESOURCES_MUTATED"
  | "COLLECTIONS_MUTATED"
  | "QUEUE_UPDATED"
  | "CACHE_INVALIDATED"
  | "AUTH_SIGNED_OUT";

export interface CrossTabSyncMessage {
  eventId: string;
  seq: number;
  timestamp: number;
  sourceTabId: string;
  ownerUserId: string; // User UUID or "guest"
  authEpoch?: number;
  type: CrossTabEventType;
}

export interface CrossTabSubscribeOptions {
  getActiveUserId: () => string | null;
  getAuthEpoch?: () => number;
  onEvent: (msg: CrossTabSyncMessage) => void;
}

export const CROSS_TAB_CHANNEL_NAME = "devvault-cross-tab-sync";
export const CROSS_TAB_STORAGE_SIGNAL_KEY = "devvault-cross-tab-signal";

const MAX_SEEN_EVENTS = 200;

export class CrossTabSyncEngine {
  public readonly tabId: string;
  private channel: BroadcastChannel | null = null;
  private storageListener: ((e: StorageEvent) => void) | null = null;
  private subscribers = new Set<CrossTabSubscribeOptions>();
  private seenEventIds: string[] = [];
  private seenSet = new Set<string>();
  private lastTimestampByStream = new Map<string, number>();
  private seq = 0;
  private applyingRemoteDepth = 0;
  private initialized = false;

  constructor(tabId?: string) {
    this.tabId = tabId || generateStableUuid();
  }

  public isUsingBroadcastChannel(): boolean {
    return Boolean(this.channel);
  }

  public isApplyingRemoteEvent(): boolean {
    return this.applyingRemoteDepth > 0;
  }

  public ensureInitialized(): void {
    if (this.initialized || typeof window === "undefined") return;
    this.initialized = true;

    if (typeof BroadcastChannel !== "undefined") {
      try {
        this.channel = new BroadcastChannel(CROSS_TAB_CHANNEL_NAME);
        // Prevent Node.js BroadcastChannel from keeping test runners alive
        (this.channel as unknown as { unref?: () => void }).unref?.();
        this.channel.onmessage = (event: MessageEvent) => {
          this.handleIncomingRaw(event.data);
        };
        return;
      } catch {
        this.channel = null;
      }
    }

    // Fallback: localStorage `storage` event (fires in all other tabs on same origin)
    if (typeof window.addEventListener === "function") {
      this.storageListener = (event: StorageEvent) => {
        if (event.key !== CROSS_TAB_STORAGE_SIGNAL_KEY || !event.newValue) return;
        try {
          const parsed = JSON.parse(event.newValue);
          this.handleIncomingRaw(parsed);
        } catch {
          // Ignore malformed signal payloads
        }
      };
      window.addEventListener("storage", this.storageListener);
    }
  }

  /**
   * Broadcasts minimal non-sensitive metadata to sibling tabs.
   * No-ops if currently applying a remote event (prevents infinite broadcast loops).
   */
  public publish(
    type: CrossTabEventType,
    ownerUserId?: string | null,
    authEpoch?: number
  ): CrossTabSyncMessage | null {
    if (this.applyingRemoteDepth > 0) {
      return null;
    }

    this.ensureInitialized();
    const normalizedOwner =
      ownerUserId && ownerUserId.trim().length > 0 ? ownerUserId.trim() : "guest";

    const msg: CrossTabSyncMessage = {
      eventId: generateStableUuid(),
      seq: ++this.seq,
      timestamp: Date.now(),
      sourceTabId: this.tabId,
      ownerUserId: normalizedOwner,
      authEpoch,
      type,
    };

    if (this.channel) {
      try {
        this.channel.postMessage(msg);
      } catch {
        // Channel may be closed during teardown
      }
      return msg;
    }

    if (typeof window !== "undefined" && window.localStorage) {
      try {
        window.localStorage.setItem(CROSS_TAB_STORAGE_SIGNAL_KEY, JSON.stringify(msg));
      } catch {
        // Non-fatal if storage quota is full
      }
    }

    return msg;
  }

  /**
   * Processes a received message with loop, duplicate, out-of-order, and tenant checks.
   */
  public handleIncomingRaw(raw: unknown): boolean {
    if (!raw || typeof raw !== "object") return false;
    const msg = raw as Partial<CrossTabSyncMessage>;
    if (
      typeof msg.eventId !== "string" ||
      typeof msg.sourceTabId !== "string" ||
      typeof msg.ownerUserId !== "string" ||
      typeof msg.type !== "string" ||
      typeof msg.timestamp !== "number"
    ) {
      return false;
    }

    // 1. Prevent broadcast loops from own tab
    if (msg.sourceTabId === this.tabId) {
      return false;
    }

    // 2. Deduplicate already processed eventIds
    if (this.seenSet.has(msg.eventId)) {
      return false;
    }
    this.seenSet.add(msg.eventId);
    this.seenEventIds.push(msg.eventId);
    if (this.seenEventIds.length > MAX_SEEN_EVENTS) {
      const evicted = this.seenEventIds.shift();
      if (evicted) this.seenSet.delete(evicted);
    }

    // 3. Reject out-of-order stale messages per (ownerUserId, type) stream
    const streamKey = `${msg.ownerUserId}:${msg.type}`;
    const lastTs = this.lastTimestampByStream.get(streamKey) ?? 0;
    if (msg.timestamp < lastTs) {
      return false;
    }
    this.lastTimestampByStream.set(streamKey, msg.timestamp);

    const validatedMsg: CrossTabSyncMessage = {
      eventId: msg.eventId,
      seq: typeof msg.seq === "number" ? msg.seq : 0,
      timestamp: msg.timestamp,
      sourceTabId: msg.sourceTabId,
      ownerUserId: msg.ownerUserId,
      authEpoch: typeof msg.authEpoch === "number" ? msg.authEpoch : undefined,
      type: msg.type as CrossTabEventType,
    };

    // 4. Deliver strictly to subscribers whose active user/guest session matches
    let delivered = false;
    this.applyingRemoteDepth++;
    try {
      this.subscribers.forEach((sub) => {
        try {
          const activeUser = sub.getActiveUserId() || "guest";
          if (validatedMsg.ownerUserId !== activeUser) {
            return;
          }
          if (
            sub.getAuthEpoch &&
            typeof validatedMsg.authEpoch === "number" &&
            validatedMsg.authEpoch < sub.getAuthEpoch()
          ) {
            return;
          }
          sub.onEvent(validatedMsg);
          delivered = true;
        } catch (err) {
          console.warn("[CrossTabSync] Subscriber error:", err);
        }
      });
    } finally {
      this.applyingRemoteDepth = Math.max(0, this.applyingRemoteDepth - 1);
    }

    return delivered;
  }

  public subscribe(options: CrossTabSubscribeOptions): () => void {
    this.ensureInitialized();
    this.subscribers.add(options);
    return () => {
      this.subscribers.delete(options);
    };
  }

  public destroy(): void {
    this.subscribers.clear();
    if (this.channel) {
      try {
        this.channel.close();
      } catch {}
      this.channel = null;
    }
    if (this.storageListener && typeof window !== "undefined" && window.removeEventListener) {
      window.removeEventListener("storage", this.storageListener);
      this.storageListener = null;
    }
    this.initialized = false;
  }
}

export const crossTabSync = new CrossTabSyncEngine();

