/**
 * DevVault Partitioned Storage Engine
 *
 * Resolves DATA-01: Critical Global localStorage Cross-Account Leakage.
 *
 * Guarantees strict client-side data isolation:
 * 1. Authenticated users: devvault-cache-${userId}-${type}
 * 2. Guest mode: devvault-guest-${type}
 * 3. Legacy shared keys: Quarantined under devvault-quarantine-legacy-${type}
 * 4. Guest migration tracking: devvault-guest-migrated-accounts (per-account migration tracker)
 *
 * Authenticated users never see, inherit, or migrate another user's locally cached data.
 * Guest data remains isolated from authenticated accounts until explicit, user-authorized migration.
 */

import {
  FigmaResource,
  CollectionItem,
  SavedSearchItem,
  INITIAL_FIGMA_RESOURCES,
  INITIAL_COLLECTIONS,
} from "@/data/figmaResources";

export type PartitionDataType = "resources" | "collections" | "saved-searches";

export const LEGACY_STORAGE_KEYS = {
  resources: "devvault-local-resources",
  collections: "devvault-local-collections",
  migrated: "devvault-migrated-to-cloud",
  savedSearches: "devvault-local-saved-searches",
} as const;

export const QUARANTINE_STORAGE_KEYS = {
  resources: "devvault-quarantine-legacy-resources",
  collections: "devvault-quarantine-legacy-collections",
  migrated: "devvault-quarantine-legacy-migrated",
  savedSearches: "devvault-quarantine-legacy-saved-searches",
  metadata: "devvault-quarantine-metadata",
} as const;

export const GUEST_STORAGE_KEYS = {
  resources: "devvault-guest-resources",
  collections: "devvault-guest-collections",
  savedSearches: "devvault-guest-saved-searches",
  migratedAccounts: "devvault-guest-migrated-accounts",
} as const;

export interface QuarantinedLegacyData {
  resources: FigmaResource[];
  collections: CollectionItem[];
  savedSearches: SavedSearchItem[];
  quarantinedAt: string;
}

export interface GuestMigrationEligibility {
  resources: FigmaResource[];
  collections: CollectionItem[];
  hasData: boolean;
  isAlreadyMigrated: boolean;
}

/**
 * Safe localStorage write wrapper handling quota exceeded and private browsing errors.
 */
function safeSetItem(key: string, value: string): boolean {
  if (typeof window === "undefined" || !window.localStorage) return false;
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err: unknown) {
    const errorName = err instanceof Error ? err.name : "";
    if (
      errorName === "QuotaExceededError" ||
      errorName === "NS_ERROR_DOM_QUOTA_REACHED"
    ) {
      console.warn(`[PartitionedStorage] LocalStorage quota exceeded writing key: ${key}`);
    } else {
      console.warn(`[PartitionedStorage] LocalStorage setItem error for key: ${key}`, err);
    }
    return false;
  }
}

/**
 * Returns the scoped storage key based on authentication identity.
 * - Authenticated: devvault-cache-${userId}-${type}
 * - Guest: devvault-guest-${type}
 */
export function getPartitionKey(
  type: PartitionDataType,
  userId?: string | null
): string {
  if (userId && typeof userId === "string" && userId.trim().length > 0) {
    return `devvault-cache-${userId.trim()}-${type}`;
  }
  return `devvault-guest-${type}`;
}

/**
 * Detects legacy shared keys and safely moves them to quarantine.
 * Legacy keys are removed so they cannot be accessed or accidentally leaked across accounts.
 */
export function quarantineLegacyDataIfNeeded(): {
  quarantined: boolean;
  legacyKeysFound: string[];
} {
  if (typeof window === "undefined" || !window.localStorage) {
    return { quarantined: false, legacyKeysFound: [] };
  }

  const legacyKeysFound: string[] = [];

  try {
    for (const [type, key] of Object.entries(LEGACY_STORAGE_KEYS)) {
      const value = localStorage.getItem(key);
      if (value !== null) {
        legacyKeysFound.push(key);
        const qKey = QUARANTINE_STORAGE_KEYS[type as keyof typeof QUARANTINE_STORAGE_KEYS];
        // Preserve original legacy data in quarantine if not already quarantined
        if (localStorage.getItem(qKey) === null) {
          safeSetItem(qKey, value);
        }
        // Remove legacy shared key
        localStorage.removeItem(key);
      }
    }

    if (legacyKeysFound.length > 0) {
      const meta = {
        quarantinedAt: new Date().toISOString(),
        keys: legacyKeysFound,
      };
      safeSetItem(QUARANTINE_STORAGE_KEYS.metadata, JSON.stringify(meta));
      console.warn(
        `[PartitionedStorage] Quarantined legacy shared storage keys: ${legacyKeysFound.join(", ")}. Data preserved in quarantine; not assigned to active session.`
      );
      return { quarantined: true, legacyKeysFound };
    }
  } catch (err) {
    console.error("[PartitionedStorage] Error during legacy data quarantine:", err);
  }

  return { quarantined: false, legacyKeysFound: [] };
}

