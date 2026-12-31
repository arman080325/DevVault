/**
 * DevVault — Link Lookup Counts (server only)
 *
 * Stores what happened to a lookup, never which link it was or who asked.
 */

import "server-only";
import { after } from "next/server";
import { metadataCache } from "./metadata-cache";
import { metadataExtractor } from "./extractor";
import { MetadataError } from "./errors";
import type { NormalizedMetadata } from "./types";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { Database } from "@/lib/supabase/types";

export type LookupEvent = Database["public"]["Tables"]["metadata_events"]["Insert"];
export type LookupProvider = NonNullable<LookupEvent["provider"]>;

/** Which reader handles this link. Null when it is not a link the app would open. */
export function lookupProvider(url: string): LookupProvider | null {
  try {
    const parsed = new URL(url);
    const name = metadataExtractor
      .getRegisteredProviders()
      .find((id) => metadataExtractor.getProvider(id)?.supports(parsed));
    return (name as LookupProvider | undefined) ?? null;
  } catch {
    return null;
  }
}

export function isCachedLookup(url: string): boolean {
  try {
    return metadataCache.has(url);
  } catch {
    return false;
  }
}

export function lookupOutcome(metadata: NormalizedMetadata): "found" | "empty" {
  return metadata.extractionStatus === "success" || metadata.extractionStatus === "partial"
    ? "found"
    : "empty";
}

/** Null when nothing should be counted: the person closed the dialog before it finished. */
export function failedLookup(
  error: unknown
): { outcome: "refused" | "failed"; errorCode: string } | null {
  const code = error instanceof MetadataError ? error.code : "INTERNAL_ERROR";
  if (code === "CANCELLED") return null;
  return {
    outcome: code === "INVALID_URL" || code === "SSRF_DETECTED" ? "refused" : "failed",
    errorCode: code,
  };
}

const LIMITED_EVERY_MS = 60_000;
const MAX_TRACKED_USERS = 1000;
const lastLimited = new Map<string, number>();

/** One event per person per minute, so a client that keeps retrying cannot fill the table. */
export function shouldCountRateLimit(userId: string, now = Date.now()): boolean {
  const last = lastLimited.get(userId);
  if (last !== undefined && now - last < LIMITED_EVERY_MS) return false;
  if (lastLimited.size >= MAX_TRACKED_USERS) lastLimited.clear();
  lastLimited.set(userId, now);
  return true;
}

async function insertLookup(event: LookupEvent): Promise<void> {
  try {
    await createAdminSupabase()?.from("metadata_events").insert(event);
  } catch {
    // Counting never affects the lookup itself.
  }
}

/** Saves the count after the answer has gone out, so nobody waits for it. */
export function recordLookup(event: LookupEvent): void {
  try {
    after(() => insertLookup(event));
  } catch {
    // Called outside a request, as in a script: there is nothing to count.
  }
}
