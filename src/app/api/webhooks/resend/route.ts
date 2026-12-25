import { NextRequest } from "next/server";
import { handleResendWebhook } from "@/lib/email/webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  return handleResendWebhook(req);
}
