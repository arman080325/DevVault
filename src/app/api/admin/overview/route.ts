import { NextRequest } from "next/server";
import { handleAdminOverview } from "@/lib/admin/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleAdminOverview(req);
}