/**
 * Retrieve quarantined legacy data if needed for manual recovery or audit.
 */
export function getQuarantinedLegacyData(): QuarantinedLegacyData | null {
  if (typeof window === "undefined" || !window.localStorage) return null;
  try {
    const rawRes = localStorage.getItem(QUARANTINE_STORAGE_KEYS.resources);
    const rawCol = localStorage.getItem(QUARANTINE_STORAGE_KEYS.collections);
    const rawSaved = localStorage.getItem(QUARANTINE_STORAGE_KEYS.savedSearches);
    const rawMeta = localStorage.getItem(QUARANTINE_STORAGE_KEYS.metadata);

    if (!rawRes && !rawCol && !rawSaved) return null;

    return {
      resources: rawRes ? JSON.parse(rawRes) : [],
      collections: rawCol ? JSON.parse(rawCol) : [],
      savedSearches: rawSaved ? JSON.parse(rawSaved) : [],
      quarantinedAt: rawMeta ? JSON.parse(rawMeta).quarantinedAt : new Date().toISOString(),
    };
  } catch (err) {
    console.warn("[PartitionedStorage] Error reading quarantined data:", err);
    return null;
  }
}

/**
 * Clears quarantined legacy data.
 */
export function clearQuarantinedLegacyData(): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    for (const qKey of Object.values(QUARANTINE_STORAGE_KEYS)) {
      localStorage.removeItem(qKey);
    }
  } catch {}
}

/**
 * Strict RFC 4122 UUID validation.
 */
export function isValidUuid(val?: string | null): boolean {
  if (!val || typeof val !== "string") return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val.trim());
}

/**
 * Isolated compatibility adapter at the legacy data boundary.
 * Normalizes legacy records without generating shortened or 32-bit numeric IDs.
 * Preserves the canonical UUID wherever available.
 */
