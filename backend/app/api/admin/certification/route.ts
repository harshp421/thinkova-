import { type NextRequest } from "next/server";
import { z } from "zod";
import { dashboardRequest, database, readBody } from "@backend/admin/access";
import { actOnCertification, certificationDetail, certificationDirectory } from "@backend/admin/certification";

const detail = z.object({ studentId: z.string().min(1).max(180), id: z.string().min(1).max(180) });
export function GET(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", () => database("commerce").withDatabase(db =>
    database("schools").withDatabase(async schools => {
      const params = req.nextUrl.searchParams;
      if (!params.has("id") && !params.has("studentId")) return certificationDirectory(db, schools, params);
      const { studentId, id } = detail.parse(Object.fromEntries(params));
      return certificationDetail(db, schools, studentId, id);
    })));
}
export function POST(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", async actor => {
    const body = await readBody(req);
    return database("commerce").withDatabase(db =>
      database("schools").withDatabase(schools => actOnCertification(db, schools, actor, body)));
  });
}
