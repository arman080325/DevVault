import { NextRequest } from "next/server";
import {
  handleAdminFeedbackDetail,
  handleAdminFeedbackUpdate,
} from "@/lib/admin/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return handleAdminFeedbackDetail(req, id);
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return handleAdminFeedbackUpdate(req, id);
}

