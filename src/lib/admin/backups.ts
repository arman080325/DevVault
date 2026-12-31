import "server-only";
import { NextRequest } from "next/server";
import { type AdminGuardDependencies } from "@/lib/auth/admin-guard";
import { envKeyStatuses } from "@/lib/admin/env-keys";
import { adminRoute } from "@/lib/admin/http";
import { getStage4Overview } from "@/lib/admin/stage4";

export async function handleAdminBackups(req: NextRequest, deps: AdminGuardDependencies = {}) {
  return adminRoute(req, deps, "Unable to load backups and keys.", async (auth) => ({
    stage4: await getStage4Overview(auth.adminSupabase),
    keys: envKeyStatuses(),
  }));
}
