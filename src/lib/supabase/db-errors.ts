/**
 * DevVault Database Error Classification & Persistence Helpers (Phase 08 WS1)
 *
 * Classifies PostgREST / PostgreSQL / network failures cleanly without
 * blindly marking unknown or permanent schema/auth failures as retryable.
 */

export type DbErrorCategory =
  | "transient"
  | "retryable_server"
  | "auth"
  | "authorization"
  | "validation"
  | "duplicate"
  | "permanent_constraint"
  | "rpc_missing"
  | "unknown";

export interface ClassifiedDbError {
  category: DbErrorCategory;
  retryable: boolean;
  code: string;
  message: string;
}

export class RemotePersistenceError extends Error {
  readonly category: DbErrorCategory;
  readonly retryable: boolean;
  readonly code: string;
  readonly operation?: string;
  readonly originalError?: unknown;

  constructor(
    message: string,
    options: {
      category: DbErrorCategory;
      retryable: boolean;
      code: string;
      operation?: string;
      originalError?: unknown;
    }
  ) {
    super(message);
    this.name = "RemotePersistenceError";
    this.category = options.category;
    this.retryable = options.retryable;
    this.code = options.code;
    this.operation = options.operation;
    this.originalError = options.originalError;
  }
}

/**
 * Classifies an error from Supabase, PostgREST, or browser fetch into an explicit taxonomy.
 * Unknown errors default strictly to retryable: false so bad payloads never spin forever.
 */
export function classifyDbError(err: unknown): ClassifiedDbError {
  if (!err) {
    return {
      category: "unknown",
      retryable: false,
      code: "",
      message: "Unknown persistence error",
    };
  }

  if (err instanceof RemotePersistenceError) {
    return {
      category: err.category,
      retryable: err.retryable,
      code: err.code,
      message: err.message,
    };
  }

  const anyErr = err as { code?: unknown; status?: unknown; message?: unknown; name?: unknown; details?: unknown };
  const rawMessage =
    typeof anyErr.message === "string" && anyErr.message.trim().length > 0
      ? anyErr.message.trim()
      : typeof err === "string"
      ? err
      : "Database operation failed";
  const msg = rawMessage.toLowerCase();
  const code = String(anyErr.code ?? anyErr.status ?? "").trim().toUpperCase();
  const name = String(anyErr.name ?? "").toLowerCase();

  // 1. Missing RPC function (schema mismatch / PGRST202)
  if (
    code === "PGRST202" ||
    (msg.includes("could not find the function") && msg.includes("create_resource_atomic"))
  ) {
    return {
      category: "rpc_missing",
      retryable: false,
      code: code || "PGRST202",
      message: rawMessage,
    };
  }

  // 2. Authentication / expired JWT / missing session
  if (
    code === "28000" ||
    code === "401" ||
    code === "PGRST301" ||
    msg.includes("auth.uid() is null") ||
    msg.includes("authentication required") ||
    msg.includes("jwt expired") ||
    msg.includes("invalid jwt") ||
    msg.includes("invalid claim") ||
    msg.includes("session expired") ||
    msg.includes("not authenticated") ||
    msg.includes("refresh_token_not_found")
  ) {
    return {
      category: "auth",
      retryable: false,
      code: code || "28000",
      message: rawMessage,
    };
  }

  // 3. Authorization / RLS denial
  if (
    code === "42501" ||
    code === "403" ||
    msg.includes("row-level security") ||
    msg.includes("permission denied") ||
    msg.includes("already belongs to another user") ||
    msg.includes("unauthorized") ||
    msg.includes("forbidden")
  ) {
    return {
      category: "authorization",
      retryable: false,
      code: code || "42501",
      message: rawMessage,
    };
  }

  // 4. Unique constraint / duplicate identity
  if (code === "23505" || msg.includes("duplicate key")) {
    return {
      category: "duplicate",
      retryable: false,
      code: "23505",
      message: rawMessage,
    };
  }

  // 5. Validation / malformed input / check constraint
  if (
    code === "23502" ||
    code === "23514" ||
    code === "22P02" ||
    code === "22001" ||
    code === "22003" ||
    code === "PGRST102" ||
    code === "PGRST204" ||
    code === "400" ||
    code === "422" ||
    msg.includes("violates check constraint") ||
    msg.includes("violates not-null constraint") ||
    msg.includes("null value in column") ||
    msg.includes("invalid input syntax") ||
    msg.includes("cannot be empty")
  ) {
    return {
      category: "validation",
      retryable: false,
      code: code || "23514",
      message: rawMessage,
    };
  }

  // 6. Permanent relational constraint (FK, restrict, etc.)
  if (
    code === "23503" ||
    code === "23000" ||
    code === "23001" ||
    code === "23504" ||
    msg.includes("violates foreign key constraint")
  ) {
    return {
      category: "permanent_constraint",
      retryable: false,
      code: code || "23503",
      message: rawMessage,
    };
  }

  // 7. Retryable server / gateway / rate-limit errors
  if (
    code === "429" ||
    code === "500" ||
    code === "502" ||
    code === "503" ||
    code === "504" ||
    code === "520" ||
    code === "522" ||
    code === "524" ||
    code === "40001" ||
    code === "40P01" ||
    code === "53300" ||
    code === "57P03" ||
    code === "PGRST000" ||
    msg.includes("503") ||
    msg.includes("502") ||
    msg.includes("504") ||
    msg.includes("service unavailable") ||
    msg.includes("bad gateway") ||
    msg.includes("gateway timeout") ||
    msg.includes("too many requests")
  ) {
    return {
      category: "retryable_server",
      retryable: true,
      code: code || "503",
      message: rawMessage,
    };
  }

  // 8. Transient network / connectivity failures
  if (
    name === "aborterror" ||
    msg.includes("failed to fetch") ||
    msg.includes("fetch failed") ||
    msg.includes("networkerror") ||
    msg.includes("network error") ||
    msg.includes("network request failed") ||
    msg.includes("network") ||
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("econnrefused") ||
    msg.includes("econnreset") ||
    msg.includes("etimedout") ||
    msg.includes("enotfound") ||
    msg.includes("err_network")
  ) {
    return {
      category: "transient",
      retryable: true,
      code: code || "NETWORK_ERROR",
      message: rawMessage,
    };
  }

  // 9. Unknown errors are strictly non-retryable
  return {
    category: "unknown",
    retryable: false,
    code,
    message: rawMessage,
  };
}

