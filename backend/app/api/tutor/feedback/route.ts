import { dashboardRequest } from "@backend/admin/access";
import { tutorFeedback } from "@backend/lib/class-feedback";
import type { NextRequest } from "next/server";

export const GET = (req: NextRequest) => dashboardRequest(req, "TUTOR", tutorFeedback);
