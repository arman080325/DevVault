/**
 * DevVault — Production Health & Readiness Endpoint
 *
 * GET /api/health
 *
 * Lightweight, unauthenticated liveness + configuration readiness probe.
 * Does NOT execute database queries or expose secrets/env values.
 */

import { NextResponse } from "next/server";
import { evaluateHealthStatus } from "@/lib/health/health-check";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { statusCode, body } = evaluateHealthStatus();
    return NextResponse.json(body, {
      status: statusCode,
      headers: {
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json(
      {
        status: "degraded",
        service: "devvault",
        timestamp: new Date().toISOString(),
        checks: {
          liveness: "ok",
          configuration: "degraded",
        },
      },
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  }
}

