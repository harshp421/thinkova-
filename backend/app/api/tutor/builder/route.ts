import { dashboardRequest, readBody } from "@backend/admin/access";
import { builder } from "@backend/admin/builder";
import type { NextRequest } from "next/server";
export const GET = (req: NextRequest) => dashboardRequest(req, "TUTOR", (user) => builder(user));
export const POST = (req: NextRequest) =>
  dashboardRequest(req, "TUTOR", async (user) => builder(user, await readBody(req, 1024 * 1024)));
