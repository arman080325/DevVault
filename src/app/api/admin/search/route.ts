import { NextRequest } from "next/server";
import { handleAdminSearch } from "@/lib/admin/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleAdminSearch(req);
}

