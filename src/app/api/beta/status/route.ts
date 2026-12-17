/**
 * DevVault — Beta Eligibility & Role Status Endpoint
 *
 * GET /api/beta/status
 *
 * Returns the authenticated user's beta tester status and admin flag.
 * Never trusts client-supplied user IDs, profile role_title strings, or
 * cookie-only fallbacks on Bearer-authenticated requests.
 */

import { NextRequest } from "next/server";
import { handleBetaStatusRequest } from "@/lib/beta/beta-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleBetaStatusRequest(req.headers.get("authorization"));
}
