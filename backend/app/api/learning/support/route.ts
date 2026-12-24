import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { DashboardError, readBody } from "@backend/admin/access";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { isDashboardOrigin } from "@backend/lib/dashboard-origin";
import {
  createLearnerSupportTicket,
  listLearnerSupportTickets,
  mutateLearnerSupportTicket,
} from "@backend/lib/support";
import {
  createSupportTicketSchema,
  learnerSupportActionSchema,
} from "@shared/lib/support";

const headers = { "Cache-Control": "private, no-store" };

function errorResponse(error: unknown) {
  if (error instanceof z.ZodError) {
    return NextResponse.json(
      { error: "Please check your message details.", fields: error.issues.map((i) => i.path.join(".")) },
      { status: 400, headers },
    );
  }
  if (error instanceof DashboardError) {
    return NextResponse.json({ error: error.message }, { status: error.status, headers });
  }
  return NextResponse.json({ error: "Support is temporarily unavailable." }, { status: 503, headers });
}

export async function GET(req: NextRequest) {
  try {
    const user = await getSessionFromRequest(req);
    if (!user) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401, headers });
    }
    const studentId = req.nextUrl.searchParams.get("studentId")?.trim();
    if (!studentId || studentId.length > 128) {
      return NextResponse.json({ error: "Student profile required." }, { status: 400, headers });
    }
    const result = await listLearnerSupportTickets(user, studentId);
    return NextResponse.json({ success: true, ...result }, { headers });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getSessionFromRequest(req);
    if (!user) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401, headers });
    }
    const origin = req.headers.get("origin");
    if (origin && !isDashboardOrigin(req)) {
      return NextResponse.json({ error: "Origin denied." }, { status: 403, headers });
    }
    const body = await readBody(req);
    if (body && typeof body === "object" && "action" in body) {
      const input = learnerSupportActionSchema.parse(body);
      const result = await mutateLearnerSupportTicket(user, input);
      return NextResponse.json({ success: true, ...result }, { headers });
    }
    const input = createSupportTicketSchema.parse(body);
    const result = await createLearnerSupportTicket(user, input);
    return NextResponse.json({ success: true, ...result }, { headers });
  } catch (error) {
    return errorResponse(error);
  }
}
