/**
 * The link a person has just saved, kept for a few minutes so that
 * /how-it-works can replay the journey with it.
 *
 * It stays in sessionStorage: never in the address bar, never sent anywhere.
 */
export interface ReplayLink {
  title: string;
  domain: string;
  kind: "github" | "video" | "instagram" | "article";
  tags: string[];
}

const LINK_KEY = "devvault-replay-link";
const HINT_COUNT_KEY = "devvault-replay-hint-count";
const LINK_LIFETIME_MS = 15 * 60 * 1000;
const MAX_HINTS = 3;

export const EXAMPLE_LINK: ReplayLink = {
  title: "vercel/next.js",
  domain: "github.com",
  kind: "github",
  tags: ["react", "web"],
};

interface SavedResourceLike {
  title?: string;
  domain?: string;
  kind?: string;
  tags?: string[];
}

function clip(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function toKind(value: unknown): ReplayLink["kind"] {
  return value === "github" || value === "video" || value === "instagram" ? value : "article";
}

export function rememberReplayLink(resource: SavedResourceLike): void {
  const title = clip(resource.title, 60);
  if (!title) return;
  const link: ReplayLink = {
    title,
    domain: clip(resource.domain, 40),
    kind: toKind(resource.kind),
    tags: (resource.tags ?? [])
      .map((tag) => clip(tag, 18))
      .filter(Boolean)
      .slice(0, 2),
  };
  try {
    sessionStorage.setItem(LINK_KEY, JSON.stringify({ link, expiresAt: Date.now() + LINK_LIFETIME_MS }));
  } catch {
    // Storage can be blocked. The page then shows its example link.
  }
}

export function readReplayLink(): ReplayLink | null {
  try {
    const raw = sessionStorage.getItem(LINK_KEY);
    if (!raw) return null;
    const stored = JSON.parse(raw) as { link?: Partial<ReplayLink>; expiresAt?: number };
    const title = clip(stored.link?.title, 60);
    if (!title || typeof stored.expiresAt !== "number" || stored.expiresAt < Date.now()) {
      sessionStorage.removeItem(LINK_KEY);
      return null;
    }
    return {
      title,
      domain: clip(stored.link?.domain, 40),
      kind: toKind(stored.link?.kind),
      tags: Array.isArray(stored.link?.tags)
        ? stored.link.tags
            .map((tag) => clip(tag, 18))
            .filter(Boolean)
            .slice(0, 2)
        : [],
    };
  } catch {
    return null;
  }
}

export function forgetReplayLink(): void {
  try {
    sessionStorage.removeItem(LINK_KEY);
  } catch {
    // Nothing to clear when storage is blocked.
  }
}

/** True for the first few saves only, so the hint never becomes noise. */
export function shouldOfferReplay(): boolean {
  try {
    return Number(localStorage.getItem(HINT_COUNT_KEY) ?? 0) < MAX_HINTS;
  } catch {
    return false;
  }
}

export function countReplayHint(): void {
  try {
    localStorage.setItem(HINT_COUNT_KEY, String(Number(localStorage.getItem(HINT_COUNT_KEY) ?? 0) + 1));
  } catch {
    // Without storage the hint is not offered at all.
  }
}

export function stopReplayHints(): void {
  try {
    localStorage.setItem(HINT_COUNT_KEY, String(MAX_HINTS));
  } catch {
    // See above.
  }
}
