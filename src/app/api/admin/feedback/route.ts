import { NextRequest } from "next/server";
import { handleAdminFeedbackList } from "@/lib/admin/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleAdminFeedbackList(req);
}

