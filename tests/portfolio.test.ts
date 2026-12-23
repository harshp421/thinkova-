import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PortfolioScreen } from "../frontend/src/components/tutor/Portfolios";
import { it, expect } from "vitest";
import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { GET as queue, POST as review } from "../backend/app/api/tutor/portfolios/route";
import { GET as read, POST as write } from "../backend/app/api/learning/build-task/route";
import { GET as certification } from "../backend/app/api/admin/certification/route";
import { finalPortfolioTaskId } from "@shared/data/learning-tasks";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import { MongoDatabaseDriver } from "../backend/database/drivers/mongo-driver";
import { dbRouter } from "../backend/database/router/db-router";
import { SESSION_COOKIE_NAME, createSessionToken } from "../backend/lib/auth-session";
const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
if (uri && !/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/.test(uri))
  throw Error("Loopback only");
it.skipIf(!uri)(
  "isolates enrollment versions, feedback, files and admin rosters and uses Mongo indexes",
  async () => {
    const commerce = new MongoDatabaseDriver(uri!.replace("class_test", "portfolio_test"));
    const schools = new MongoDatabaseDriver(uri!.replace("class_test", "portfolio_schools_test"));
    for (const [name, driver] of [
      ["schools", schools],
      ["commerce", commerce],
    ] as const) {
      dbRouter.registerDriver(name, driver);
      dbRouter.setDomainRoute(name, name);
    }
    try {
      const studentId = randomUUID(),
        batchId = randomUUID(),
        termId = randomUUID(),
        courseId = "ai-study-helper",
        taskId = "level-1-problem-map";
      async function cookie(role: "TUTOR" | "SUPER_ADMIN" | "PARENT") {
        const u = { role, userId: role, fullName: role, email: role + "@example.test", username: role };
        await commerce.withDatabase((db) => db.collection("users").insertOne({ ...u, id: role }));
        return SESSION_COOKIE_NAME + "=" + (await createSessionToken(u));
      }
      const parent = await cookie("PARENT"),
        admin = await cookie("SUPER_ADMIN"),
        tutor = await cookie("TUTOR");
      await schools.withDatabase(async (db) => {
        await db.collection("tutors").insertOne({ id: "t", userId: "TUTOR", status: "ACTIVE" });
        await db.collection("batches").insertMany([
          { id: batchId, tutorId: "t", batchCode: "A" },
          { id: "other", tutorId: "x", batchCode: "B" },
        ]);
        await db.collection("courses").insertOne({ id: courseId, status: "ACTIVE", title: "AI" });
        await db
          .collection("batch_course_assignments")
          .insertMany([batchId, "other"].map((batchId) => ({ batchId, courseId, status: "ACTIVE" })));
      });
      await commerce.withDatabase(async (db) => {
        await db.collection("students").insertMany(
          [studentId, "second"].map((id) => ({
            id,
            fullName: id,
            parentUserId: id === studentId ? "PARENT" : "other",
          })),
        );
        await db.collection("enrollments").insertMany(
          [
            [studentId, termId, batchId],
            ["second", "second", batchId],
            [studentId, "other", "other"],
          ].map(([studentId, id, cohortBatchId]) => ({
            id,
            studentId,
            cohortBatchId,
            courseId,
            status: "ENROLLED",
          })),
        );
      });
      const path = "?" + new URLSearchParams({ studentId, termId, taskId, batchId });
      function req(cookie: string, body?: object, q = path) {
        return new NextRequest("https://thinkova.test/api/" + q, {
          headers: { cookie, "Content-Type": "application/json" },
          method: body ? "POST" : "GET",
          body: body && JSON.stringify(body),
        });
      }
      const entry = {
        studentId,
        taskId,
        termId,
        note: "First version",
        walkthroughTitle: "My walkthrough",
        action: "submit_build",
        files: [{ name: "example.pdf", data: Buffer.from("%PDF-test").toString("base64") }],
      };
      expect((await write(req(parent, { ...entry, studentId: "second" }))).status).toBe(404);
      expect((await write(req(parent, entry))).status).toBe(200);
      expect((await queue(req(parent))).status).toBe(403);
      expect((await queue(req(tutor, undefined, "?batchId=other"))).status).toBe(404);
      const batch = await (await queue(req(admin, undefined, "?batchId=" + batchId))).json();
      expect(batch.terms).toHaveLength(2);
      expect(batch.work).toHaveLength(1);
      const f = batch.work[0].files[0];
      async function screen(segment: string, ...labels: string[]) {
        const initialData = await (await queue(req(tutor, undefined, "?"))).json();
        const html = renderToStaticMarkup(
          createElement(PortfolioScreen, { hash: "#review-portfolio" + segment, initialData }),
        );
        for (const label of labels) expect(html).toContain(label);
      }
      const id = "?id=" + batch.work[0].submissionId;
      await screen("", "Needs review", "Pending review", "Open portfolio");
      await screen("/reviewed", "No reviewed submissions yet");
      await screen("/details" + id, "Portfolio submission", "My walkthrough", "Learning goal", "example.pdf");
      await screen(
        "/viewer" + id + "&file=" + f.id,
        "Download",
        "example.pdf",
        "Evaluate &amp; review",
        "Zoom",
      );

      expect(f.data).toBeUndefined();
      const file = path + "&version=1&file=" + f.id;
      expect(await (await queue(req(tutor, undefined, file))).text()).toBe("%PDF-test");
      const download = await queue(req(tutor, undefined, file + "&download=1"));
      expect(download.headers.get("content-disposition")).toMatch(/^attachment.*example.pdf/);
      expect(await download.text()).toBe("%PDF-test");
      expect((await queue(req(tutor, undefined, file.replace(termId, "other")))).status).toBe(404);
      const form = {
        termId,
        taskId,
        version: 1,
        action: "draft",
        scores: [4, 3, 3],
        feedback: "Private note",
      };
      expect((await review(req(tutor, form))).status).toBe(200);
      await screen("", "Under review");
      await screen("/evaluate" + id, "Review rubric", "Private note", "10 / 12", "Submit feedback");
      expect(await (await read(req(parent))).text()).not.toContain("Private note");
      const publish = { ...form, feedback: "Shared", action: "publish" };
      expect((await review(req(tutor, { ...publish, scores: [0, 3, 4] }))).status).toBe(422);
      expect((await review(req(tutor, publish))).status).toBe(200);
      await screen("/sent" + id, "Feedback submitted", "Feedback shared", "Shared", "10 / 12");
      await screen("/reviewed", "Open portfolio", "Reviewed");
      expect((await review(req(tutor, publish))).status).toBe(409);
      expect(await (await read(req(parent))).json()).toMatchObject({
        submission: { review: { feedback: "Shared", scores: [4, 3, 3] } },
      });
      await write(req(parent, { ...entry, action: "save_draft" }));
      expect((await (await queue(req(tutor))).json()).work).toHaveLength(1);
      await write(req(parent, { ...entry, note: "New version", changes: "Shorter plan" }));
      expect(
        (await (await queue(req(admin))).json()).work.map((w: { version: number }) => w.version),
      ).toEqual([2, 1]);
      await screen(
        "/history" + id,
        "What changed in V2",
        "Your feedback on V1",
        "Shorter plan",
        "Shared",
        "Review V2",
      );
      await screen("", "Resubmitted");
      const enrolledAt = new Date(Date.now() - 60_000);
      await commerce.withDatabase(async db => {
        await db.collection("enrollments").updateOne({ id: termId }, { $set: { enrolledAt, paymentPlan: "FULL" } });
        await db.collection("course_progress").insertOne({ studentId, courseId, enrollmentId: termId,
          totalWeeks: 1, milestones: [{ weekNumber: 1, completed: true }] });
      });
      await schools.withDatabase(async db => {
        const dash = tutorDashboardDb(db);
        await dash.collection("class_sessions").insertOne({ id: "cert-class", batchId, courseId, status: "COMPLETED", endsAt: new Date() });
        await dash.collection("class_attendance").insertOne({ studentId, batchId, courseId, classId: "cert-class", status: "PRESENT" });
      });
      const certStatus = async () => (await (await certification(req(admin, undefined, "?" + new URLSearchParams({ studentId, id: termId })))).json()).status;
      const final = { ...entry, taskId: finalPortfolioTaskId };
      expect((await write(req(parent, final))).status).toBe(200);
      expect(await certStatus()).toBe("Waiting for teacher");
      expect((await review(req(tutor, { ...publish, taskId: finalPortfolioTaskId }))).status).toBe(200);
      expect(await certStatus()).toBe("Ready to issue");
      expect((await write(req(parent, { ...final, note: "Revised final work" }))).status).toBe(200);
      expect(await certStatus()).toBe("Waiting for teacher");
      await commerce.withDatabase(async (db) => {
        const work = db.collection("build_submissions");
        expect((await work.indexes()).some((i) => i.unique && i.name === "portfolio_versions")).toBe(true);
        const plan = await work
          .find({ batchId, studentId, termId, taskId })
          .sort({ version: -1 })
          .explain("executionStats");
        expect(JSON.stringify(plan.queryPlanner.winningPlan)).toContain("IXSCAN");
      });
    } finally {
      await Promise.all([commerce.disconnect(), schools.disconnect()]);
    }
  },
  60000,
);
