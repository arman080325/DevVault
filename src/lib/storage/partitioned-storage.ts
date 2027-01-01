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
import { generateStableUuid } from "@/lib/offline/offline-queue-db";
import { crossTabSync } from "@/lib/sync/cross-tab-sync";
import { storageReliability } from "./storage-reliability";

export type PartitionDataType = "resources" | "collections" | "saved-searches" | "profile";

export interface UserProfileData {
  name: string;
  email: string;
  role: string;
  avatar_url?: string | null;
  avatar_path?: string | null;
}

export const DEFAULT_GUEST_PROFILE: UserProfileData = {
  name: "",
  email: "",
  role: "Personal vault",
  avatar_url: null,
  avatar_path: null,
};

const SAMPLE_NAME = "Alex Lin";
const SAMPLE_EMAIL = "alex@devvault.app";

/** Guests used to be given a made-up name and email. Browsers and older backups still hold them. */
export function withoutSampleIdentity<T extends { name?: string; email?: string }>(profile: T): T {
  if (profile.email !== SAMPLE_EMAIL) return profile;
  return { ...profile, email: "", name: profile.name === SAMPLE_NAME ? "" : profile.name };
}

export const LEGACY_STORAGE_KEYS = {
  resources: "devvault-local-resources",
  collections: "devvault-local-collections",
  migrated: "devvault-migrated-to-cloud",
  savedSearches: "devvault-local-saved-searches",
  userName: "devvault-user-name",
  userEmail: "devvault-user-email",
  userRole: "devvault-user-role",
  avatarUrl: "devvault-user-avatar-url",
  avatarPath: "devvault-user-avatar-path",
} as const;

export const QUARANTINE_STORAGE_KEYS = {
  resources: "devvault-quarantine-legacy-resources",
  collections: "devvault-quarantine-legacy-collections",
  migrated: "devvault-quarantine-legacy-migrated",
  savedSearches: "devvault-quarantine-legacy-saved-searches",
  userName: "devvault-quarantine-legacy-user-name",
  userEmail: "devvault-quarantine-legacy-user-email",
  userRole: "devvault-quarantine-legacy-user-role",
  avatarUrl: "devvault-quarantine-legacy-user-avatar-url",
  avatarPath: "devvault-quarantine-legacy-user-avatar-path",
  metadata: "devvault-quarantine-metadata",
} as const;

