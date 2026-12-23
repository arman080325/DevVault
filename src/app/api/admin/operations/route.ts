import { NextRequest } from "next/server";
import {
  handleAdminOperationsGet,
  handleAdminOperationsPost,
} from "@/lib/admin/operations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleAdminOperationsGet(req);
}

export async function POST(req: NextRequest) {
  return handleAdminOperationsPost(req);
}

