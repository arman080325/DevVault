import { NextRequest } from "next/server";
import { handleAdminSpeed } from "@/lib/admin/speed";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleAdminSpeed(req);
}
