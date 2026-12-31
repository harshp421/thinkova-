import { hasSubscriptionAccess } from "@backend/lib/enrolment-access";
import {paused} from "@backend/lib/enrolment-access";
import { isDashboardOrigin } from "@backend/lib/dashboard-origin";
import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { dbManager } from "@backend/database/client";
import { database, DashboardError, readBody } from "@backend/admin/access";
import { drafts, owner, published } from "@backend/admin/builder";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import { assets } from "@shared/lib/course-builder";
import { GridFSBucket } from "mongodb";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { headers, status });
async function handle(req: NextRequest) {
  const actor = await getSessionFromRequest(req);
  if (!actor) return json({}, 401);
  const q = req.nextUrl.searchParams,
    course = q.get("course") || "",
    asset = q.get("asset");
  const upload = req.method === "POST";
  try {
    return await database("schools").withDatabase(async (db) => {
      const bucket = new GridFSBucket(tutorDashboardDb(db), { bucketName: "builder" });
      let row;
      if (actor.role === "TUTOR")
        row = await drafts(db).findOne({ _id: course, tutorId: await owner(db, actor.userId) });
      else if (actor.role === "SUPER_ADMIN")
        row = q.get("release") === "1" ? await published(db).findOne({ _id: course }) : await drafts(db).findOne({ _id: course });
      else if (actor.role === "PARENT") {
        const child = q.get("student") || "";
        if (!(await dbManager.commerce.getStudentsByParentId(actor.userId)).some((s) => s.id === child))
          return json({}, 403);
        const enrollment = (await dbManager.commerce.getEnrollmentsByStudentId(child)).find(
          (e) => e.courseId === course && e.status === "ENROLLED" && !paused(e) && hasSubscriptionAccess(e),
        );
        if (!enrollment) return json({}, 403);
        row = await published(db).findOne({ _id: course });
        if (row && enrollment.paymentPlan === "INSTALLMENTS" && !enrollment.installment2Paid)
          row.data.levels = row.data.levels.slice(0, Math.min(5, row.data.levels.length) - 1);
      }
      if (!row) {
        if (!upload && !asset && actor.role === "PARENT") return json({ unavailable: true }, 200);
        return json({}, 404);
      }
      if (upload && actor.role === "PARENT") {
        if (!isDashboardOrigin(req))
          return json({}, 403);
        const { index, lesson, answers } = (await readBody(req)) as {
          index: number;
          lesson?: number;
          answers?: number[];
        };
        const l = row.data.levels[index];
        if (!Number.isInteger(index) || !l) return json({}, 400);
        const state = tutorDashboardDb(db).collection<{ _id: string; completed: number[]; attempts: number }>(
          "builder_progress",
        );
        const _id = JSON.stringify([q.get("student"), course, row.revision, index]);
        if (typeof lesson === "number" && Number.isInteger(lesson) && l.lessons[lesson]) {
          await state.updateOne(
            { _id },
            { $addToSet: { completed: lesson }, $setOnInsert: { attempts: 0 } },
            { upsert: true },
          );
          return json({ ok: true });
        }
        if (
          !Array.isArray(answers) ||
          answers.length !== l.questions.length ||
          answers.some((a, i) => !Number.isInteger(a) || !l.questions[i]?.options[a])
        )
          return json({ error: "Choose an option for every question." }, 422);
        await state.updateOne({ _id }, { $setOnInsert: { attempts: 0, completed: [] } }, { upsert: true });
        const updated = await state.findOneAndUpdate(
          {
            _id,
            ...(l.opens ? { completed: { $all: Array.from({ length: l.opens }, (_, i) => i) } } : {}),
            ...(l.retries ? { attempts: { $lte: l.retries } } : {}),
          },
          { $inc: { attempts: 1 } },
          { returnDocument: "after" },
        );
        if (!updated) return json({ error: "Complete the required lessons or check your retry limit." }, 409);
        return json({
          results: l.questions.map((v, i) => ({
            right: answers[i] === v.correct,
            explanation: v.explanation,
          })),
        });
      }
      if (upload) {
        const adminUpload = actor.role === "SUPER_ADMIN" && row.status === "Pending" && row.requestId === q.get("requestId") &&
          row.revision === Number(q.get("revision")) && (row.mediaVersion || 0) === Number(q.get("mediaVersion"));
        if (
          !(adminUpload || actor.role === "TUTOR" && row.status !== "Pending") ||
          !req.body ||
          !isDashboardOrigin(req)
        )
          return json({}, 403);
        const name = (q.get("name") || "").slice(0, 140);
        const ext = name.split(".").pop()?.toLowerCase() || "";
        const types: Record<string, string> = {
          mp4: "video/mp4",
          mov: "video/quicktime",
          pdf: "application/pdf",
          doc: "application/msword",
          docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        };
        if (!Object.hasOwn(types, ext)) return json({ error: "Unsupported file." }, 415);
        const id = randomUUID(),
          type = types[ext]!;
        const target = /^([0-9]{1,2})_([0-9]{1,2})_(video|material)(?:_([0-9]{1,2}))?$/.exec(q.get("target") || "");
        const levelIndex = Number(target?.[1]), lessonIndex = Number(target?.[2]), slot = target?.[4] === undefined ? undefined : Number(target[4]);
        const lesson = row.data.levels[levelIndex]?.lessons[lessonIndex];
        const video = target?.[3] === "video";
        if (adminUpload && (!target || !lesson || video !== type.startsWith("video") ||
          (video && slot !== undefined) || (!video && (slot === undefined ? lesson.materials.length >= 20 : !lesson.materials[slot]))))
          return json({ error: "Choose a valid lesson video or study material." }, 422);
        const max = (type.startsWith("video") ? 256 : 12) * 1024 * 1024;
        let size = 0;
        const stream = bucket.openUploadStream(id, { metadata: { course, asset: id, type } });
        try {
          await pipeline(
            Readable.fromWeb(req.body as any),
            new Transform({
              transform(chunk, _, done) {
                size += chunk.length;
                done(size > max ? new Error() : null, chunk);
              },
            }),
            stream,
          );
          if (!size) throw Error();
        } catch {
          await bucket.delete(stream.id).catch(() => {});
          return json({ error: "Upload failed. Limit is " + max / 1048576 + " MB." }, 413);
        }
        const metadata = { id, name, bytes: size, uploadedAt: new Date().toISOString() };
        if (!adminUpload) return json(metadata);
        const field = "data.levels." + levelIndex + ".lessons." + lessonIndex;
        const version = row.mediaVersion || 0;
        const update = video ? { $set: { [field + ".video"]: metadata, [field + ".recording"]: name } }
          : slot !== undefined ? { $set: { [field + ".materials." + slot]: metadata } }
          : { $push: { [field + ".materials"]: metadata } };
        const item = video ? "video_" + levelIndex + "_" + lessonIndex : "material_" + levelIndex + "_" + lessonIndex + "_" + slot;
        const saved = await drafts(db).findOneAndUpdate({ _id: course, status: "Pending", requestId: row.requestId, revision: row.revision,
          ...(version === 0 ? { $or: [{ mediaVersion: 0 }, { mediaVersion: { $exists: false } }] } : { mediaVersion: version }),
        }, { ...update, $inc: { mediaVersion: 1 }, $unset: {
          ["checks." + item]: "", ["checks.lesson_" + levelIndex + "_" + lessonIndex]: "", ["checks.week_" + levelIndex]: "",
        } }, { returnDocument: "after" });
        if (!saved) {
          await bucket.delete(stream.id).catch(() => {});
          return json({ error: "This review has changed. Reload and retry." }, 409);
        }
        return json(saved);
      }
      if (!asset) {
        if (actor.role !== "PARENT") return json({}, 403);
        return json({
          title: row.data.title,
          levels: row.data.levels.map(({ questions, ...level }) => ({
            ...level,
            questions: questions.map(({ correct, explanation, ...rest }) => rest),
          })),
        });
      }
      if (actor.role !== "TUTOR" && !assets(row.data).some((a) => a.id === asset)) return json({}, 404);
      const file = await bucket.find({ filename: asset, "metadata.course": course }).next();
      if (!file) return json({}, 404);
      const range = req.headers.get("range")?.match(/^bytes=(\d+)-(\d*)$/);
      const start = Number(range?.[1] || 0),
        end = Math.min(file.length, range?.[2] ? Number(range[2]) + 1 : file.length);
      if (start >= end) return json({}, 416);
      const type = String(file.metadata?.type);
      return new NextResponse(
        Readable.toWeb(bucket.openDownloadStream(file._id, { start, end })) as ReadableStream,
        {
          status: range ? 206 : 200,
          headers: {
            ...headers,
            "Content-Type": type,
            "Content-Disposition": type.startsWith("video") ? "inline" : "attachment",
            "Accept-Ranges": "bytes",
            "Content-Length": String(end - start),
            ...(range ? { "Content-Range": "bytes " + start + "-" + (end - 1) + "/" + file.length } : {}),
          },
        },
      );
    });
  } catch (e) {
    return json({ error: "Material unavailable." }, e instanceof DashboardError ? e.status : 503);
  }
}
export const GET = handle;
export const POST = handle;
