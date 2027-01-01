/**
 * Remembers, in this tab only, that someone left for Google or GitHub to confirm
 * who they are before deleting their account.
 */
import { REAUTH_WINDOW_MS } from "@/lib/account/confirmation";

const KEY = "devvault-delete-account";

export function beginDeleteJourney(userId: string, now = Date.now()): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ userId, at: now }));
  } catch {
    // They can still open Settings themselves after they come back.
  }
}

export function clearDeleteJourney(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing to clear when storage is blocked.
  }
}

/** Reads and clears the note. "other" means they came back with a different account. */
export function takeDeleteJourney(userId: string, now = Date.now()): "same" | "other" | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    if (!raw) return null;
    const note = JSON.parse(raw) as { userId?: unknown; at?: unknown };
    if (typeof note.userId !== "string" || typeof note.at !== "number") return null;
    if (now < note.at || now - note.at > REAUTH_WINDOW_MS) return null;
    return note.userId === userId ? "same" : "other";
  } catch {
    return null;
  }
}
