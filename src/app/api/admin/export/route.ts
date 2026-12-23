import { NextRequest } from "next/server";
import { handleAdminExport } from "@/lib/admin/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleAdminExport(req);
}

