import { NextRequest } from "next/server";
import { handleHeartbeat } from "@/lib/admin/probes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleHeartbeat(req);
}
