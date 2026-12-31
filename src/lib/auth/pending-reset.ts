const PENDING_RESET_KEY = "devvault-password-reset-pending";
const PENDING_RESET_MS = 60 * 60 * 1000;

/**
 * Remembers for an hour that someone opened a reset link but hasn't chosen a new password yet.
 * Reloading (or switching a phone to the desktop site) then returns them to it. All tabs share
 * it, because Supabase announces a reset to every open tab and finishing in one ends it for all.
 */
export function setPasswordResetPending(userId: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (userId) {
      localStorage.setItem(PENDING_RESET_KEY, JSON.stringify({ userId, at: Date.now() }));
    } else {
      localStorage.removeItem(PENDING_RESET_KEY);
    }
  } catch {
    // Ignore restricted storage
  }
}

export function isPasswordResetPending(userId: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    const pending = JSON.parse(localStorage.getItem(PENDING_RESET_KEY) ?? "null") as {
      userId?: string;
      at?: number;
    } | null;
    const age = Date.now() - (pending?.at ?? 0);
    return pending?.userId === userId && age >= 0 && age < PENDING_RESET_MS;
  } catch {
    return false;
  }
}
