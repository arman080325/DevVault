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

/** Ends the reset and tells the other open tabs, so their forms can't change the password again */
export function finishPasswordReset(userId: string): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(PENDING_RESET_KEY, JSON.stringify({ userId, done: true }));
    localStorage.removeItem(PENDING_RESET_KEY);
  } catch {
    // Ignore restricted storage
  }
}

/** Runs when another tab finishes a reset. Returns a function that stops listening. */
export function onPasswordResetFinished(callback: (userId: string) => void): () => void {
  const listener = (event: StorageEvent) => {
    if (event.key !== PENDING_RESET_KEY || !event.newValue) return;
    try {
      const { userId, done } = JSON.parse(event.newValue) as { userId?: string; done?: boolean };
      if (done && userId) callback(userId);
    } catch {
      // Not something this app wrote
    }
  };
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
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
