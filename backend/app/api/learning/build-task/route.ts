import { requireStudentAccess } from "@backend/lib/student-access";
import { database, DashboardError } from "@backend/admin/access";
import { collection, definition, deny, failure, ok, roster, type Work } from "@backend/lib/portfolios";
import { NextRequest } from "next/server";
import { z } from "zod";
import { randomUUID } from "node:crypto";

export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams,
      studentId = p.get("studentId") || "",
      taskId = p.get("taskId") || "level-1-problem-map";
    const denied = await requireStudentAccess(req, studentId);
    if (denied) return denied;
    const task = definition(taskId);
    if (!task) deny();
    const { terms } = await roster({ studentId });
    const term = p.get("termId")
      ? terms.find((t) => t.termId === p.get("termId"))
      : terms.find((t) => t.courseId === task.courseId) || terms[0];
    if (p.get("termId") && !term) deny();
    return await database("commerce").withDatabase(async (db) => {
      const work = await collection(db);
      const filter = {
        studentId,
        taskId,
        termId: term?.termId,
        batchId: term?.batchId,
        courseId: term?.courseId,
      };
      const projection = { _id: 0, draftReview: 0, "review.reviewerId": 0 };
      const current = term
        ? await work.findOne({ ...filter, version: { $gt: 0 } }, { sort: { version: -1 }, projection })
        : null;
      const draft = term ? await work.findOne({ ...filter, version: 0 }, { projection }) : null;
      const legacy =
        !current && !draft
          ? await work.findOne({ studentId, taskId, termId: { $exists: false } }, { projection })
          : null;
      const history = term
        ? await work
            .find(
              { ...filter, status: "reviewed" },
              {
                projection: {
                  _id: 0,
                  version: 1,
                  reviewedAt: 1,
                  "review.scores": 1,
                  "review.feedback": 1,
                  "review.tutorName": 1,
                },
              },
            )
            .sort({ version: -1 })
            .toArray()
        : [];
      return ok({
        task,
        terms,
        termId: term?.termId,
        history,
        legacy: !!legacy,
        submission: draft || current || legacy,
      });
    });
  } catch (e) {
    return failure(e);
  }
}
const schema = z.object({
  studentId: z.string().min(1),
  termId: z.string().min(1),
  taskId: z.string().min(1),
  action: z.enum(["save_draft", "submit_build"]),
  walkthroughTitle: z.string().trim().max(150).optional(),
  changes: z.string().trim().max(1500).optional(),
  note: z.string().trim().max(6000),
  files: z
    .array(
      z.object({
        name: z.string().min(1).max(250),
        data: z.string().optional(),
        url: z.string().url().max(2048).optional(),
      }),
    )
    .max(8),
});
export async function POST(req: NextRequest) {
  try {
    if (req.headers.get("sec-fetch-site") === "cross-site") deny(403);
    if (Number(req.headers.get("content-length")) > 4300000) deny(413, "Files exceed 3 MB.");
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) deny(422, "Select an enrollment and check your submission.");
    const { studentId, termId, taskId, action, note } = parsed.data;
    const denied = await requireStudentAccess(req, studentId);
    if (denied) return denied;
    const task = definition(taskId);
    const { terms } = await roster({ studentId, termId });
    const term = terms[0];
    if (!task || !term) deny();
    const { batchId, courseId } = term;
    const now = new Date().toISOString();
    let bytes = 0;
    const files = parsed.data.files.map(({ name, url, data }) => {
      const base = { id: randomUUID(), name, uploadedAt: now };
      if (url && new URL(url).protocol === "https:")
        return { ...base, url, type: "link", size: "Project link" };
      if (!data) deny(422, "Reattach the original file.");
      const buffer = Buffer.from(data, "base64");
      bytes += buffer.length;
      if (bytes > 3145728) deny(413, "Files exceed 3 MB.");
      const type =
        buffer.subarray(0, 5).toString() === "%PDF-"
          ? "application/pdf"
          : buffer.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
            ? "image/png"
            : buffer.subarray(0, 3).toString("hex") === "ffd8ff"
              ? "image/jpeg"
              : "";
      if (!type) deny(422, "Attach a PDF, PNG or JPEG.");
      return {
        ...base,
        data: buffer.toString("base64"),
        type,
        size: Math.ceil(buffer.length / 1024) + " KB",
      };
    });
    const submit = action === "submit_build";
    if (submit && !files.length && !note) deny(422, "Add your work before submitting.");
    return await database("commerce").withDatabase(async (db) => {
      const work = await collection(db);
      const filter = { studentId, termId, courseId, batchId, taskId };
      const last = await work.findOne(filter, { sort: { version: -1 }, projection: { version: 1 } });
      const version = submit ? (last?.version || 0) + 1 : 0;
      const id = randomUUID();
      const record: Work = {
        ...filter,
        version,
        id,
        submissionId: id,
        taskTitle: task.title,
        files,
        walkthroughTitle: parsed.data.walkthroughTitle,
        changes: parsed.data.changes,
        note,
        status: submit ? "submitted" : "draft_saved",
        savedAt: now,
        ...(submit ? { submittedAt: now } : {}),
      };
      if (submit) {
        await work.insertOne(record);
        await work.deleteOne({ ...filter, version: 0, savedAt: { $lte: now } });
      } else await work.replaceOne({ ...filter, version: 0 }, record, { upsert: true });
      return ok({ version });
    });
  } catch (e) {
    if ((e as { code?: number })?.code === 11000)
      return failure(new DashboardError(409, "Submission changed. Refresh and retry."));
    return failure(e);
  }
}