/**
 * Wraps any error into a RemotePersistenceError preserving category and retryability.
 */
export function toRemotePersistenceError(
  err: unknown,
  operation?: string
): RemotePersistenceError {
  if (err instanceof RemotePersistenceError) {
    return err;
  }
  const classified = classifyDbError(err);
  return new RemotePersistenceError(classified.message, {
    category: classified.category,
    retryable: classified.retryable,
    code: classified.code,
    operation,
    originalError: err,
  });
}

/**
 * Normalizes the resource payload returned by create_resource_atomic.
 * Handles both the canonical flat object AND legacy pre-migration
 * double-wrapped {"row_to_json": {...}} duplicate responses.
 */
export function unwrapAtomicRpcResource<T extends Record<string, any>>(
  rawResource: unknown
): T | null {
  if (!rawResource || typeof rawResource !== "object") {
    return null;
  }
  const candidate = rawResource as Record<string, any>;
  if (!candidate.id && candidate.row_to_json && typeof candidate.row_to_json === "object") {
    return candidate.row_to_json as T;
  }
  return candidate as T;
}

/**
 * Resolves or inserts a canonical tag ID case-insensitively (`uq_tags_user_lower_name`).
 * If a concurrent insert wins between lookup and insert (`23505`), recovers by
 * re-querying the canonical tag row cleanly rather than failing or duplicating.
 */
export async function resolveOrCreateCanonicalTagId(
  supabase: any,
  userId: string,
  rawName: string
): Promise<string | null> {
  const cleanName = rawName.trim();
  if (!supabase || !userId || !cleanName) return null;

  const lookupCanonical = async () => {
    const { data, error } = await supabase
      .from("tags")
      .select("id")
      .eq("user_id", userId)
      .ilike("name", cleanName)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(1);
    return { id: (Array.isArray(data) && data[0]?.id) || null, error };
  };

  const initial = await lookupCanonical();
  if (initial.error) {
    throw toRemotePersistenceError(initial.error, "createTag:lookup");
  }
  if (initial.id) {
    return initial.id;
  }

  const { data: inserted, error: insertError } = await supabase
    .from("tags")
    .insert({ user_id: userId, name: cleanName })
    .select("id")
    .single();

  if (!insertError) {
    return inserted?.id || null;
  }

  const classified = classifyDbError(insertError);
  if (classified.category === "duplicate") {
    const recovered = await lookupCanonical();
    if (recovered.error) {
      throw toRemotePersistenceError(recovered.error, "createTag:recovery");
    }
    if (recovered.id) {
      return recovered.id;
    }
  }

  throw toRemotePersistenceError(insertError, "createTag:insert");
}

