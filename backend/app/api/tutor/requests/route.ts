import type { NextRequest } from "next/server";
import { dashboardRequest, readBody } from "@backend/admin/access";
import { submitRequest, tutorRequests } from "@backend/admin/actions";

export function GET(req: NextRequest) {
  return dashboardRequest(req, "TUTOR", actor => tutorRequests(actor, req.nextUrl.searchParams));
}

export function POST(req: NextRequest) {
  return dashboardRequest(req, "TUTOR", async actor => submitRequest(actor, await readBody(req)));
}
