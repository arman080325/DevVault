/**
 * DevVault — Append-Only Admin Audit Logger (Server-Only)
 *
 * Writes immutable audit entries to `public.admin_audit_log`.
 * Never records secrets, credentials, tokens, or private vault content.
 */

import "server-only";
import { type SupabaseClient, type User } from "@supabase/supabase-js";
import { type Database, type Json } from "@/lib/supabase/types";

export type AuditArea = Database["public"]["Tables"]["admin_audit_log"]["Row"]["area"];

export interface AuditInput {
  actor: User;
  area: AuditArea;
  action: string;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
}

const REDACTED_KEYS = /password|secret|token|cookie|authorization|apikey|key|email/i;

function sanitizeAuditMetadata(
  raw: Record<string, unknown> | undefined
): Json {
  if (!raw) return {};
  const clean: Record<string, Json | undefined> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (REDACTED_KEYS.test(k)) {
      clean[k] = "[redacted]";
      continue;
    }
    if (
      v === null ||
      typeof v === "string" ||
      typeof v === "number" ||
      typeof v === "boolean"
    ) {
      clean[k] = typeof v === "string" ? v.slice(0, 240) : v;
    } else if (Array.isArray(v)) {
      clean[k] = v.slice(0, 10).map((item) =>
        typeof item === "string" ? item.slice(0, 80) : String(item).slice(0, 80)
      );
    }
  }
  return clean as Json;
}

export function getActorDisplayName(actor: User): string {
  const metaName =
    typeof actor.user_metadata?.full_name === "string"
      ? actor.user_metadata.full_name.trim()
      : "";
  if (metaName) return metaName.slice(0, 120);
  if (actor.email) return actor.email.split("@")[0].slice(0, 120);
  return actor.id.slice(0, 8);
}

export async function recordAuditLog(
  adminSupabase: SupabaseClient<Database>,
  input: AuditInput
): Promise<void> {
  const { error } = await adminSupabase.from("admin_audit_log").insert({
    actor_id: input.actor.id,
    actor_name: getActorDisplayName(input.actor),
    area: input.area,
    action: input.action.slice(0, 240),
    target_id: input.targetId ? input.targetId.slice(0, 128) : null,
    metadata: sanitizeAuditMetadata(input.metadata),
  });
  if (error) {
    // Non-fatal fallback warning; never leak internal SQL details or secrets.
    console.warn("[admin-audit] Failed to persist audit entry:", error.code || "UNKNOWN");
  }
}

