/** What people type before something is deleted for good. Shared by the form and the server. */
export const DELETE_VAULT_PHRASE = "delete my vault";
export const DELETE_ACCOUNT_PHRASE = "delete my account";

/** How long a fresh Google or GitHub sign-in counts as proof. */
export const REAUTH_WINDOW_MS = 10 * 60 * 1000;

export function matchesPhrase(typed: string, phrase: string): boolean {
  return typed.trim().replace(/\s+/g, " ").toLowerCase() === phrase;
}
