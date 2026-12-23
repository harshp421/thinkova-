import { dashboardRequest, database } from "@backend/admin/access";
import { drafts } from "@backend/admin/builder";
import type { NextRequest } from "next/server";
export const GET = (req: NextRequest) =>
  dashboardRequest(req, "SUPER_ADMIN", () =>
    database("schools").withDatabase((db) =>
      drafts(db).find({ status: "Pending" }).sort({ updatedAt: 1 }).toArray(),
    ),
  );
