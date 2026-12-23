import { NextRequest } from "next/server";
import { handleAdminTesterUpdate } from "@/lib/admin/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return handleAdminTesterUpdate(req, id);
}

