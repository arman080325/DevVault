/**
 * DevVault — Observability Privacy & Redaction Utilities
 *
 * Enforces an explicit allowlist of telemetry fields, strips URL query
 * parameters/credentials, redacts JWTs/API keys/connection strings, and
 * provides non-reversible correlation hashing so PII and secrets never leave
 * the application boundary.
 */

export const ALLOWED_TELEMETRY_FIELDS = new Set<string>([
  'provider',
  'statusCode',
  'attempt',
  'queueStatus',
  'storageMode',
  'retryable',
  'category',
  'reason',
  'correlationHash',
  'cacheHit',
  'fallbackUsed',
  'promotedCount',
  'operationType',
  'errorName',
  'targetOrigin',
]);

const SENSITIVE_PATTERNS: Array<[RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]'],
  [/\b(?:postgres(?:ql)?|mysql|redis|rediss):\/\/[^\s"'`]+/gi, '[REDACTED_CONNECTION_STRING]'],
  [/\b(?:sb_(?:publishable|secret)_[A-Za-z0-9_-]+|sbp_[A-Za-z0-9_-]+|sk_[a-zA-Z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z\-_]{20,})\b/g, '[REDACTED_KEY]'],
  [/((?:apikey|api_key|token|access_token|refresh_token|secret|password|authorization|cookie)\s*[:=]\s*)([^\s,&;"']+)/gi, '$1[REDACTED]'],
];

const MAX_STRING_LENGTH = 180;

/**
 * Redacts known secret, token, JWT, and connection-string patterns from a string
 * and truncates overly long values to prevent payload bloat.
 */
export function redactSensitiveString(input: string): string {
  let sanitized = input;
  for (const [pattern, replacement] of SENSITIVE_PATTERNS) {
    sanitized = sanitized.replace(pattern, replacement);
  }
  if (sanitized.length > MAX_STRING_LENGTH) {
    return `${sanitized.slice(0, MAX_STRING_LENGTH)}…`;
  }
  return sanitized;
}

/**
 * Strips query parameters, hash fragments, and embedded credentials from a URL,
 * returning only `origin + pathname`. Never leaks tokens or private query strings.
 */
export function sanitizeUrlForTelemetry(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return '[invalid-url]';
  }
  try {
    const parsed = new URL(rawUrl, 'https://devvault.local');
    if (rawUrl.startsWith('/')) {
      return parsed.pathname || '/';
    }
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return '[invalid-url]';
  }
}

/**
 * Produces a non-reversible, deterministic correlation hash (two 32-bit FNV-1a
 * rounds -> 16 hex chars) so user or session correlation never exposes raw IDs.
 */
export function hashCorrelationId(rawId: string | null | undefined): string | undefined {
  if (!rawId || typeof rawId !== 'string') {
    return undefined;
  }
  const trimmed = rawId.trim();
  if (!trimmed) {
    return undefined;
  }

  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }

  const hex1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const hex2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `h_${hex1}${hex2}`;
}

export type TelemetryPrimitive = string | number | boolean;

/**
 * Filters a metadata object through the explicit allowlist and redacts all string values.
 */
export function sanitizeTelemetryMetadata(
  input?: Record<string, unknown> | null
): Record<string, TelemetryPrimitive> | undefined {
  if (!input || typeof input !== 'object') {
    return undefined;
  }

  const clean: Record<string, TelemetryPrimitive> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!ALLOWED_TELEMETRY_FIELDS.has(key)) {
      continue;
    }
    if (value === null || value === undefined) {
      continue;
    }
    if (typeof value === 'boolean' || typeof value === 'number') {
      if (typeof value === 'number' && !Number.isFinite(value)) {
        continue;
      }
      clean[key] = value;
      continue;
    }
    if (typeof value === 'string') {
      if (key === 'targetOrigin') {
        clean[key] = sanitizeUrlForTelemetry(value);
      } else {
        clean[key] = redactSensitiveString(value);
      }
    }
  }

  return Object.keys(clean).length > 0 ? clean : undefined;
}
