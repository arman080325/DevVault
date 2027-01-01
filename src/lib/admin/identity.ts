import { type SupabaseClient, type User } from "@supabase/supabase-js";
import { type Database } from "@/lib/supabase/types";

type Profile = Pick<
  Database["public"]["Tables"]["profiles"]["Row"],
  "full_name" | "avatar_url" | "avatar_path"
>;

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/**
 * The name and photo DevVault shows for this account. The profile comes first, because
 * Google keeps its own name on the sign-in. Same order as `resolveProfileDisplayName` on the main site.
 */
export async function getAdminIdentity(
  adminSupabase: SupabaseClient<Database>,
  user: User
): Promise<{ name: string; photo: string | null }> {
  let profile: Profile | null = null;
  try {
    const { data } = await adminSupabase
      .from("profiles")
      .select("full_name, avatar_url, avatar_path")
      .eq("id", user.id)
      .maybeSingle();
    profile = data;
  } catch {
    // The console still opens, with the sign-in details
  }

  const signIn = user.user_metadata ?? {};
  const handle = user.email?.split("@")[0] ?? "";
  const signInName = text(signIn.full_name) || text(signIn.name);
  const saved = text(profile?.full_name);
  // New profiles can hold the start of the email address instead of a name
  const name = saved && saved.toLowerCase() !== handle.toLowerCase() ? saved : signInName || saved;

  const path = text(profile?.avatar_path) || text(signIn.avatar_path);
  const photo =
    text(profile?.avatar_url) ||
    text(signIn.avatar_url) ||
    (path && adminSupabase.storage.from("avatars").getPublicUrl(path).data.publicUrl);

  return { name: name || handle || "Admin", photo: photo || null };
}
