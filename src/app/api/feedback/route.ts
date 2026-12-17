/**
 * DevVault — Beta Feedback Submission API Route
 *
 * POST /api/feedback
 */

import { NextRequest } from "next/server";
import { handleCreateFeedback } from "@/lib/beta/feedback-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  return handleCreateFeedback(req);
}

