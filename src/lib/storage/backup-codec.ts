import { CollectionItem, FigmaResource } from "@/data/figmaResources";
import { UserProfileData, isValidUuid } from "@/lib/storage/partitioned-storage";
import { formatDisplayDate, normalizeUrl } from "@/services/resource-service";

export const CURRENT_BACKUP_SCHEMA_VERSION = 1;

export interface VaultBackupPayloadV1 {
  schemaVersion: number;
  exportedAt: string;
  resources: FigmaResource[];
  collections: CollectionItem[];
  userProfile?: UserProfileData;
}

export interface ParsedVaultBackup {
  schemaVersion: number;
  isLegacyUnversioned: boolean;
  resources: FigmaResource[];
  collections: CollectionItem[];
  userProfile?: Partial<UserProfileData>;
  skippedDuplicateCount: number;
  skippedInvalidCount: number;
}

const VALID_KINDS: Record<string, FigmaResource["kind"]> = {
  motion: "motion",
  github: "github",
  video: "video",
  youtube: "video",
  article: "article",
  docs: "docs",
  documentation: "docs",
  instagram: "instagram",
};

const VALID_TONES: CollectionItem["tone"][] = ["rust", "ink", "sage", "sand", "paper"];

function generateFallbackUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `res_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function isValidHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Builds a versioned v1 export payload preserving all resource fields including imageUrl.
 */
export function createVaultBackupPayload(input: {
  resources: FigmaResource[];
  collections: CollectionItem[];
  userProfile?: UserProfileData;
}): VaultBackupPayloadV1 {
  return {
    schemaVersion: CURRENT_BACKUP_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    resources: input.resources,
    collections: input.collections,
    userProfile: input.userProfile,
  };
}

/**
 * Validates and normalizes either a versioned (v1) or legacy unversioned JSON backup.
 * Throws explicit validation errors for malformed JSON, non-object roots, or
 * unsupported/future schema versions.
 */
export function parseAndNormalizeVaultBackup(
  rawText: string,
  existingResources: FigmaResource[],
  existingCollections: CollectionItem[]
): ParsedVaultBackup {
  if (!rawText || typeof rawText !== "string" || !rawText.trim()) {
    throw new Error("Backup file is empty");
  }

  let parsed: any;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("Failed to parse backup JSON: invalid syntax");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid backup format: expected JSON object");
  }

  // Schema version validation (explicit legacy path when omitted)
  let schemaVersion = 0;
  let isLegacyUnversioned = false;

  if (parsed.schemaVersion === undefined || parsed.schemaVersion === null) {
    isLegacyUnversioned = true;
    schemaVersion = 0;
  } else if (
    typeof parsed.schemaVersion === "number" &&
    Number.isInteger(parsed.schemaVersion) &&
    parsed.schemaVersion >= 1 &&
    parsed.schemaVersion <= CURRENT_BACKUP_SCHEMA_VERSION
  ) {
    schemaVersion = parsed.schemaVersion;
  } else {
    throw new Error(
      `Unsupported backup schemaVersion (${String(parsed.schemaVersion)}). Supported versions: v${CURRENT_BACKUP_SCHEMA_VERSION} or legacy unversioned.`
    );
  }

  const rawResources = Array.isArray(parsed.resources) ? parsed.resources : [];
  const rawCollections = Array.isArray(parsed.collections) ? parsed.collections : [];

  const existingUrlSet = new Set(
    existingResources
      .map((r) => normalizeUrl(r.url))
      .filter((u): u is string => Boolean(u))
  );
  const existingIdSet = new Set(existingResources.map((r) => r.id));

  const resources: FigmaResource[] = [];
  let skippedDuplicateCount = 0;
  let skippedInvalidCount = 0;

  for (const item of rawResources) {
    if (!item || typeof item !== "object") {
      skippedInvalidCount++;
      continue;
    }

    const title = typeof item.title === "string" ? item.title.trim() : "";
    const url = typeof item.url === "string" ? item.url.trim() : "";
    if (!title || !url || !isValidHttpUrl(url)) {
      skippedInvalidCount++;
      continue;
    }

    const canonicalNorm = normalizeUrl(url);
    if (!canonicalNorm) {
      skippedInvalidCount++;
      continue;
    }
    if (existingUrlSet.has(canonicalNorm)) {
      skippedDuplicateCount++;
      continue;
    }

    const candidateId =
      typeof item.id === "string" && isValidUuid(item.id)
        ? item.id.trim()
        : typeof item.remoteId === "string" && isValidUuid(item.remoteId)
        ? item.remoteId.trim()
        : generateFallbackUuid();

    if (existingIdSet.has(candidateId)) {
      skippedDuplicateCount++;
      continue;
    }

    let domain = typeof item.domain === "string" ? item.domain.trim() : "";
    if (!domain) {
      try {
        domain = new URL(url).hostname.replace(/^www\./, "");
      } catch {
        domain = "web";
      }
    }

    const rawKind = typeof item.kind === "string" ? item.kind.toLowerCase() : "";
    const kind: FigmaResource["kind"] = VALID_KINDS[rawKind] || "article";
    const source =
      typeof item.source === "string" && item.source.trim()
        ? item.source.trim()
        : domain || "Web";

    const status: FigmaResource["status"] =
      item.status === "Completed"
        ? "Completed"
        : item.status === "Exploring" || item.status === "In progress"
        ? "Exploring"
        : "To explore";

    const progress =
      typeof item.progress === "number" && Number.isFinite(item.progress)
        ? Math.min(100, Math.max(0, item.progress))
        : status === "Completed"
        ? 100
        : 0;

    const collection =
      typeof item.collection === "string" && item.collection.trim()
        ? item.collection.trim()
        : Array.isArray(item.collections) && typeof item.collections[0] === "string" && item.collections[0].trim()
        ? item.collections[0].trim()
        : undefined;

    const imageUrl =
      typeof item.imageUrl === "string" && item.imageUrl.trim()
        ? item.imageUrl.trim()
        : typeof item.thumbnail_url === "string" && item.thumbnail_url.trim()
        ? item.thumbnail_url.trim()
        : undefined;

    const createdAt =
      typeof item.createdAt === "string" && !isNaN(new Date(item.createdAt).getTime())
        ? item.createdAt
        : new Date().toISOString();
    const updatedAt =
      typeof item.updatedAt === "string" && !isNaN(new Date(item.updatedAt).getTime())
        ? item.updatedAt
        : createdAt;

    const saved =
      typeof item.saved === "string" && item.saved.trim()
        ? item.saved.trim()
        : formatDisplayDate(createdAt);

    const normalized: FigmaResource = {
      id: candidateId,
      remoteId: isValidUuid(candidateId) ? candidateId : undefined,
      title,
      url,
      kind,
      source,
      domain,
      description: typeof item.description === "string" ? item.description : "",
      length: typeof item.length === "string" && item.length.trim() ? item.length : "5 min read",
      category: typeof item.category === "string" && item.category.trim() ? item.category : "Design",
      status,
      progress,
      tags: Array.isArray(item.tags)
        ? item.tags.filter((t: any): t is string => typeof t === "string" && t.trim().length > 0)
        : [],
      collection,
      notes: typeof item.notes === "string" ? item.notes : "",
      saved,
      pinned: Boolean(item.pinned),
      favorite: Boolean(item.favorite),
      imageUrl,
      createdAt,
      updatedAt,
    };

    existingUrlSet.add(canonicalNorm);
    existingIdSet.add(candidateId);
    resources.push(normalized);
  }

  const existingColNames = new Set(existingCollections.map((c) => c.name.trim().toLowerCase()));
  const collections: CollectionItem[] = [];

  for (const col of rawCollections) {
    if (!col || typeof col !== "object") continue;
    const name = typeof col.name === "string" ? col.name.trim() : "";
    if (!name || existingColNames.has(name.toLowerCase())) continue;

    const colId =
      typeof col.id === "string" && isValidUuid(col.id)
        ? col.id.trim()
        : generateFallbackUuid();

    const tone: CollectionItem["tone"] = VALID_TONES.includes(col.tone) ? col.tone : "paper";
    const note =
      typeof col.note === "string"
        ? col.note
        : typeof col.description === "string"
        ? col.description
        : "";

    collections.push({
      id: colId,
      name,
      count: typeof col.count === "number" ? col.count : 0,
      note,
      tone,
    });
    existingColNames.add(name.toLowerCase());
  }

  const userProfile =
    parsed.userProfile && typeof parsed.userProfile === "object" && parsed.userProfile.name
      ? {
          name: String(parsed.userProfile.name),
          email: parsed.userProfile.email ? String(parsed.userProfile.email) : undefined,
          role: parsed.userProfile.role ? String(parsed.userProfile.role) : undefined,
          avatar_url: parsed.userProfile.avatar_url || null,
          avatar_path: parsed.userProfile.avatar_path || null,
        }
      : undefined;

  return {
    schemaVersion,
    isLegacyUnversioned,
    resources,
    collections,
    userProfile,
    skippedDuplicateCount,
    skippedInvalidCount,
  };
}

