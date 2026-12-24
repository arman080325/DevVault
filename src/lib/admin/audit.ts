/**
 * DevVault — Append-Only Admin Audit Logger (Server-Only)
 *
 * Writes immutable audit entries to `public.admin_audit_log`.
 * Never records secrets, credentials, tokens, or private vault content.
 */

import "server-only";
import { type SupabaseClient, type User } from "@supabase/supabase-js";
import { type Database, type Json } from "@/lib/supabase/types";
import { isMissingRelationError } from "@/lib/admin/queries";

export type AuditArea = Database["public"]["Tables"]["admin_audit_log"]["Row"]["area"];

export interface AuditInput {
  actor: User;
  area: AuditArea;
  action: string;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface AuditWriteResult {
  ok: boolean;
  code?: string;
  migrationPending?: boolean;
}

const REDACTED_KEYS = /password|secret|token|cookie|authorization|apikey|key|email/i;

function sanitizeAuditValue(value: unknown, depth: number): Json | undefined {
  if (value === null) return null;
  if (typeof value === "string") return value.slice(0, 240);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 10).map((item) => {
      if (item === null || typeof item === "number" || typeof item === "boolean") {
        return item;
      }
      return typeof item === "string" ? item.slice(0, 80) : String(item).slice(0, 80);
    });
  }
  if (typeof value === "object" && depth < 2) {
    const nested: Record<string, Json | undefined> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 16)) {
      if (REDACTED_KEYS.test(k)) {
        nested[k] = "[redacted]";
        continue;
      }
      const clean = sanitizeAuditValue(v, depth + 1);
      if (clean !== undefined) nested[k] = clean;
    }
    return nested as Json;
  }
  return undefined;
}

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
    const sanitized = sanitizeAuditValue(v, 0);
    if (sanitized !== undefined) {
      clean[k] = sanitized;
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
  const emailLocal = actor.email ? actor.email.split("@")[0].trim() : "";
  if (emailLocal) return emailLocal.slice(0, 120);
  const fallback = actor.id.trim().slice(0, 8);
  return fallback || "admin";
}

export async function recordAuditLog(
  adminSupabase: SupabaseClient<Database>,
  input: AuditInput
): Promise<AuditWriteResult> {
  const actorName = getActorDisplayName(input.actor);
  const action = input.action.trim().slice(0, 240) || "admin_action";
  const targetId = input.targetId ? input.targetId.trim().slice(0, 128) || null : null;

  try {
    const { error } = await adminSupabase.from("admin_audit_log").insert({
      actor_id: input.actor.id,
      actor_name: actorName,
      area: input.area,
      action,
      target_id: targetId,
      metadata: sanitizeAuditMetadata(input.metadata),
    });
    if (error) {
      const code = error.code || "AUDIT_WRITE_FAILED";
      const migrationPending = isMissingRelationError(error);
      // Non-fatal fallback warning; never leak internal SQL details or secrets.
      console.warn("[admin-audit] Failed to persist audit entry:", code);
      return { ok: false, code, migrationPending };
    }
    return { ok: true };
  } catch {
    console.warn("[admin-audit] Unexpected error persisting audit entry.");
    return { ok: false, code: "AUDIT_WRITE_EXCEPTION" };
  }
}
