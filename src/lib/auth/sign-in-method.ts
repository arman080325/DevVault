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

export function beginProviderJourney(provider: AuthProvider): void {
  try {
    sessionStorage.setItem(JOURNEY_KEY, provider);
  } catch {
    // Sign-in still works. Only the tailored message on return is lost.
  }
}

/** Reads and clears the flag. `answered` is false when someone simply pressed Back. */
export function takeProviderReturn(): { provider: AuthProvider; answered: boolean } | null {
  try {
    const provider = sessionStorage.getItem(JOURNEY_KEY);
    sessionStorage.removeItem(JOURNEY_KEY);
    if (!isProvider(provider)) return null;
    const answer = `${window.location.search}&${window.location.hash.replace(/^#/, "")}`;
    return { provider, answered: /[?&](code|error|access_token)=/.test(answer) };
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
