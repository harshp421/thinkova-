import type { NextRequest } from "next/server";
import { dashboardRequest, readBody } from "@backend/admin/access";
import { createResource, updateResource } from "@backend/admin/actions";
import { dashboardData } from "@backend/admin/queries";

type Context = { params: Promise<{ module: string }> };

export function GET(req: NextRequest, context: Context) {
  return dashboardRequest(req, "SUPER_ADMIN", async () =>
    dashboardData((await context.params).module, req.nextUrl.searchParams));
}

export function POST(req: NextRequest, context: Context) {
  return dashboardRequest(req, "SUPER_ADMIN", async actor =>
    createResource((await context.params).module, actor, await readBody(req), req.headers.get("idempotency-key")));
}

export function PATCH(req: NextRequest, context: Context) {
  return dashboardRequest(req, "SUPER_ADMIN", async actor =>
    updateResource((await context.params).module, actor, await readBody(req)));
}
