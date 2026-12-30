import { NextRequest } from "next/server";
import { handleVitalsPost } from "@/lib/admin/vitals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  return handleVitalsPost(req);
}
