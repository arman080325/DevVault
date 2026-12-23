import { NextRequest } from "next/server";
import { handleAdminAccessUpdate } from "@/lib/admin/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  return handleAdminAccessUpdate(req);
}

