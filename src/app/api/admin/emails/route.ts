import { NextRequest } from "next/server";
import { handleAdminEmails } from "@/lib/admin/emails";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleAdminEmails(req);
}
