/**
 * DevVault — Server-Only Supabase Administrator Client
 *
 * Uses SUPABASE_SERVICE_ROLE_KEY exclusively on the server with session
 * persistence and token auto-refresh disabled. Never import this module in
 * client components or expose its credentials in responses or logs.
 */

import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { type Database } from "./types";

function isPlaceholderValue(value: string, placeholder: string): boolean {
  return value.includes(placeholder);
}

export function isAdminSupabaseConfigured(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (typeof window !== "undefined") {
    return false;
  }

  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim() || "";
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim() || "";

  if (!url || !serviceRoleKey) {
    return false;
  }

  if (
    isPlaceholderValue(url, "your-project-ref") ||
    isPlaceholderValue(serviceRoleKey, "your-service-role-key")
  ) {
    return false;
  }

  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function createAdminSupabase(
  env: NodeJS.ProcessEnv = process.env
): SupabaseClient<Database> | null {
  if (typeof window !== "undefined") {
    throw new Error("createAdminSupabase must only be called on the server.");
  }

  if (!isAdminSupabaseConfigured(env)) {
    return null;
  }

  const url = env.NEXT_PUBLIC_SUPABASE_URL!.trim();
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY!.trim();

  return createClient<Database>(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
