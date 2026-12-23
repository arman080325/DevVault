import { NextRequest } from "next/server";
import {
  handleAdminTesterCreate,
  handleAdminTestersList,
} from "@/lib/admin/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return handleAdminTestersList(req);
}

export async function POST(req: NextRequest) {
  return handleAdminTesterCreate(req);
}

