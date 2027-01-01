/**
 * DevVault — Delete Your Own Account
 *
 * POST /api/account/delete
 */

import { NextRequest } from "next/server";
import { handleDeleteAccount } from "@/lib/account/delete-account";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  return handleDeleteAccount(req);
}