export const GUEST_STORAGE_KEYS = {
  resources: "devvault-guest-resources",
  collections: "devvault-guest-collections",
  savedSearches: "devvault-guest-saved-searches",
  profile: "devvault-guest-profile",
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

export interface StorageWriteResult {
  ok: boolean;
  quotaExceeded: boolean;
  key: string;
  errorName?: string;
  errorMessage?: string;
}

export type StorageErrorListener = (result: StorageWriteResult) => void;

const storageErrorListeners = new Set<StorageErrorListener>();
let lastStorageError: StorageWriteResult | null = null;

export const BACKUP_KEY_PREFIX = "devvault-backup-";
export const DEFAULT_MAX_BACKUPS_PER_USER = 3;
export const DEFAULT_BACKUP_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export function subscribeStorageErrors(listener: StorageErrorListener): () => void {
  storageErrorListeners.add(listener);
  return () => {
    storageErrorListeners.delete(listener);
  };
}

export function getLastStorageError(): StorageWriteResult | null {
  return lastStorageError;
}

/**
 * Safe localStorage write wrapper handling quota exceeded and private browsing errors.
 * Returns structured StorageWriteResult and notifies subscribed UI listeners on failure.
 */
function safeSetItem(key: string, value: string): StorageWriteResult {
  if (typeof window === "undefined" || !window.localStorage) {
    return {
      ok: false,
      quotaExceeded: false,
      key,
      errorName: "Unavailable",
      errorMessage: "localStorage is not available",
    };
  }
  try {
    localStorage.setItem(key, value);
    return { ok: true, quotaExceeded: false, key };
  } catch (err: unknown) {
    const errorName = err instanceof Error ? err.name : "StorageError";
    const errorMessage = err instanceof Error ? err.message : String(err);
    const quotaExceeded =
      errorName === "QuotaExceededError" ||
      errorName === "NS_ERROR_DOM_QUOTA_REACHED";

    if (quotaExceeded) {
      console.warn(`[PartitionedStorage] LocalStorage quota exceeded writing key: ${key}`);
    } else {
      console.warn(`[PartitionedStorage] LocalStorage setItem error for key: ${key}`, err);
    }

    const result: StorageWriteResult = {
      ok: false,
      quotaExceeded,
      key,
      errorName,
      errorMessage,
    };
    lastStorageError = result;
    storageErrorListeners.forEach((listener) => {
      try {
        listener(result);
      } catch {}
    });
    return result;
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
    // Migrate legacy unpartitioned profile to guest profile partition if guest partition does not exist yet
    const guestProfileKey = GUEST_STORAGE_KEYS.profile;
    if (localStorage.getItem(guestProfileKey) === null) {
      const legacyName = localStorage.getItem(LEGACY_STORAGE_KEYS.userName);
      const legacyEmail = localStorage.getItem(LEGACY_STORAGE_KEYS.userEmail);
      const legacyRole = localStorage.getItem(LEGACY_STORAGE_KEYS.userRole);
      const legacyAvatarUrl = localStorage.getItem(LEGACY_STORAGE_KEYS.avatarUrl);
      const legacyAvatarPath = localStorage.getItem(LEGACY_STORAGE_KEYS.avatarPath);
      if (legacyName || legacyEmail || legacyRole) {
        safeSetItem(
          guestProfileKey,
          JSON.stringify({
            name: legacyName || DEFAULT_GUEST_PROFILE.name,
            email: legacyEmail || DEFAULT_GUEST_PROFILE.email,
            role: legacyRole || DEFAULT_GUEST_PROFILE.role,
            avatar_url: legacyAvatarUrl || null,
            avatar_path: legacyAvatarPath || null,
          })
        );
      }
    }

    for (const [type, key] of Object.entries(LEGACY_STORAGE_KEYS)) {
      const value = localStorage.getItem(key);
      if (value !== null) {
        legacyKeysFound.push(key);
        const qKey = QUARANTINE_STORAGE_KEYS[type as keyof typeof QUARANTINE_STORAGE_KEYS];
        // Preserve original legacy data in quarantine if not already quarantined
        if (qKey && localStorage.getItem(qKey) === null) {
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
    canonicalId = generateStableUuid();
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
): StorageWriteResult {
  if (typeof window === "undefined" || !window.localStorage) {
    return { ok: false, quotaExceeded: false, key: getPartitionKey("resources", userId) };
  }
  quarantineLegacyDataIfNeeded();
  const key = getPartitionKey("resources", userId);
  const res = safeSetItem(key, JSON.stringify(resources));
  if (res.ok) {
    storageReliability.confirmCacheWriteSuccess(userId);
    crossTabSync.publish("RESOURCES_MUTATED", userId);
  } else if (res.quotaExceeded) {
    storageReliability.reportQuotaExceeded(userId, { errorName: res.errorName });
  } else {
    storageReliability.reportWriteFailure(userId, { errorName: res.errorName });
  }
  return res;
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
): StorageWriteResult {
  if (typeof window === "undefined" || !window.localStorage) {
    return { ok: false, quotaExceeded: false, key: getPartitionKey("collections", userId) };
  }
  quarantineLegacyDataIfNeeded();
  const key = getPartitionKey("collections", userId);
  const res = safeSetItem(key, JSON.stringify(collections));
  if (res.ok) {
    storageReliability.confirmCacheWriteSuccess(userId);
    crossTabSync.publish("COLLECTIONS_MUTATED", userId);
  } else if (res.quotaExceeded) {
    storageReliability.reportQuotaExceeded(userId, { errorName: res.errorName });
  } else {
    storageReliability.reportWriteFailure(userId, { errorName: res.errorName });
  }
  return res;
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
): StorageWriteResult {
  if (typeof window === "undefined" || !window.localStorage) {
    return { ok: false, quotaExceeded: false, key: getPartitionKey("saved-searches", userId) };
  }
  quarantineLegacyDataIfNeeded();
  const key = getPartitionKey("saved-searches", userId);
  return safeSetItem(key, JSON.stringify(items));
}

/**
 * Reads user profile metadata from partitioned storage.
 * - Authenticated: devvault-cache-${userId}-profile
 * - Guest: devvault-guest-profile (defaults to DEFAULT_GUEST_PROFILE)
 */
export function getUserProfile(userId?: string | null): UserProfileData | null {
  if (typeof window === "undefined" || !window.localStorage) {
    return userId ? null : { ...DEFAULT_GUEST_PROFILE };
  }

  quarantineLegacyDataIfNeeded();
  const key = getPartitionKey("profile", userId);

  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && typeof parsed.name === "string") {
        const profile = withoutSampleIdentity({
          name: parsed.name as string,
          email: parsed.email || (userId ? "" : DEFAULT_GUEST_PROFILE.email),
          role: parsed.role || (userId ? "" : DEFAULT_GUEST_PROFILE.role),
          avatar_url: parsed.avatar_url ?? null,
          avatar_path: parsed.avatar_path ?? null,
        });
        // An account's real name comes from the server, so a cached sample name is never theirs
        return userId && profile.name === SAMPLE_NAME ? { ...profile, name: "" } : profile;
      }
    }
  } catch (err) {
    console.warn(`[PartitionedStorage] Error parsing profile from key: ${key}`, err);
  }

  // If unauthenticated guest, initialize and return default guest profile
  if (!userId) {
    const defaultProfile = { ...DEFAULT_GUEST_PROFILE };
    safeSetItem(key, JSON.stringify(defaultProfile));
    return defaultProfile;
  }

  return null;
}

/**
 * Writes user profile metadata to partitioned storage.
 */
export function setUserProfile(
  userId: string | null | undefined,
  profile: UserProfileData
): StorageWriteResult {
  if (typeof window === "undefined" || !window.localStorage) {
    return { ok: false, quotaExceeded: false, key: getPartitionKey("profile", userId) };
  }
  quarantineLegacyDataIfNeeded();
  const key = getPartitionKey("profile", userId);
  return safeSetItem(key, JSON.stringify(profile));
}

/**
 * Removes user profile metadata from partitioned storage.
 */
export function clearUserProfile(userId?: string | null): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  const key = getPartitionKey("profile", userId);
  localStorage.removeItem(key);
}

function getBackupTimestampMs(key: string, prefix: string): number {
  const suffix = key.slice(prefix.length);
  const parsed = Number(suffix);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return 0;
}

/**
 * Lists migration backup keys belonging strictly to `userId`, sorted newest-first.
 */
export function getUserBackupKeys(userId: string): string[] {
  if (!userId || typeof window === "undefined" || !window.localStorage) return [];
  const prefix = `${BACKUP_KEY_PREFIX}${userId.trim()}-`;
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith(prefix)) {
      keys.push(k);
    }
  }
  return keys.sort((a, b) => getBackupTimestampMs(b, prefix) - getBackupTimestampMs(a, prefix));
}

