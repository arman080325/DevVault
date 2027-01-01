import { REAUTH_WINDOW_MS } from "@/lib/account/confirmation";

/**
 * True when this very session began with Google or GitHub a moment ago. It only
 * reads the token, so the server must have checked the token before it asks.
 */
export function hasFreshProviderSignIn(
  accessToken: string | null | undefined,
  userId: string,
  now = Date.now(),
): boolean {
  try {
    const payload = (accessToken ?? "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0));
    const claims = JSON.parse(new TextDecoder().decode(bytes)) as { sub?: unknown; amr?: unknown };
    if (claims.sub !== userId || !Array.isArray(claims.amr)) return false;
    return claims.amr.some((entry: { method?: unknown; timestamp?: unknown }) => {
      if (entry?.method !== "oauth" || typeof entry.timestamp !== "number") return false;
      const age = now - entry.timestamp * 1000;
      return age > -60_000 && age <= REAUTH_WINDOW_MS;
    });
  } catch {
    return false;
  }
}
