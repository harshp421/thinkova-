import { reviews } from "@backend/admin/learner-refunds";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { dashboardRequest, database, readBody } from "@backend/admin/access";
import { directory, profile } from "@backend/admin/learners";
import { learnerDocument } from "@backend/admin/learner-documents";
import { act } from "@backend/admin/learner-actions";

const filters = z.object({
  q: z.string().trim().max(160).default(""),
  status: z.string().max(30).default("All"),
  course: z.string().max(160).default(""),
  batch: z.string().max(160).default(""),
  page: z.coerce.number().int().min(0).max(1000000).default(0),
});
function csvCell(value: unknown) {
  const s = String(value ?? "");
  return '"' + (/^\s*[=+@-]/.test(s) ? "'" : "") + s.replaceAll('"', '""') + '"';
}
export function GET(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", (actor) =>
    database("commerce").withDatabase((db) =>
      database("schools").withDatabase(async (schools) => {
        const params = Object.fromEntries(req.nextUrl.searchParams);
        if (params.student) {
          const { result } = await profile(db, schools, z.string().max(160).parse(params.student));
          if (!params.document) return { ...result, requests: await reviews(db, result.id, actor) };
          const doc = await learnerDocument(result, params.document, params.id || "");
          const inline = params.document === "receipt" && params.inline === "1";
          if (params.document === "receipt") {
            await db.collection("learner_messages").insertOne({
              actor,
              student: result.id,
              id: params.id,
              kind: "receiptDownload",
              channel: "PDF",
              status: inline ? "opened" : "downloaded",
              createdAt: new Date(),
            });
          }
          return new NextResponse(new Uint8Array(doc.content), {
            headers: {
              "Content-Type": "application/pdf",
              "Content-Disposition": (inline ? "inline" : "attachment") + '; filename="' + doc.filename + '"',
              "Cache-Control": "private, no-store",
            },
          });
        }
        const csv = params.export === "csv";
        const data = await directory(db, schools, filters.parse(params), csv);
        if (!csv) return data;
        const lines = data.rows.map((r) =>
          [r.name, r.id, r.grade, r.course, r.batch, r.percent, r.status, r.last].map(csvCell).join(","),
        );
        return new NextResponse(
          "\uFEFFLearner,ID,Grade,Course,Batch,Progress,Status,Last active\r\n" + lines.join("\r\n"),
          {
            headers: {
              "Content-Type": "text/csv; charset=utf-8",
              "Content-Disposition": "attachment; filename=learners.csv",
            },
          },
        );
      }),
    ),
  );
}
export function POST(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", async (actor) => {
    const body = await readBody(req);
    return database("commerce").withDatabase((db) =>
      database("schools").withDatabase((schools) => act(db, schools, actor, body)),
    );
  });
}
