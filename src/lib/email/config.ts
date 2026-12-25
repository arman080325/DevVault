/**
 * DevVault — Server-Only Email Configuration & Validation
 *
 * Reads Resend and canonical URL configuration exclusively from server-side
 * environment variables. Never exposes secrets or trusts arbitrary Host headers.
 */

import "server-only";

export const DEFAULT_RESEND_FROM = "DevVault <notifications@mail.devvault.site>";
export const DEFAULT_PRODUCTION_URL = "https://devvault.site";

export interface EmailConfig {
  configured: boolean;
  apiKey: string | null;
  from: string;
  fromDomain: string | null;
  siteUrl: string;
  adminNotificationEmails: string[];
  webhookSecret: string | null;
  issues: string[];
}

const EMAIL_ONLY_REGEX = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const NAMED_EMAIL_REGEX = /^[^<>]{1,80}<\s*([^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)\s*>$/;

export function isValidEmailAddress(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 254 || /[\r\n]/.test(trimmed)) return false;
  return EMAIL_ONLY_REGEX.test(trimmed);
}

export function parseSenderAddress(raw: string | undefined): {
  valid: boolean;
  formatted: string;
  domain: string | null;
} {
  const candidate = (raw || "").trim() || DEFAULT_RESEND_FROM;
  if (/[\r\n]/.test(candidate)) {
    return { valid: false, formatted: DEFAULT_RESEND_FROM, domain: null };
  }
  if (EMAIL_ONLY_REGEX.test(candidate)) {
    const domain = candidate.split("@")[1]?.toLowerCase() ?? null;
    return { valid: true, formatted: candidate, domain };
  }
  const namedMatch = candidate.match(NAMED_EMAIL_REGEX);
  if (namedMatch) {
    const addr = namedMatch[1];
    const domain = addr.split("@")[1]?.toLowerCase() ?? null;
    return { valid: true, formatted: candidate, domain };
  }
  return { valid: false, formatted: DEFAULT_RESEND_FROM, domain: null };
}

export function resolveCanonicalSiteUrl(): string {
  const raw = (process.env.NEXT_PUBLIC_SITE_URL || "").trim();
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.origin;
      }
    } catch {
      // Fall through to safe canonical default
    }
  }
  return process.env.NODE_ENV === "production"
    ? DEFAULT_PRODUCTION_URL
    : "http://localhost:3000";
}

export function parseAdminNotificationEmails(raw: string | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const email = part.trim().toLowerCase();
    if (isValidEmailAddress(email)) {
      seen.add(email);
    }
  }
  return Array.from(seen).slice(0, 10);
}

export function getEmailConfig(): EmailConfig {
  const issues: string[] = [];
  const apiKey = (process.env.RESEND_API_KEY || "").trim() || null;
  if (!apiKey) {
    issues.push("RESEND_API_KEY is missing.");
  }

  const sender = parseSenderAddress(process.env.RESEND_FROM_EMAIL);
  if (!sender.valid) {
    issues.push("RESEND_FROM_EMAIL is malformed.");
  }

  const webhookSecret = (process.env.RESEND_WEBHOOK_SECRET || "").trim() || null;

  return {
    configured: Boolean(apiKey && sender.valid),
    apiKey,
    from: sender.formatted,
    fromDomain: sender.domain,
    siteUrl: resolveCanonicalSiteUrl(),
    adminNotificationEmails: parseAdminNotificationEmails(
      process.env.ADMIN_NOTIFICATION_EMAILS
    ),
    webhookSecret,
    issues,
  };
}

