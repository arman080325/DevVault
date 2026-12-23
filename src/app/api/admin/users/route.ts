import { NextRequest } from "next/server";
import { handleAdminUsersList } from "@/lib/admin/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleAdminUsersList(req);
}