/**
 * Prunes expired or excess migration backups strictly for `userId`.
 * By default (`preserveLatest = true`), never deletes the newest valid recovery backup.
 */
export function pruneUserBackups(
  userId: string,
  options?: { maxCount?: number; ttlMs?: number; nowMs?: number; preserveLatest?: boolean }
): number {
  if (!userId || typeof window === "undefined" || !window.localStorage) return 0;
  const maxCount = Math.max(1, options?.maxCount ?? DEFAULT_MAX_BACKUPS_PER_USER);
  const ttlMs = Math.max(0, options?.ttlMs ?? DEFAULT_BACKUP_TTL_MS);
  const nowMs = options?.nowMs ?? Date.now();
  const preserveLatest = options?.preserveLatest ?? true;
  const prefix = `${BACKUP_KEY_PREFIX}${userId.trim()}-`;

  const keys = getUserBackupKeys(userId);
  let removed = 0;

  keys.forEach((key, idx) => {
    if (preserveLatest && idx === 0) return;

    const ts = getBackupTimestampMs(key, prefix);
    const isExpired = ttlMs > 0 && ts > 0 && nowMs - ts > ttlMs;
    const exceedsMax = idx >= maxCount;

    if (isExpired || exceedsMax) {
      try {
        localStorage.removeItem(key);
        removed++;
      } catch {}
    }
  });

  return removed;
}

/**
 * Writes a migration safety backup for `userId` and prunes older/expired backups
 * ONLY after the new backup succeeds (or only prunes backups older than the newest
 * existing backup when retrying after QuotaExceededError).
 */
