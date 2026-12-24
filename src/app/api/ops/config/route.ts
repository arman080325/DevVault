import { NextRequest } from "next/server";
import { handleOperationsRuntimeConfig } from "@/lib/admin/operations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleOperationsRuntimeConfig(req);
}
