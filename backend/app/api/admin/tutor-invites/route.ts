import type { NextRequest } from "next/server";
import { dashboardRequest, readBody } from "@backend/admin/access";
import { issueInvitation } from "@backend/lib/tutor-registration";

export function POST(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", async (actor) => issueInvitation(actor, await readBody(req)));
}
