import { dashboardRequest, readBody } from "@backend/admin/access";
import { feedbackInput, feedbackOpportunities, submitClassFeedback } from "@backend/lib/class-feedback";
import type { NextRequest } from "next/server";

export const GET = (req: NextRequest) => dashboardRequest(req, "PARENT", userId =>
  feedbackOpportunities(userId, req.nextUrl.searchParams.get("studentId") || ""));
export const POST = (req: NextRequest) => dashboardRequest(req, "PARENT", async userId =>
  submitClassFeedback(userId, feedbackInput.parse(await readBody(req))));
