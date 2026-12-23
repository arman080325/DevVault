import { NextRequest } from "next/server";
import { handleAdminAuditList } from "@/lib/admin/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleAdminAuditList(req);
}

