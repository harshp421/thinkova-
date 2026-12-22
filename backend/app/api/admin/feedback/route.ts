import { dashboardRequest, readBody } from "@backend/admin/access";
import { adminFeedback, feedbackAction, feedbackCsv, updateFeedback } from "@backend/lib/class-feedback";
import type { NextRequest } from "next/server";

export const GET = (req: NextRequest) => dashboardRequest(req, "SUPER_ADMIN", () =>
  req.nextUrl.searchParams.get("export") === "csv" ? feedbackCsv(req.nextUrl.searchParams) : adminFeedback(req.nextUrl.searchParams));
export const PATCH = (req: NextRequest) => dashboardRequest(req, "SUPER_ADMIN", async userId =>
  updateFeedback(userId, feedbackAction.parse(await readBody(req))));
