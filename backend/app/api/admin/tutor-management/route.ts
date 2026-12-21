import type { NextRequest } from "next/server";
import { dashboardRequest, readBody } from "@backend/admin/access";
import { tutorDirectory, changeTutor, sendTutorInvite } from "@backend/admin/tutor-management";
export function GET(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", () => tutorDirectory());
}
export function POST(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", async (actor) => {
    const body = await readBody(req);
    return req.nextUrl.searchParams.has("invite") ? sendTutorInvite(actor, body) : changeTutor(actor, body);
  });
}
