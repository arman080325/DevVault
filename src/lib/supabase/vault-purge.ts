import {
  classifyDbError,
  RemotePersistenceError,
} from "./db-errors";

export const VAULT_CLOUD_TABLES = [
  "resources",
  "collections",
  "saved_searches",
  "tags",
  "activity_events",
] as const;

export type VaultCloudTable = (typeof VAULT_CLOUD_TABLES)[number];

export interface VaultPurgeFailure {
  table: VaultCloudTable;
  message: string;
  code: string;
  originalError: unknown;
}

/**
 * Deletes all user-owned remote vault tables via PostgREST while enforcing user_id
 * scoping, inspecting every PostgREST `{ error }` response, and clearly reporting
 * partial deletions without swallowing errors.
 */
export async function purgeRemoteVaultTables(
  supabase: any,
  userId: string
): Promise<{ deletedTables: VaultCloudTable[] }> {
  // One after another: several of these also clear the same link tables, and
  // doing that at the same moment can make the database refuse one of them.
  const settled: PromiseSettledResult<VaultCloudTable>[] = [];
  for (const table of VAULT_CLOUD_TABLES) {
    try {
      const response = await supabase
        .from(table)
        .delete()
        .eq("user_id", userId);
      if (response?.error) {
        throw response.error;
      }
      settled.push({ status: "fulfilled", value: table });
    } catch (reason) {
      settled.push({ status: "rejected", reason });
    }
  }

  const deletedTables: VaultCloudTable[] = [];
  const failures: VaultPurgeFailure[] = [];

  settled.forEach((entry, idx) => {
    const table = VAULT_CLOUD_TABLES[idx];
    if (entry.status === "fulfilled") {
      deletedTables.push(table);
    } else {
      const classified = classifyDbError(entry.reason);
      failures.push({
        table,
        message: classified.message,
        code: classified.code,
        originalError: entry.reason,
      });
    }
  });

  if (failures.length > 0) {
    const primary = classifyDbError(failures[0].originalError);
    const failedSummary = failures
      .map((f) => `${f.table} (${f.message})`)
      .join("; ");

    const message =
      deletedTables.length > 0
        ? `Partial cloud vault deletion: cleared [${deletedTables.join(", ")}], but failed on [${failedSummary}]. Local vault data was preserved; retry Delete vault to complete purge.`
        : `Cloud vault deletion failed on [${failedSummary}]. Local vault data was preserved.`;

    throw new RemotePersistenceError(message, {
      category: primary.category,
      retryable: primary.retryable,
      code: primary.code,
      operation: "clearVault",
      originalError: failures,
    });
  }

  return { deletedTables };
}

/**
 * Coordinates Clear Vault strictly: for authenticated users, all required remote
 * tables must be purged before any local React state, partitionedStorage, or
 * offline queue data is removed.
 */
export async function executeClearVault(options: {
  userId: string | null;
  supabase: any | null;
  isOnline?: boolean;
  onClearLocal: () => void | Promise<void>;
}): Promise<void> {
  const { userId, supabase, isOnline = true, onClearLocal } = options;

  if (userId) {
    if (!isOnline) {
      throw new RemotePersistenceError(
        "Cannot clear cloud vault while offline. Local vault data was preserved.",
        {
          category: "transient",
          retryable: true,
          code: "OFFLINE",
          operation: "clearVault",
        }
      );
    }
    if (!supabase) {
      throw new RemotePersistenceError(
        "Cloud client unavailable; cannot verify remote vault deletion. Local vault data was preserved.",
        {
          category: "unknown",
          retryable: false,
          code: "SUPABASE_UNAVAILABLE",
          operation: "clearVault",
        }
      );
    }

    await purgeRemoteVaultTables(supabase, userId);
  }

  await onClearLocal();
}

