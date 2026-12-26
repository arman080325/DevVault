import { type FigmaResource } from "@/data/figmaResources";
import { type User } from "@supabase/supabase-js";

const DAY = 24 * 60 * 60 * 1000;
const key = (userId: string) => `devvault-welcomed:${userId}`;

/** True when the authenticated account already carries a valid `welcomed_at` ISO timestamp. */
export function hasWelcomedAt(
  user: Pick<User, "user_metadata"> | null | undefined,
): boolean {
  const welcomedAt = user?.user_metadata?.welcomed_at;
  return typeof welcomedAt === "string" && !Number.isNaN(Date.parse(welcomedAt));
}

export function buildWelcomedUserMetadata(
  existing: Record<string, unknown> | null | undefined,
  timestamp: string = new Date().toISOString(),
): Record<string, unknown> {
  return {
    ...(existing ?? {}),
    welcomed_at: timestamp,
  };
}

/** True once for an account made in the last day, however it was made. */
export function needsWelcome(
  user: Pick<User, "id" | "created_at" | "user_metadata"> | null | undefined,
): boolean {
  if (!user) return false;
  if (hasWelcomedAt(user)) return false;
  const age = Date.now() - Date.parse(user.created_at);
  if (!(age < DAY)) return false;
  try {
    return localStorage.getItem(key(user.id)) === null;
  } catch {
    return false; // Without storage it would come back on every visit
  }
}

export function markWelcomed(userId: string): void {
  try {
    localStorage.setItem(key(userId), new Date().toISOString());
  } catch {
    // needsWelcome is already false when storage is blocked
  }
}

export function firstNameOf(name: string | null | undefined): string {
  return name?.trim().split(/\s+/)[0] ?? "";
}

/** Accepts "github.com/vercel/next.js" as well as a full address. */
export function parseLink(input: string): URL | null {
  const text = input.trim();
  if (!text || /\s/.test(text)) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    return url.hostname.includes(".") ? url : null;
  } catch {
    return null;
  }
}

type Kind = FigmaResource["kind"];

export function linkKind(url: URL): Kind {
  const host = url.hostname.replace(/^www\./, "");
  if (host === "github.com") return "github";
  if (host === "youtu.be" || host.endsWith("youtube.com")) return "video";
  if (host.endsWith("instagram.com")) return "instagram";
  if (host === "react.dev" || host.startsWith("docs.")) return "docs";
  if (host === "motion.dev") return "motion";
  return "article";
}

export type FirstLinkSaveStatus =
  | "cloud_saved"
  | "durably_queued"
  | "memory_only"
  | "aborted"
  | "failed";

export interface FirstLinkSaveResult {
  status: FirstLinkSaveStatus;
  message?: string;
}

const SOURCES: Partial<Record<Kind, string>> = { github: "GitHub", video: "YouTube", instagram: "Instagram" };

/** Reads the page's title and picture where it can, and still works where it can't. */
export async function describeLink(
  url: URL,
  accessToken: string | undefined,
): Promise<Partial<FigmaResource>> {
  const domain = url.hostname.replace(/^www\./, "");
  const kind = linkKind(url);
  let decodedPathname = url.pathname;
  try {
    decodedPathname = decodeURIComponent(url.pathname);
  } catch {
    decodedPathname = url.pathname;
  }
  const path = decodedPathname.split("/").filter(Boolean);
  let title = kind === "github" ? path.slice(0, 2).join("/") : (path.at(-1) ?? "").replace(/[-_]+/g, " ");
  let description = "";
  let imageUrl: string | undefined;

  try {
    const response = await fetch("/api/metadata/extract", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify({ url: url.href }),
      signal: AbortSignal.timeout(6000),
    });
    if (response.ok) {
      const { data } = (await response.json()) as {
        data?: { title?: string; description?: string; image?: string };
      };
      title = data?.title || title;
      description = data?.description || "";
      imageUrl = data?.image || undefined;
    }
  } catch {
    // Saving the link matters more than its preview
  }

  return {
    kind,
    url: url.href,
    domain,
    title: title || domain,
    description: description || `Saved from ${domain}`,
    source: SOURCES[kind] ?? domain.charAt(0).toUpperCase() + domain.slice(1),
    category: "General",
    status: "To explore",
    tags: ["First find"],
    imageUrl,
    saved: "Today",
    length: kind === "video" ? "15 min watch" : "8 min read",
  };
}
