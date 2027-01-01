/**
 * DevVault — Beta Feedback Input & Attachment Binary Validation
 *
 * Strictly validates feedback payloads, rejects forged administrative/ownership
 * fields, sanitizes diagnostic context to prevent PII/secret leakage, and
 * verifies image magic bytes (JPEG, PNG, WebP).
 */

import { z } from "zod";
import { cleanCustomCategory, FEEDBACK_CATEGORIES, MAX_CUSTOM_CATEGORY } from "@/lib/beta/feedback-categories";
import { redactSensitiveString } from "@/lib/observability/redaction";

export const MAX_FEEDBACK_ATTACHMENTS = 3;
export const MAX_FEEDBACK_ATTACHMENT_SIZE = 4 * 1024 * 1024; // 4 MiB

export { FEEDBACK_CATEGORIES };

export const FEEDBACK_SEVERITIES = [
  "low",
  "medium",
  "high",
  "critical",
] as const;

export const FEEDBACK_SYNC_STATUSES = [
  "synced",
  "local",
  "syncing",
  "error",
  "offline",
] as const;

export const ALLOWED_ATTACHMENT_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export type AllowedAttachmentMime = (typeof ALLOWED_ATTACHMENT_MIME_TYPES)[number];

const requiredMessage = (message: string) => (issue: { input?: unknown }) =>
  issue.input === undefined ? message : undefined;

const FeedbackDiagnosticsSchema = z
  .object({
    appVersion: z.string().trim().max(64).optional(),
    routeContext: z
      .string()
      .trim()
      .max(2048)
      .refine(
        (val) => val.length === 0 || sanitizeRouteContext(val) !== null,
        "Route context must be a safe relative route or HTTP/HTTPS URL."
      )
      .optional(),
    viewport: z
      .string()
      .trim()
      .regex(/^\d{1,5}x\d{1,5}$/, "Viewport must be formatted as WIDTHxHEIGHT.")
      .optional(),
    browserInfo: z.string().trim().max(240).optional(),
    isOnline: z.boolean().optional(),
    syncStatus: z.enum(FEEDBACK_SYNC_STATUSES).optional(),
  })
  .strict();

export const CreateFeedbackSchema = z
  .object({
    title: z
      .string({ error: requiredMessage("Title is required.") })
      .trim()
      .min(3, "Title must be at least 3 characters.")
      .max(160, "Title must be 160 characters or fewer."),
    description: z
      .string({ error: requiredMessage("Description is required.") })
      .trim()
      .min(10, "Description must be at least 10 characters.")
      .max(4000, "Description must be 4000 characters or fewer."),
    category: z.enum(FEEDBACK_CATEGORIES, {
      error: requiredMessage("Category is required."),
    }),
    customCategory: z
      .string()
      .max(200)
      .transform(cleanCustomCategory)
      .refine(
        (name) => name.length >= 2 && name.length <= MAX_CUSTOM_CATEGORY,
        `Your own category must be 2 to ${MAX_CUSTOM_CATEGORY} characters.`
      )
      .optional(),
    severity: z.enum(FEEDBACK_SEVERITIES).default("medium"),
    idempotencyKey: z.guid("Invalid idempotency key.").optional(),
    diagnostics: FeedbackDiagnosticsSchema.optional(),
  })
  .strict()
  .refine((input) => !input.customCategory || input.category === "other", {
    message: "Choose one category.",
    path: ["customCategory"],
  });

export type CreateFeedbackInput = z.infer<typeof CreateFeedbackSchema>;

export const UUID_SCHEMA = z.guid();

const SAFE_ROUTE_PATTERN = /^[a-zA-Z0-9/_-]+$/;

/**
 * Normalizes a route context string to a safe pathname or view identifier,
 * stripping protocol/host, query parameters, and fragments while rejecting
 * non-HTTP schemes, credentials, and encoded suspicious inputs.
 */
