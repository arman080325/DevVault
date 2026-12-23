import { NextRequest } from "next/server";
import { handleAdminHealth } from "@/lib/admin/operations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleAdminHealth(req);
}

