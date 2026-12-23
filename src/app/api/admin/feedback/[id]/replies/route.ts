import { NextRequest } from "next/server";
import { handleAdminFeedbackReply } from "@/lib/admin/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return handleAdminFeedbackReply(req, id);
}