export function sanitizeRouteContext(raw: string | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n\t\0\\]/.test(trimmed)) return null;

  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    return null;
  }

  // Reject credential-bearing forms or suspicious non-HTTP scheme syntax
  if (trimmed.includes("@") || decoded.includes("@")) {
    return null;
  }

  let candidatePath: string;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.username || parsed.password) {
        return null;
      }
      candidatePath = parsed.pathname || "/";
    } catch {
      return null;
    }
  } else {
    // Reject any URI scheme (javascript:, data:, file:, etc.) or encoded colon
    if (trimmed.includes(":") || decoded.includes(":")) {
      return null;
    }
    candidatePath = trimmed.split(/[?#]/)[0]?.trim() || "";
  }

  if (
    !candidatePath ||
    candidatePath.length > 120 ||
    !SAFE_ROUTE_PATTERN.test(candidatePath)
  ) {
    return null;
  }

  return candidatePath;
}

export function sanitizeDiagnosticText(
  raw: string | undefined,
  maxLength: number
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return redactSensitiveString(trimmed).slice(0, maxLength);
}

/**
 * Sanitizes a user-supplied filename for metadata display only.
 * Never used as the Storage object path.
 */
export function sanitizeAttachmentFileName(rawName: string | undefined): string {
  const base = (rawName || "screenshot")
    .split(/[\\/]/)
    .pop()
    ?.replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 120);

  return base && base.length > 0 ? base : "screenshot";
}

/**
 * Inspects leading magic bytes of an image buffer to verify true format.
 * Rejects SVG, HTML, executables, and spoofed MIME types.
 */
export function detectImageMimeFromBytes(
  bytes: Uint8Array
): AllowedAttachmentMime | null {
  if (!bytes || bytes.byteLength < 12) {
    return null;
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  // WebP: "RIFF" (0..3) + "WEBP" (8..11)
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  return null;
}

export function extensionForMime(mime: AllowedAttachmentMime): string {
  switch (mime) {
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
  }
}

export type AttachmentBinaryValidationResult =
  | {
      ok: true;
      mimeType: AllowedAttachmentMime;
      sizeBytes: number;
      fileName: string;
    }
  | {
      ok: false;
      statusCode: 400 | 413;
      code:
        | "INVALID_ATTACHMENT"
        | "ATTACHMENT_TOO_LARGE"
        | "UNSUPPORTED_MEDIA_TYPE";
      message: string;
    };

export function validateAttachmentBinary(
  bytes: Uint8Array,
  declaredMime: string | null | undefined,
  rawFileName: string | undefined
): AttachmentBinaryValidationResult {
  if (!bytes || bytes.byteLength === 0) {
    return {
      ok: false,
      statusCode: 400,
      code: "INVALID_ATTACHMENT",
      message: "Attachment file is empty.",
    };
  }

  if (bytes.byteLength > MAX_FEEDBACK_ATTACHMENT_SIZE) {
    return {
      ok: false,
      statusCode: 413,
      code: "ATTACHMENT_TOO_LARGE",
      message: "Attachment exceeds the maximum allowed size of 4 MB.",
    };
  }

  const normalizedDeclared = (declaredMime || "").trim().toLowerCase();
  if (
    !ALLOWED_ATTACHMENT_MIME_TYPES.includes(
      normalizedDeclared as AllowedAttachmentMime
    )
  ) {
    return {
      ok: false,
      statusCode: 400,
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "Only JPEG, PNG, and WebP images are supported.",
    };
  }

  const detectedMime = detectImageMimeFromBytes(bytes);
  if (!detectedMime || detectedMime !== normalizedDeclared) {
    return {
      ok: false,
      statusCode: 400,
      code: "INVALID_ATTACHMENT",
      message: "Image content does not match a valid JPEG, PNG, or WebP file.",
    };
  }

  return {
    ok: true,
    mimeType: detectedMime,
    sizeBytes: bytes.byteLength,
    fileName: sanitizeAttachmentFileName(rawFileName),
  };
}
