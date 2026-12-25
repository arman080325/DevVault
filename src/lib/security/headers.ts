/**
 * DevVault — HTTP Security Headers & Content Security Policy
 *
 * Built strictly from verified repository origins:
 * - Self ('self') for app scripts, API routes (/api/metadata/extract, /api/health),
 *   PWA manifest (/manifest.json), and Service Worker (/sw.js).
 * - Google Fonts (fonts.googleapis.com, fonts.gstatic.com) imported by src/app/globals.css.
 * - Supabase (*.supabase.co HTTPS & WSS) for Auth, PostgREST, Storage, and Realtime.
 * - HTTPS remote images (https:) for user-captured article/GitHub/YouTube/avatar previews.
 * - 'unsafe-inline' in script-src for synchronous theme initialization in layout.tsx
 *   and Next.js hydration scripts; 'unsafe-eval' is strictly excluded in production.
 */

export interface SecurityHeader {
  key: string;
  value: string;
}

export function resolveSentryIngestOrigin(
  dsn: string | undefined = process.env.NEXT_PUBLIC_SENTRY_DSN
): string | null {
  if (!dsn || typeof dsn !== "string") return null;
  const trimmed = dsn.trim();
  if (
    !trimmed ||
    trimmed.includes("your-sentry-dsn") ||
    trimmed.includes("examplePublicKey") ||
    trimmed === "disabled"
  ) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function resolveLocalSupabaseConnectOrigin(
  env: NodeJS.ProcessEnv = process.env
): string | null {
  if (env.DEVVAULT_LOCAL_SUPABASE_CSP !== "true") {
    return null;
  }
  if (env.VERCEL === "1" || env.VERCEL_ENV !== undefined) {
    return null;
  }

  const raw = env.NEXT_PUBLIC_SUPABASE_URL;
  if (!raw || raw.includes("?") || raw.includes("#") || raw.includes("@")) {
    return null;
  }

  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:") {
      return null;
    }
    if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
      return null;
    }
    if (parsed.port !== "54321") {
      return null;
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function buildContentSecurityPolicy(
  isProduction: boolean,
  sentryDsn: string | undefined = process.env.NEXT_PUBLIC_SENTRY_DSN,
  env: NodeJS.ProcessEnv = process.env
): string {
  const scriptSrc = isProduction
    ? "script-src 'self' 'unsafe-inline'"
    : "script-src 'self' 'unsafe-inline' 'unsafe-eval'";

  const sentryOrigin = resolveSentryIngestOrigin(sentryDsn);
  const localSupabaseOrigin = resolveLocalSupabaseConnectOrigin(env);
  const baseConnectOrigins = isProduction
    ? "'self' https://*.supabase.co wss://*.supabase.co"
    : "'self' https://*.supabase.co wss://*.supabase.co ws: wss:";
  const connectOrigins = [baseConnectOrigins, localSupabaseOrigin, sentryOrigin]
    .filter(Boolean)
    .join(" ");
  const connectSrc = `connect-src ${connectOrigins}`;

  const directives = [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https:",
    connectSrc,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' https://*.supabase.co",
    "frame-ancestors 'none'",
  ];

  if (isProduction) {
    directives.push("upgrade-insecure-requests");
  }

  return directives.join("; ");
}

export function buildSecurityHeaders(
  isProduction: boolean = process.env.NODE_ENV === "production"
): SecurityHeader[] {
  const headers: SecurityHeader[] = [
    {
      key: "Content-Security-Policy",
      value: buildContentSecurityPolicy(isProduction),
    },
    {
      key: "X-Content-Type-Options",
      value: "nosniff",
    },
    {
      key: "X-Frame-Options",
      value: "DENY",
    },
    {
      key: "Referrer-Policy",
      value: "strict-origin-when-cross-origin",
    },
    {
      key: "Permissions-Policy",
      value: "camera=(), microphone=(), geolocation=(), interest-cohort=()",
    },
  ];

  if (isProduction) {
    // Deliberately omits includeSubDomains and preload until full domain scope is verified
    headers.push({
      key: "Strict-Transport-Security",
      value: "max-age=31536000",
    });
  }

  return headers;
}

