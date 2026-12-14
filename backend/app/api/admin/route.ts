import type { NextRequest } from "next/server";
import { dashboardRequest } from "@backend/admin/access";
import { overview } from "@backend/admin/queries";

export function GET(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", overview);
}