export function normalizeResource(raw: any): FigmaResource {
  if (!raw || typeof raw !== "object") {
    throw new Error("[PartitionedStorage] Cannot normalize non-object resource");
  }

  let canonicalId: string;
  if (typeof raw.id === "string" && isValidUuid(raw.id)) {
    canonicalId = raw.id.trim();
  } else if (typeof raw.remoteId === "string" && isValidUuid(raw.remoteId)) {
    canonicalId = raw.remoteId.trim();
  } else if (typeof raw.id === "string" && raw.id.trim().length > 0) {
    canonicalId = raw.id.trim();
  } else if (typeof raw.id === "number") {
    // Legacy fixture numeric ID adapter: convert to string representation
    canonicalId = String(raw.id);
  } else {
    canonicalId =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `res_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  }

  const remoteId =
    typeof raw.remoteId === "string" && isValidUuid(raw.remoteId)
      ? raw.remoteId.trim()
      : isValidUuid(canonicalId)
      ? canonicalId
      : undefined;

  return {
    ...raw,
    id: canonicalId,
    remoteId,
  };
}

/**
 * Reads resources from partitioned storage for the specified user (or guest).
 */
export function getUserResources(userId?: string | null): FigmaResource[] {
  if (typeof window === "undefined" || !window.localStorage) return [];

  quarantineLegacyDataIfNeeded();
  const key = getPartitionKey("resources", userId);

  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map(normalizeResource);
      }
    }
  } catch (err) {
    console.warn(`[PartitionedStorage] Error parsing resources from key: ${key}`, err);
  }

  // If unauthenticated guest and key has never been written, initialize with default fixtures
  if (!userId) {
    const raw = localStorage.getItem(key);
    if (raw === null) {
      safeSetItem(key, JSON.stringify(INITIAL_FIGMA_RESOURCES));
      return INITIAL_FIGMA_RESOURCES;
    }
  }

  return [];
}

/**
 * Writes resources to partitioned storage for the specified user (or guest).
 */
export function setUserResources(
  userId: string | null | undefined,
  resources: FigmaResource[]
): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  quarantineLegacyDataIfNeeded();
  const key = getPartitionKey("resources", userId);
  safeSetItem(key, JSON.stringify(resources));
}

/**
 * Reads collections from partitioned storage for the specified user (or guest).
 */
export function getUserCollections(userId?: string | null): CollectionItem[] {
  if (typeof window === "undefined" || !window.localStorage) return [];

  quarantineLegacyDataIfNeeded();
  const key = getPartitionKey("collections", userId);

  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    console.warn(`[PartitionedStorage] Error parsing collections from key: ${key}`, err);
  }

  // If unauthenticated guest and key has never been written, initialize with default fixtures
  if (!userId) {
    const raw = localStorage.getItem(key);
    if (raw === null) {
      safeSetItem(key, JSON.stringify(INITIAL_COLLECTIONS));
      return INITIAL_COLLECTIONS;
    }
  }

  return [];
}

/**
 * Writes collections to partitioned storage for the specified user (or guest).
 */
export function setUserCollections(
  userId: string | null | undefined,
  collections: CollectionItem[]
): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  quarantineLegacyDataIfNeeded();
  const key = getPartitionKey("collections", userId);
  safeSetItem(key, JSON.stringify(collections));
}

/**
 * Reads saved searches from partitioned storage for the specified user (or guest).
 */
export function getUserSavedSearches(userId?: string | null): SavedSearchItem[] {
  if (typeof window === "undefined" || !window.localStorage) return [];

  quarantineLegacyDataIfNeeded();
  const key = getPartitionKey("saved-searches", userId);

  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    console.warn(`[PartitionedStorage] Error parsing saved searches from key: ${key}`, err);
  }

  return [];
}

/**
 * Writes saved searches to partitioned storage for the specified user (or guest).
 */
export function setUserSavedSearches(
  userId: string | null | undefined,
  items: SavedSearchItem[]
): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  quarantineLegacyDataIfNeeded();
  const key = getPartitionKey("saved-searches", userId);
  safeSetItem(key, JSON.stringify(items));
}

/**
 * Clears cached partitioned data for a specific user (e.g. on manual reset or purge).
 */
export function clearUserCache(userId?: string | null): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  const types: PartitionDataType[] = ["resources", "collections", "saved-searches"];
  for (const t of types) {
    localStorage.removeItem(getPartitionKey(t, userId));
  }
}

/**
 * Returns user IDs that have previously completed guest migration.
 */
export function getMigratedGuestAccounts(): string[] {
  if (typeof window === "undefined" || !window.localStorage) return [];
  try {
    const raw = localStorage.getItem(GUEST_STORAGE_KEYS.migratedAccounts);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return [];
}

/**
 * Checks whether guest data has already been migrated to a specific user account.
 */
export function isGuestDataMigratedTo(userId: string): boolean {
  if (!userId) return false;
  const accounts = getMigratedGuestAccounts();
  return accounts.includes(userId);
}

/**
 * Records that guest data was migrated to a specific user account.
 */
export function markGuestDataMigratedTo(userId: string): void {
  if (!userId || typeof window === "undefined" || !window.localStorage) return;
  try {
    const accounts = getMigratedGuestAccounts();
    if (!accounts.includes(userId)) {
      accounts.push(userId);
      safeSetItem(GUEST_STORAGE_KEYS.migratedAccounts, JSON.stringify(accounts));
    }
  } catch (err) {
    console.warn("[PartitionedStorage] Failed to mark guest migration:", err);
  }
}

/**
 * Evaluates whether guest data is eligible for cloud migration into target account.
 * Quarantines any legacy shared data first to prevent cross-account contamination.
 */
export function detectGuestMigrationEligibility(
  targetUserId?: string | null
): GuestMigrationEligibility {
  if (typeof window === "undefined" || !window.localStorage) {
    return { resources: [], collections: [], hasData: false, isAlreadyMigrated: false };
  }

  // Quarantine any legacy unpartitioned data first
  quarantineLegacyDataIfNeeded();

  const isAlreadyMigrated = targetUserId ? isGuestDataMigratedTo(targetUserId) : false;

  // Retrieve strictly guest data
  const rawGuestRes = localStorage.getItem(GUEST_STORAGE_KEYS.resources);
  const rawGuestCols = localStorage.getItem(GUEST_STORAGE_KEYS.collections);

  let guestResources: FigmaResource[] = [];
  let guestCollections: CollectionItem[] = [];

  try {
    if (rawGuestRes) {
      const parsed = JSON.parse(rawGuestRes);
      if (Array.isArray(parsed)) guestResources = parsed;
    }
  } catch {}

  try {
    if (rawGuestCols) {
      const parsed = JSON.parse(rawGuestCols);
      if (Array.isArray(parsed)) guestCollections = parsed;
    }
  } catch {}

  const hasData =
    !isAlreadyMigrated &&
    (guestResources.length > 0 || guestCollections.length > 0);

  return {
    resources: guestResources,
    collections: guestCollections,
    hasData,
    isAlreadyMigrated,
  };
}

export const partitionedStorage = {
  isValidUuid,
  normalizeResource,
  getPartitionKey,
  quarantineLegacyDataIfNeeded,
  getQuarantinedLegacyData,
  clearQuarantinedLegacyData,
  getUserResources,
  setUserResources,
  getUserCollections,
  setUserCollections,
  getUserSavedSearches,
  setUserSavedSearches,
  clearUserCache,
  getMigratedGuestAccounts,
  isGuestDataMigratedTo,
  markGuestDataMigratedTo,
  detectGuestMigrationEligibility,
};
