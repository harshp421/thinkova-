import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { database } from "@backend/admin/access";
import { collection, deny, failure, ok, roster, submissions } from "@backend/lib/portfolios";
import { z } from "zod";

async function access(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session) deny(401);
  if (session.role !== "TUTOR" && session.role !== "SUPER_ADMIN") deny(403);
  if (session.role === "TUTOR" && !session.userId) deny(403);
  const p = req.nextUrl.searchParams;
  const { terms, batches } = await roster({
    tutorUserId: session.role === "TUTOR" ? session.userId : undefined,
    batchId: p.get("batchId") || undefined,
    studentId: p.get("studentId") || undefined,
    termId: p.get("termId") || undefined,
  });
  return { session, terms, batches };
}
export async function GET(req: NextRequest) {
  try {
    const { session, terms, batches } = await access(req);
    const p = req.nextUrl.searchParams;
    if (p.has("file")) {
      const term = terms.find((t) => t.termId === p.get("termId"));
      if (!term) deny();
      const { termId, studentId, batchId, courseId } = term;
      const fileId = p.get("file") || "";
      const file = await database("commerce").withDatabase(async (db) => {
        const row = await (
          await collection(db)
        ).findOne(
          {
            termId,
            studentId,
            batchId,
            courseId,
            taskId: p.get("taskId") || "",
            version: Number(p.get("version")),
            status: { $in: ["submitted", "reviewed"] },
            "files.id": fileId,
          },
          { projection: { _id: 0, files: { $elemMatch: { id: fileId } } } },
        );
        return row?.files?.[0];
      });
      if (!file?.data) deny();
      return new NextResponse(new Uint8Array(Buffer.from(file.data, "base64")), {
        headers: {
          "Cache-Control": "private, no-store",
          "Content-Type": file.type,
          "X-Content-Type-Options": "nosniff",
          "Content-Disposition":
            (p.has("download") ? "attachment" : "inline") +
            "; filename*=UTF-8''" +
            encodeURIComponent(file.name),
        },
      });
    }
    if (session.role === "SUPER_ADMIN" && !p.has("batchId")) {
      if (!batches.length) return ok({ batches, terms: [], work: [] });
      const firstBatchId = batches[0]!.id;
      const first = await roster({ batchId: firstBatchId });
      return ok({
        batches,
        activeBatchId: firstBatchId,
        terms: first.terms,
        work: await submissions(first.terms, session.userId),
      });
    }
    return ok({ batches, activeBatchId: p.get("batchId") || undefined, terms, work: await submissions(terms, session.userId) });
  } catch (e) {
    return failure(e);
  }
}
const form = z.object({
  termId: z.string().min(1),
  taskId: z.string().min(1),
  version: z.number().int().positive(),
  action: z.enum(["draft", "publish"]),
  feedback: z.string().trim().max(3000),
  scores: z.array(z.number().int().min(0).max(4)).length(3),
});
export async function POST(req: NextRequest) {
  try {
    const { session, terms } = await access(req);
    if (session.role !== "TUTOR" || req.headers.get("sec-fetch-site") === "cross-site") deny(403);
    const data = form.safeParse(await req.json().catch(() => null));
    if (!data.success) deny(422, "Invalid review.");
    const { termId, taskId, version, action, feedback, scores } = data.data;
    const term = terms.find((t) => t.termId === termId);
    if (!term) deny();
    const { studentId, batchId, courseId } = term;
    if (action === "publish" && (!feedback || scores.includes(0)))
      deny(422, "Score each criterion and enter feedback.");
    const tutorName = session.fullName || "Tutor";
    const total = scores.reduce((a, b) => a + b, 0);
    const grade = total >= 11 ? "Exemplary" : total >= 8 ? "Pass" : "Needs Revision";
    return await database("commerce").withDatabase(async (db) => {
      const work = await collection(db);
      const row = await work.findOneAndUpdate(
        {
          termId,
          studentId,
          batchId,
          courseId,
          taskId,
          version,
          status: "submitted",
          $or: [{ draftReview: { $exists: false } }, { "draftReview.userId": session.userId }],
        },
        action === "draft"
          ? { $set: { draftReview: { userId: session.userId, scores, feedback } } }
          : {
              $set: {
                status: "reviewed",
                reviewedAt: new Date().toISOString(),
                review: {
                  tutorName,
                  tutorAvatar: tutorName.slice(0, 2),
                  grade,
                  scores,
                  feedback,
                  reviewerId: session.userId,
                },
              },
              $unset: { draftReview: "" },
            },
        {
          returnDocument: "after",
          projection: { _id: 0, status: 1, review: 1, reviewedAt: 1, draftReview: 1 },
        },
      );
      if (!row) deny(409, "This version has changed or belongs to another reviewer. Refresh the queue.");
      return ok({ result: row });
    });
  } catch (e) {
    return failure(e);
  }
}
