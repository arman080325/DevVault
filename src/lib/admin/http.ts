import "server-only";
import { NextRequest, NextResponse } from "next/server";
import {
  type AdminAuthResult,
  type AdminGuardDependencies,
  requireAdmin,
} from "@/lib/auth/admin-guard";

export type AdminSession = Extract<AdminAuthResult, { ok: true }>;

export const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

const ERROR_NAMES = { 401: "Unauthorized", 403: "Forbidden", 503: "Service Unavailable" } as const;

/** Runs an admin route: checks the caller, never caches, and never leaks an internal error. */
export async function adminRoute(
  req: NextRequest,
  deps: AdminGuardDependencies,
  failureMessage: string,
  run: (auth: AdminSession) => Promise<object>
): Promise<NextResponse> {
  const auth = await requireAdmin(req.headers.get("authorization"), deps);
  if (!auth.ok) {
    return NextResponse.json(
      { error: ERROR_NAMES[auth.statusCode], code: auth.code, message: auth.message },
      { status: auth.statusCode, headers: NO_STORE_HEADERS }
    );
  }
  try {
    const result = await run(auth);
    if (result instanceof NextResponse) return result;
    return NextResponse.json(result, { status: 200, headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json(
      { error: "Service Unavailable", code: "ADMIN_OPERATION_FAILED", message: failureMessage },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }
}
