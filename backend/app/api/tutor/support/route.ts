import type { NextRequest } from "next/server";
import { dashboardRequest, readBody } from "@backend/admin/access";
import {
  createTutorSupportTicket,
  listTutorSupportTickets,
  mutateTutorSupportTicket,
} from "@backend/lib/support";
import {
  createTutorSupportTicketSchema,
  tutorSupportActionSchema,
} from "@shared/lib/support";

export const GET = (req: NextRequest) =>
  dashboardRequest(req, "TUTOR", (userId) => listTutorSupportTickets(userId));

export const POST = (req: NextRequest) =>
  dashboardRequest(req, "TUTOR", async (userId) => {
    const body = await readBody(req);
    if (body && typeof body === "object" && "action" in body) {
      return mutateTutorSupportTicket(userId, tutorSupportActionSchema.parse(body));
    }
    return createTutorSupportTicket(userId, createTutorSupportTicketSchema.parse(body));
  });
