import type { NextRequest } from "next/server";
import { dashboardRequest, readBody } from "@backend/admin/access";
import { listAdminSupportTickets, mutateAdminSupportTicket } from "@backend/lib/support";
import { adminSupportActionSchema } from "@shared/lib/support";

export const GET = (req: NextRequest) =>
  dashboardRequest(req, "SUPER_ADMIN", () => listAdminSupportTickets(req.nextUrl.searchParams));

export const PATCH = (req: NextRequest) =>
  dashboardRequest(req, "SUPER_ADMIN", async (userId) =>
    mutateAdminSupportTicket(userId, adminSupportActionSchema.parse(await readBody(req))),
  );
