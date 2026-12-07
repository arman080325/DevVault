/**
 * DevVault — Sanitized Liveness & Configuration Readiness Helper
 *
 * Evaluates process liveness and whether required public runtime configuration
 * is present without exposing URLs, keys, tokens, paths, or internal errors.
 */

export interface HealthCheckResponse {
  status: "ok" | "degraded";
  service: "devvault";
  timestamp: string;
  checks: {
    liveness: "ok";
    configuration: "ok" | "degraded";
  };
}

export function isRuntimeConfigurationPresent(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim() || "";
  const anonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() || "";

  if (!url || !anonKey) return false;
  if (url.includes("your-project-ref") || anonKey.includes("your-anon-key")) {
    return false;
  }

  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function evaluateHealthStatus(
  env: NodeJS.ProcessEnv = process.env
): { statusCode: 200 | 503; body: HealthCheckResponse } {
  const configOk = isRuntimeConfigurationPresent(env);

  return {
    statusCode: configOk ? 200 : 503,
    body: {
      status: configOk ? "ok" : "degraded",
      service: "devvault",
      timestamp: new Date().toISOString(),
      checks: {
        liveness: "ok",
        configuration: configOk ? "ok" : "degraded",
      },
    },
  };
}

