/**
 * DevVault — Admin Console Validation Schemas & CSV Safety Helpers
 */

import { z } from "zod";
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_SEVERITIES,
} from "@/lib/beta/feedback-validation";

export const ADMIN_FEEDBACK_STATUSES = [
  "new",
  "triaged",
  "in_progress",
  "resolved",
  "wont_fix",
] as const;

export const ADMIN_TESTER_STATUSES = ["invited", "active", "revoked"] as const;

export const ADMIN_AUDIT_AREAS = [
  "feedback",
  "testers",
  "users",
  "access",
  "overview",
  "export",
  "system",
] as const;

export const RangeDaysSchema = z.union([
  z.literal(7),
  z.literal(30),
  z.literal(90),
]);

export const UuidSchema = z.string().uuid();

export const UpdateFeedbackSchema = z
  .object({
    updatedAt: z.string().min(1),
    status: z.enum(ADMIN_FEEDBACK_STATUSES).optional(),
    severity: z.enum(FEEDBACK_SEVERITIES).optional(),
    category: z.enum(FEEDBACK_CATEGORIES).optional(),
    adminNotes: z.string().max(4000).nullable().optional(),
    assigneeId: z.string().uuid().nullable().optional(),
    duplicateOf: z.string().uuid().nullable().optional(),
  })
  .strict();

export const CreateFeedbackReplySchema = z
  .object({
    body: z.string().trim().min(1).max(1000),
    idempotencyKey: z.string().uuid().optional().nullable(),
  })
  .strict();

export const CreateTesterSchema = z
  .object({
    email: z.string().trim().email().max(254),
    cohort: z.string().trim().max(64).optional().nullable(),
    notes: z.string().trim().max(500).optional().nullable(),
  })
  .strict();

export const UpdateTesterSchema = z
  .object({
    action: z.enum(["revoke", "restore", "update"]),
    cohort: z.string().trim().max(64).optional().nullable(),
    notes: z.string().trim().max(500).optional().nullable(),
  })
  .strict();

export const UpdateAdminRoleSchema = z
  .object({
    userId: z.string().uuid(),
    action: z.enum(["grant", "revoke"]),
  })
  .strict();

export function parseRangeDays(raw: string | null): 7 | 30 | 90 {
  if (raw === "7") return 7;
  if (raw === "90") return 90;
  return 30;
}

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) by prefixing cells
 * beginning with =, +, -, @, tab, or carriage return with a single quote.
 */
export function csvEscapeCell(value: unknown): string {
  let str = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  const escaped = str.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function toSafeCsv(
  headers: string[],
  rows: Array<Array<unknown>>
): string {
  const lines = [headers.map(csvEscapeCell).join(",")];
  for (const row of rows) {
    lines.push(row.map(csvEscapeCell).join(","));
  }
  return lines.join("\r\n");
}