export function saveUserMigrationBackup(
  userId: string,
  payload: unknown,
  options?: { maxCount?: number; ttlMs?: number; nowMs?: number }
): { ok: boolean; key: string | null; quotaExceeded: boolean; prunedCount: number } {
  if (!userId || typeof window === "undefined" || !window.localStorage) {
    return { ok: false, key: null, quotaExceeded: false, prunedCount: 0 };
  }

  const nowMs = options?.nowMs ?? Date.now();
  let newKey = `${BACKUP_KEY_PREFIX}${userId.trim()}-${nowMs}`;
  if (localStorage.getItem(newKey) !== null) {
    newKey = `${BACKUP_KEY_PREFIX}${userId.trim()}-${nowMs + 1}`;
  }
  const serialized = JSON.stringify(payload);

  let writeRes = safeSetItem(newKey, serialized);
  let prunedCount = 0;

  // If quota exceeded, free space by pruning only backups older than the newest existing backup
  if (!writeRes.ok && writeRes.quotaExceeded) {
    const existingKeys = getUserBackupKeys(userId);
    for (let i = 1; i < existingKeys.length; i++) {
      try {
        localStorage.removeItem(existingKeys[i]);
        prunedCount++;
      } catch {}
    }
    writeRes = safeSetItem(newKey, serialized);
  }

  if (!writeRes.ok) {
    return {
      ok: false,
      key: null,
      quotaExceeded: writeRes.quotaExceeded,
      prunedCount,
    };
  }

  prunedCount += pruneUserBackups(userId, { ...options, nowMs, preserveLatest: true });
  return { ok: true, key: newKey, quotaExceeded: false, prunedCount };
}

/**
 * Deletes all migration backups belonging strictly to `userId`.
 */
export function clearUserBackups(userId?: string | null): number {
  if (!userId || typeof window === "undefined" || !window.localStorage) return 0;
  const keys = getUserBackupKeys(userId);
  let removed = 0;
  for (const k of keys) {
    try {
      localStorage.removeItem(k);
      removed++;
    } catch {}
  }
  return removed;
}

/**
 * Safely clears user-scoped partitioned vault data (resources, collections, saved searches,
 * and user-scoped migration backups) without deleting user profile or authentication identity.
 */
export function clearUserData(userId?: string | null): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  setUserResources(userId, []);
  setUserCollections(userId, []);
  setUserSavedSearches(userId, []);
  if (userId) {
    clearUserBackups(userId);
  }
}

/**
 * Clears cached partitioned data and user-scoped backups for a specific user.
 */
export function clearUserCache(userId?: string | null): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  const types: PartitionDataType[] = ["resources", "collections", "saved-searches", "profile"];
  for (const t of types) {
    localStorage.removeItem(getPartitionKey(t, userId));
  }
  if (userId) {
    clearUserBackups(userId);
  }
}

/**
 * Removes everything this browser remembers about an account that no longer exists.
 */
export function forgetDeletedUser(userId: string): void {
  if (typeof window === "undefined" || !window.localStorage || !userId) return;
  clearUserCache(userId);
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
  for (const key of keys) {
    if (key?.includes(userId)) localStorage.removeItem(key);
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
export function markGuestDataMigratedTo(userId: string): StorageWriteResult {
  if (!userId || typeof window === "undefined" || !window.localStorage) {
    return { ok: false, quotaExceeded: false, key: GUEST_STORAGE_KEYS.migratedAccounts };
  }
  try {
    const accounts = getMigratedGuestAccounts();
    if (!accounts.includes(userId)) {
      accounts.push(userId);
      return safeSetItem(GUEST_STORAGE_KEYS.migratedAccounts, JSON.stringify(accounts));
    }
    return { ok: true, quotaExceeded: false, key: GUEST_STORAGE_KEYS.migratedAccounts };
  } catch (err) {
    console.warn("[PartitionedStorage] Failed to mark guest migration:", err);
    return {
      ok: false,
      quotaExceeded: false,
      key: GUEST_STORAGE_KEYS.migratedAccounts,
      errorMessage: err instanceof Error ? err.message : String(err),
    };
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
  getUserProfile,
  setUserProfile,
  clearUserProfile,
  getUserBackupKeys,
  pruneUserBackups,
  saveUserMigrationBackup,
  clearUserBackups,
  subscribeStorageErrors,
  getLastStorageError,
  clearUserData,
  clearUserCache,
  forgetDeletedUser,
  getMigratedGuestAccounts,
  isGuestDataMigratedTo,
  markGuestDataMigratedTo,
  detectGuestMigrationEligibility,
  DEFAULT_GUEST_PROFILE,
};
