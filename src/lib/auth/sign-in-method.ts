/**
 * Small, non-sensitive notes about how someone signs in.
 *
 * - The provider journey flag lives in sessionStorage and tells the page that a
 *   return from GitHub or Google is a sign-in, not a password recovery link.
 * - The last method lives in localStorage and only powers the "Last used" label.
 */
export type AuthProvider = "github" | "google";
export type SignInMethod = AuthProvider | "email";

export const PROVIDER_NAMES: Record<AuthProvider, string> = { github: "GitHub", google: "Google" };

const JOURNEY_KEY = "devvault-auth-provider";
const METHOD_KEY = "devvault-auth-last-method";

function isProvider(value: unknown): value is AuthProvider {
  return value === "github" || value === "google";
}

export const PROVIDER_JOURNEY_TTL_MS = 15 * 60 * 1000;

interface ProviderJourneyRecord {
  provider: AuthProvider;
  startedAt: number;
  hadSession?: boolean;
}

export interface ProviderReturnState {
  provider: AuthProvider;
  answered: boolean;
  hasError: boolean;
  hasSuccessToken: boolean;
  hadSession: boolean;
}

export function beginProviderJourney(
  provider: AuthProvider,
  options?: { hadSession?: boolean; now?: number }
): void {
  try {
    const record: ProviderJourneyRecord = {
      provider,
      startedAt: options?.now ?? Date.now(),
      hadSession: Boolean(options?.hadSession),
    };
    sessionStorage.setItem(JOURNEY_KEY, JSON.stringify(record));
  } catch {
    // Sign-in still works. Only the tailored message on return is lost.
  }
}

/** Reads and clears the flag. Returns null if missing, malformed, or expired beyond TTL. */
export function takeProviderReturn(now = Date.now()): ProviderReturnState | null {
  try {
    const raw = sessionStorage.getItem(JOURNEY_KEY);
    sessionStorage.removeItem(JOURNEY_KEY);
    if (!raw) return null;

    let provider: unknown = null;
    let startedAt: unknown = null;
    let hadSession = false;

    if (raw.startsWith("{")) {
      const parsed = JSON.parse(raw) as Partial<ProviderJourneyRecord>;
      provider = parsed.provider;
      startedAt = parsed.startedAt;
      hadSession = Boolean(parsed.hadSession);
    }

    if (!isProvider(provider) || typeof startedAt !== "number" || !Number.isFinite(startedAt)) {
      return null;
    }

    if (now < startedAt || now - startedAt > PROVIDER_JOURNEY_TTL_MS) {
      return null;
    }

    const answer = `${window.location.search}&${window.location.hash.replace(/^#/, "")}`;
    const hasError = /[?&]error=/.test(answer);
    const hasSuccessToken = !hasError && /[?&](code|access_token)=/.test(answer);
    const answered = hasError || hasSuccessToken;
    return { provider, answered, hasError, hasSuccessToken, hadSession };
  } catch {
    return null;
  }
}

export function clearProviderJourney(): void {
  try {
    sessionStorage.removeItem(JOURNEY_KEY);
  } catch {
    // Nothing to clear when storage is blocked.
  }
}

export function rememberSignInMethod(method: SignInMethod): void {
  try {
    localStorage.setItem(METHOD_KEY, method);
  } catch {
    // The label is a convenience only.
  }
}

export function lastSignInMethod(): SignInMethod | null {
  try {
    const method = localStorage.getItem(METHOD_KEY);
    return method === "email" || isProvider(method) ? method : null;
  } catch {
    return null;
  }
}
