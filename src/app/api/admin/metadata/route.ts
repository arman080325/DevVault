import { NextRequest } from "next/server";
import { handleAdminLookups, handleAdminLookupTrace } from "@/lib/admin/lookups";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 10;

export async function GET(req: NextRequest) {
  return handleAdminLookups(req);
}

/** Follows one link. It changes nothing: the link is not saved, counted or logged. */
export async function POST(req: NextRequest) {
  return handleAdminLookupTrace(req);
}
