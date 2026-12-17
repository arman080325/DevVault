/**
 * DevVault — Beta Feedback Screenshot Attachment Upload API Route
 *
 * POST /api/feedback/[id]/attachments
 */

import { NextRequest } from "next/server";
import { handleUploadFeedbackAttachment } from "@/lib/beta/feedback-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return handleUploadFeedbackAttachment(req, id);
}

