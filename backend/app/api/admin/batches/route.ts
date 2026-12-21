import type { NextRequest } from "next/server";
import { dashboardRequest, readBody } from "@backend/admin/access";
import { readBatches, writeBatches } from "@backend/admin/batch-schedule";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", () => readBatches(req.nextUrl.searchParams));
}
export function POST(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", async (actor) => writeBatches(actor, await readBody(req)));
}
