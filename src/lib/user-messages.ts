import { classifyDbError } from "@/lib/supabase/db-errors";

export type ToastTone = "success" | "info" | "error";
export type ShowToast = (message: string, tone?: ToastTone) => void;

export type SyncStatus = "synced" | "local" | "syncing" | "error" | "offline";

/** What a signed-in person sees about their vault, in the sidebar and in Settings. */
export const SYNC_LABELS: Record<SyncStatus, string> = {
  synced: "All changes saved",
  syncing: "Saving changes…",
  offline: "You’re offline",
  error: "Couldn’t sync",
  local: "Some links not synced",
};

/** An error whose message was written for the person using DevVault, so it can be shown as it is. */
export class UserMessage extends Error {
  readonly name = "UserMessage";
}

/**
 * Turns any error into a sentence for the person using DevVault. Database, storage and
 * network details only go to the console. `action` completes "Couldn’t …".
 */
export function plainError(err: unknown, action: string): string {
  if (err instanceof UserMessage) return err.message;
  console.warn(`[DevVault] Couldn't ${action}:`, err);

  const { category } = classifyDbError(err);
  if (category === "auth") return `Your session has ended. Sign in again to ${action}.`;
  if (category === "transient" || (typeof navigator !== "undefined" && navigator.onLine === false)) {
    return `Couldn’t ${action}. Check your connection and try again.`;
  }
  if (category === "retryable_server") {
    return `Couldn’t ${action} because DevVault is busy. Try again in a minute.`;
  }
  return `Couldn’t ${action}. Please try again.`;
}

/** A name to show for someone who may not have given one. */
export function profileLabel(profile?: { name?: string; email?: string } | null): string {
  return profile?.name?.trim() || profile?.email?.trim() || "Guest";
}
