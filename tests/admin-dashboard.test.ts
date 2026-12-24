import { POST as issue } from "@backend/app/api/admin/tutor-invites/route";
import { POST as activate } from "@backend/app/api/auth/tutor-invite/route";
import { adminDashboardDb } from "../backend/database/admin-dashboard";
import { retrySignupEmail } from "../backend/notifications/signup-retry";
import { graphMailer } from "../backend/notifications/graph-mailer";
import { POST as signup } from "../backend/app/api/auth/signup/route";
import { POST as signIn } from "../backend/app/api/auth/login/route";
import { GET as account } from "../backend/app/api/auth/me/route";
import { POST as addStudent } from "../backend/app/api/students/route";
import { hashPassword } from "../backend/auth/crypto";
import { portalDestination } from "../frontend/src/lib/auth-redirect";
import { POST as triggerJob, GET as cronStatus } from "../backend/app/api/cron/route";
import { globalCronEngine } from "../backend/cron/engine";
import { proxy } from "../backend/middleware";
import { GET as dashboard } from "../backend/app/api/admin/route";
import { GET as batches } from "../backend/app/api/tutor/batches/route";
import { GET as videos } from "../backend/app/api/tutor/videos/route";
import { POST as assess } from "../backend/app/api/tutor/assessments/route";
import { GET as questions, POST as ask } from "../backend/app/api/learning/tutor-question/route";
import { POST as callback } from "../backend/app/api/school-pack/route";
import { POST as checkout } from "../backend/app/api/cashfree/order/route";
import { defaultDispatcher } from "../backend/notifications/dispatcher";
import { cashfreeClient } from "../backend/payments/cashfree";
import { it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, POST, PATCH } from "../backend/app/api/admin/[module]/route";
import { GET as own, POST as submit } from "../backend/app/api/tutor/requests/route";
import { dbRouter } from "../backend/database/client";
import { MongoDatabaseDriver } from "../backend/database/drivers/mongo-driver";
import { createTestSession } from "./fixtures";
import { GET as adminHome } from "../backend/app/api/admin/home/route";

function request(token: string, method = "GET", body?: object, query = "") {
  return new NextRequest("https://example.test/api/admin/dashboard" + query, { method,
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: body && JSON.stringify(body) });
}
const context = (name: string) => ({ params: Promise.resolve({ module: name }) });
const login = (userId: string, role: "SUPER_ADMIN" | "TUTOR" | "PARENT") =>
  createTestSession({ userId, role, username: userId, fullName: userId, email: userId + "@example.test" });

it("requires a super admin and rejects cross-site mutations", async () => {
  expect((await GET(request(""), context("dashboard"))).status).toBe(401);
  const parent = await login("parent-admin-test", "PARENT");
  expect((await GET(request(parent), context("finance"))).status).toBe(403);
  const admin = await login("admin-test", "SUPER_ADMIN");
  const mutation = request(admin, "POST", {});
  mutation.headers.set("origin", "https://another.test");
  expect((await POST(mutation, context("schools"))).status).toBe(403);
  expect((await GET(request(admin), context("users"))).status).toBe(404);
  expect((await GET(request(admin, "GET", undefined, "?limit=200"), context("orders"))).status).toBe(400);
});

const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
it.skipIf(!uri)("onboards a tutor, reviews requests once and reconciles payments", async () => {
  if (!uri?.match(/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/)) throw Error("Disposable database required.");
  const driver = new MongoDatabaseDriver(uri.replace("thinkova_class_test", "thinkova_admin_test"));
  dbRouter.registerDriver("admin-test", driver);
  dbRouter.setDomainRoute("schools", "admin-test");
  dbRouter.setDomainRoute("commerce", "admin-test");
  try {
    const admin = await login("admin", "SUPER_ADMIN");
    const tutor = await login("teacher", "TUTOR");
    const write = (route: string, body: object, method = "POST") =>
      (method === "POST" ? POST : PATCH)(request(admin, method, body), context(route));
    const read = async (route: string) => (await GET(request(admin), context(route))).json();
    await driver.withDatabase(async db => {
      await db.collection("tracks").insertOne({ id: "robotics", name: "Robotics", status: "ACTIVE" });
      await db.collection("payments").insertOne({ id: "p", amountInPaise: 50000, status: "REFUNDED", secret: "private" });
      await db.collection("refunds").insertOne({ amountInPaise: 10000, status: "COMPLETED" });
    });
    expect((await read("finance")).netCollectedPaise).toBe(40000);
    expect((await read("payments")).items[0]).not.toHaveProperty("secret");
    const school = await (await write("schools", { officialName: "Pilot", city: "Pune", state: "MH", board: "CBSE", labCapacity: 20 })).json();
    expect(school).toMatchObject({ ok: true, success: true, status: "success", code: "OK" });
    expect(school.schoolUid).toMatch(/^TH-/);
    const registration = { officialName: "Pilot", city: "Pune", state: "MH", board: "CBSE", labCapacity: 20, registrationKey: "pilot-1" };
    expect(await (await write("schools", registration)).json()).toEqual(school);
    expect((await write("schools", { ...registration, city: "Delhi" })).status).toBe(409);
    expect((await write("schools", { ...registration, labCapacity: 22 })).status).toBe(409);
    expect((await write("schools", { ...registration, registrationKey: "x".repeat(101) })).status).toBe(400);
    await driver.upsert("payments", { id: "p2", amountInPaise: 900, status: "SUCCESS", paidAt: new Date() });
    await driver.upsert("refunds", { id: "r2", amountInPaise: 500, status: "PROCESSING" });
    const finance = await read("finance");
    expect(finance.netCollectedPaise).toBe(40900);
    expect(finance.pendingRefunds.paise).toBe(500);
    const page = async (query: string) => (await GET(request(admin, "GET", undefined, query), context("payments"))).json();
    const first = await page("?limit=1");
    const next = await page("?limit=1&cursor=" + encodeURIComponent(first.nextCursor));
    expect([first.items[0].id, next.items[0].id]).toEqual(["p", "p2"]);
    expect(next.nextCursor).toBeNull();
    expect((await write("schools", { id: school.id, status: "ACTIVE" }, "PATCH")).status).toBe(200);
    const linked = await (await write("tutors", { userId: "teacher", fullName: "Tutor", phone: "1234567890" })).json();
    expect((await own(request(tutor))).status).toBe(403);
    expect((await write("tutors", { id: linked.id, backgroundVerified: true, status: "ACTIVE" }, "PATCH")).status).toBe(200);
    const course = { id: "rover", trackId: "robotics", title: "Rover", price: 5499, weeks: 6,
      minGrade: 5, maxGrade: 7, summary: "Learn robotics", whatTheyBuild: "A rover" };
    expect(await (await batches(request(admin))).json()).toMatchObject({ tutor: null, batches: [], roster: [] });
    expect(await (await batches(request(tutor))).json()).toMatchObject({ activeBatch: null, roster: [] });
    expect(await (await videos(request(tutor))).json()).toMatchObject({ courseId: null, courses: [], weeklyPlan: [] });
    const proposal = await (await submit(request(tutor, "POST", { kind: "COURSE", course }))).json();
    const decide = () => write("requests", { id: proposal.id, status: "APPROVED", decisionNote: "Reviewed" }, "PATCH");
    await driver.withDatabase(async db => {
      const adminDb = adminDashboardDb(db);
      expect(adminDb.databaseName).not.toBe(db.databaseName);
      expect(await adminDb.collection("admin_requests").countDocuments({ id: proposal.id })).toBe(1);
      await db.collection("tutors").updateOne({ id: linked.id }, { $set: { status: "INACTIVE" } });
      expect((await decide()).status).toBe(409);
      expect(await adminDb.collection("admin_requests").countDocuments({ id: proposal.id, status: "PENDING" })).toBe(1);
      await db.collection("tutors").updateOne({ id: linked.id }, { $set: { status: "ACTIVE" } });
    });
    const responses = await Promise.all([decide(), decide()]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
    expect((await read("courses")).items[0].secondPartFormatted).toBe("₹2,999");
    expect((await write("courses", { id: "rover", expectedPrice: 5499, price: 5999 }, "PATCH")).status).toBe(200);
    expect((await write("courses", { id: "rover", expectedPrice: 5499, price: 5000 }, "PATCH")).status).toBe(409);
    const batch = await (await write("batches", { schoolId: school.id, tutorId: linked.id, batchCode: "B1",
      startDate: "2027-01-01", level5Date: "2027-02-01", demoDayDate: "2027-03-01", gradeLevels: [6],
      startTime: "10:00", endTime: "11:00", dayOfWeek: "Friday", maxCapacity: 15 })).json();
    expect((await write("assignments", { batchId: batch.id, courseId: "rover", status: "ACTIVE" }, "PATCH")).status).toBe(200);
    await driver.withDatabase(async db => {
      await db.collection("schools").insertOne({ id: "generated", officialName: "Partner School (OLD)", schoolUid: "OLD", status: "ACTIVE" });
      await db.collection("batches").insertOne({ id: "old", tutorId: linked.id, schoolId: "generated" });
      await db.collection("students").insertOne({ id: "child", parentUserId: "family", fullName: "Learner" });
      await db.collection("enrollments").insertOne({ id: "e1", cohortBatchId: batch.id, courseId: "rover", status: "ENROLLED", studentId: "child" });
    });
    expect((await adminHome(request(tutor))).status).toBe(403);
    const home = await adminHome(request(admin));
    expect(home.status).toBe(200);
    expect(await home.json()).toMatchObject({ active: 1, revenue: 0, alerts: { refundsDue: 0 },
      enrollments: [{ name: "Learner", course: "Rover", batch: "B1" }] });
    expect(await (await adminHome(request(admin,"GET",undefined,"?q=learner"))).json())
      .toEqual({ results: [{ id: "child", label: "Learner", module: "students" }] });
    const overview = await batches(request(tutor,"GET",undefined,"?view=overview"));
    expect(overview.status).toBe(200);
    const data = await overview.json();
    expect(data.students).toEqual([{id:"child",name:"Learner",courseId:"rover",batchId:batch.id}]);
    expect(data.reviews).toEqual([]);
    expect(data.batches.map((b:{id:string})=>b.id)).toEqual([batch.id]);
    expect(data.roster).toBeUndefined();
    expect(data.offerings).toMatchObject([{batchId:batch.id,courseId:"rover",title:"Rover"}]);
    const cohort=(params:string)=>batches(request(tutor,"GET",undefined,"?batchId="+batch.id+"&"+params));
    const learners=await (await cohort("view=students&courseId=rover")).json();
    expect(learners.students).toMatchObject([{id:"child",name:"Learner"}]);
    expect(learners.students[0]).not.toHaveProperty("parentUserId");
    expect((await cohort("view=students&courseId=unassigned")).status).toBe(404);
    expect((await cohort("view=student&courseId=rover&studentId=other")).status).toBe(404);
    expect((await cohort("view=student&courseId=rover")).status).toBe(404);
    const detail=await cohort("view=student&courseId=rover&studentId=child");
    expect(await detail.json()).toMatchObject({student:{name:"Learner",id:"child"},open:0,attendance:{held:0,present:0}});
    expect(detail.headers.get("cache-control")).toContain("no-store");
    const summary = (token: string) => GET(request(token, "GET", undefined, "?enrollmentId=e1"), context("enrollment-overview"));
    expect((await summary(tutor)).status).toBe(403);
    expect(await (await summary(admin)).json()).toMatchObject({ student: { id: "child" }, school: { id: school.id },
      tutor: { id: linked.id }, course: { id: "rover" }, batch: { id: batch.id }, events: expect.any(Array) });
    expect((await read("workflows")).items).toEqual(expect.arrayContaining([expect.objectContaining({
      action: "REQUEST_APPROVED", targetId: proposal.id,
    })]));
    expect((await read("schools")).items.map((row: { id: string }) => row.id)).toEqual([school.id]);
    expect((await read("batches")).items.map((row: { id: string }) => row.id)).toEqual([batch.id]);
    expect((await batches(request(tutor, "GET", undefined, "?batchId=old"))).status).toBe(404);
    const query = "?batchId=" + batch.id;
    for (const token of [admin, tutor]) {
      expect(await (await batches(request(token, "GET", undefined, query))).json()).toMatchObject({
        tutor: { id: linked.id }, activeBatch: { schoolName: "Pilot" }, roster: [{ student: { id: "child" } }],
      });
    }
    const catalog = await (await videos(request(tutor, "GET", undefined, query))).json();
    expect(catalog.courseId).toBe("rover");
    expect(catalog.weeklyPlan).toHaveLength(6);
    expect((await videos(request(tutor, "GET", undefined, query + "&courseId=unassigned"))).status).toBe(403);
    const evaluation = { studentId: "child", cohortBatchId: batch.id, courseId: "rover", levelNumber: 1 };
    expect((await assess(request(tutor, "POST", evaluation))).status).toBe(422);
    const graded = await assess(request(tutor, "POST", { ...evaluation, attendance: "PRESENT", tutorScore: 4, tutorFeedback: "Reviewed" }));
    expect(graded.status).toBe(200);
    expect((await read("assessments")).items[0]).toMatchObject({ studentId: "child", tutorScore: 4 });
    const submitGrade = (levelNumber: number) => assess(request(tutor, "POST", {
      ...evaluation, levelNumber, attendance: "PRESENT", tutorScore: 4, tutorFeedback: "Reviewed",
    }));
    expect((await submitGrade(0)).status).toBe(422);
    expect((await submitGrade(999)).status).toBe(422);
    expect((await submitGrade(3)).status).toBe(200);
    expect((await submitGrade(1)).status).toBe(200);
    await driver.withDatabase(async (db) => {
      expect(await db.collection("assessments").countDocuments({ enrollmentId: "e1" })).toBe(2);
      expect(await db.collection("course_progress").findOne({ enrollmentId: "e1" })).toMatchObject({ currentWeek: 4, completionPercentage: 33 });
      await db.command({ collMod: "course_progress", validator: { completionPercentage: { $lt: 0 } } });
      try {
        expect((await submitGrade(2)).status).toBe(503);
        expect(await db.collection("assessments").countDocuments({ enrollmentId: "e1", levelNumber: 2 })).toBe(0);
      } finally {
        await db.command({ collMod: "course_progress", validator: {} });
      }
    });
    const family = await login("family", "PARENT");
    const post = await ask(request(family, "POST", { studentId: "child", courseId: "rover", questionText: "How does it turn?" }));
    expect(post.status).toBe(200);
    const { question } = await post.json();
    expect(question.tutorReply).toBeUndefined();
    expect((await (await questions(request(tutor, "GET", undefined, "?all=true"))).json()).questions).toHaveLength(1);
    const answer = { action: "reply", questionId: question.id, message: "Check the motor speeds." };
    expect((await ask(request(await login("unlinked", "TUTOR"), "POST", answer))).status).toBe(403);
    expect((await ask(request(tutor, "POST", answer))).status).toBe(200);
    const history = await questions(request(family, "GET", undefined, "?studentId=child&courseId=rover"));
    expect((await history.json()).questions[0].tutorReply.message).toBe(answer.message);
    const doubtSummary = await (await questions(request(family,"GET",undefined,"?studentId=child&summary=true"))).json();
    expect(doubtSummary.latest).toMatchObject({id:question.id,status:"answered",tutorReply:{message:answer.message}});
    expect(doubtSummary.latest.messages).toBeUndefined();
    const follow = {action:"followup",studentId:"child",questionId:question.id,message:"Which motor?",revision:1};
    expect((await ask(request(await login("other","PARENT"),"POST",follow))).status).toBe(403);
    const attempts = await Promise.all([1,2].map(()=>ask(request(family,"POST",follow))));
    expect(attempts.map(r=>r.status).sort()).toEqual([200,409]);
    const inbox = await (await questions(request(tutor,"GET",undefined,"?all=true"))).json();
    expect(inbox.questions[0]).toMatchObject({status:"submitted",revision:2});
    expect((await ask(request(tutor,"POST",answer))).status).toBe(409);
    expect((await ask(request(tutor,"POST",{...answer,message:"Left motor.",revision:2,resolve:false}))).status).toBe(200);
    const updated = await (await questions(request(family,"GET",undefined,"?studentId=child&courseId=rover"))).json();
    expect(updated.questions[0].status).toBe("waiting");
    expect(updated.questions[0].messages.map((m:{message:string})=>m.message)).toEqual([question.questionText,answer.message,follow.message,"Left motor."]);
    const closed=await (await ask(request(family,"POST",{...follow,action:"resolve",revision:3}))).json();
    expect(closed.question).toMatchObject({status:"answered",resolvedBy:question.studentName});
    const reopened=await (await ask(request(tutor,"POST",{action:"reopen",questionId:question.id,revision:4}))).json();
    expect(reopened.question).toMatchObject({status:"submitted",resolvedAt:null,revision:5});
    expect(reopened.question.messages).toHaveLength(4);
    expect((await write("assignments", { batchId: batch.id, courseId: "rover", status: "INACTIVE" }, "PATCH")).status).toBe(200);
    expect((await (await videos(request(tutor, "GET", undefined, query))).json()).courses).toEqual([]);
    expect(await (await batches(request(tutor))).json()).toMatchObject({ roster: [], assessments: [] });
    expect((await (await questions(request(tutor, "GET", undefined, "?all=true"))).json()).questions).toEqual([]);
    expect((await submit(request(tutor, "POST", { kind: "LEAVE", startDate: "2027-01-02", endDate: "2027-01-03", reason: "Travel" }))).status).toBe(200);
    expect((await read("overview")).pendingRequests).toBe(1);
    expect((await read("audit")).items.length).toBeGreaterThan(5);
    expect((await (await own(request(tutor))).json()).items).toHaveLength(2);
  } finally {
    dbRouter.setDomainRoute("schools", "memory");
    dbRouter.setDomainRoute("commerce", "memory");
    await driver.disconnect();
  }
}, 60000);

it.skipIf(!uri)("deduplicates concurrent callbacks, fails closed and prevents checkout school creation", async () => {
  if (!uri?.match(/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/)) throw Error("Local Mongo required");
  const driver = new MongoDatabaseDriver(uri.replace("thinkova_class_test", "registry_test"));
  dbRouter.registerDriver("registry-test", driver);
  dbRouter.setDomainRoute("schools", "registry-test");
  dbRouter.setDomainRoute("commerce", "registry-test");
  vi.stubEnv("SCHOOL_PACK_WEBHOOK_URL", "https://example.test/fixture");
  const webhook = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", webhook);
  const send = vi.spyOn(defaultDispatcher, "sendEmail").mockResolvedValue({ status: "SENT" } as never);
  const submitLead = (city = "Pune", key = "pilot") => callback(new Request("https://example.test/api/school-pack", {
    method: "POST", headers: key ? { "Idempotency-Key": key } : {},
    body: JSON.stringify({ name: "Test Teacher", schoolName: "Pilot", city, phone: "9876543210" }),
  }));
  try {
    const results = await Promise.all(Array.from({ length: 12 }, () => submitLead()));
    expect(results.map(row => row.status)).toEqual(Array(12).fill(200));
    const leads = await Promise.all(results.map(row => row.json()));
    const leadId = leads[0].leadId;
    expect(new Set(leads.map(row => row.leadId)).size).toBe(1);
    expect((await (await submitLead("PUNE", "")).json()).leadId).toBe(leadId);
    expect((await submitLead("Delhi")).status).toBe(409);
    expect((await submitLead("Delhi", "x".repeat(101))).status).toBe(400);
    vi.spyOn(driver, "transaction").mockRejectedValueOnce(new Error("simulated outage"));
    expect((await submitLead("Delhi", "other")).status).toBe(503);
    expect(send).toHaveBeenCalledTimes(1);
    expect(webhook).toHaveBeenCalledTimes(1);
    expect(await driver.count("school_leads")).toBe(1);
    expect(await driver.count("schools")).toBe(0);
    const admin = await login("registrar", "SUPER_ADMIN");
    const parent = await login("parent", "PARENT");
    expect((await GET(request(parent), context("school-leads"))).status).toBe(403);
    const invalid = await POST(request(admin, "POST", {}), context("schools"));
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({ ok: false, success: false, status: "error", code: "VALIDATION_ERROR", issues: { city: expect.any(Array) } });
    const register = (city: string) => POST(request(admin, "POST", {
      officialName: "Pilot", city, state: "MH", board: "CBSE", labCapacity: 25, leadId,
    }), context("schools"));
    expect((await register("Delhi")).status).toBe(409);
    expect(await driver.count("schools")).toBe(0);
    expect(await driver.count("audit_events", { action: "SCHOOL_CREATED" })).toBe(0);
    expect(await driver.count("school_registrations", { schoolUid: { $exists: true } })).toBe(0);
    const school = await (await register("Pune")).json();
    expect(school.schoolUid).toMatch(/^TH-/);
    expect(await driver.count("school_leads", { schoolId: school.id, status: "LINKED" })).toBe(1);
    expect((await (await register("PUNE")).json()).id).toBe(school.id);
    const search = (code: string) => GET(request(admin, "GET", undefined, "?schoolUid=" + code), context("schools"));
    expect((await (await search(school.schoolUid.toLowerCase())).json()).items).toHaveLength(1);
    expect((await (await search("MISSING")).json()).items).toHaveLength(0);
    await driver.upsert("courses", { id: "ai-study-helper", price: 4499, status: "ACTIVE" });
    vi.spyOn(cashfreeClient, "isConfigured").mockReturnValue(true);
    const order = (schoolUid: string) => checkout(request(parent, "POST", {
      schoolUid, grade: 6, parentName: "Test Parent", parentEmail: "p@example.test", parentPhone: "9876543210", studentName: "Child",
      termsAccepted: true, courseId: "ai-study-helper",
    }));
    expect((await order("UNKNOWN")).status).toBe(422);
    expect((await order("unknown")).status).toBe(422);
    expect((await order(school.schoolUid)).status).toBe(409);
    const approve = (token: string) => PATCH(request(token, "PATCH", {
      id: school.id, status: "ACTIVE", expectedStatus: "PENDING",
    }), context("schools"));
    expect((await approve(parent)).status).toBe(403);
    const decisions = await Promise.all([approve(admin), approve(admin)]);
    expect(decisions.map(result => result.status).sort()).toEqual([200, 409]);
    expect(await driver.count("audit_events", { targetId: school.id, action: "SCHOOLS_ACTIVE" })).toBe(1);
    expect((await order(school.schoolUid)).status).toBe(409);
    expect(await driver.count("school_code_reviews")).toBe(1);
    expect(await driver.count("schools")).toBe(1);
    for (const name of ["batches", "students", "orders", "enrollments"]) expect(await driver.count(name)).toBe(0);
    expect(webhook).toHaveBeenCalledTimes(1);

    const combined = (key: string) => callback(new Request("https://example.test/api/school-pack", {
      method: "POST", headers: { "Idempotency-Key": "retry" },
      body: JSON.stringify({ registrationKey: key, name: "Test Teacher", schoolCity: "Pilot, Delhi",
        phone: "+91 98765 43210", email: "teacher@example.test" }),
    }));
    expect((await combined("conflict")).status).toBe(400);
    webhook.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const first = await (await combined("retry")).json();
    expect(first.emailNotice).toBeDefined();
    await Promise.all(Array.from({ length: 8 }, () => combined("retry")));
    expect(webhook).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenCalledTimes(3);
    expect(await driver.count("school_leads", { id: first.leadId, "delivery.webhook": "SENT",
      "attempts.webhook": 2, "attempts.team": 1, "attempts.principal": 1 })).toBe(1);

    send.mockResolvedValueOnce({ status: "FAILED" } as never);
    await submitLead("Mumbai", "mail-retry");
    await submitLead("Mumbai", "mail-retry");
    expect(send).toHaveBeenCalledTimes(5);
    expect(webhook).toHaveBeenCalledTimes(4);
    webhook.mockRejectedValueOnce(new Error("ambiguous timeout"));
    await submitLead("Kochi", "timeout");
    await submitLead("Kochi", "timeout");
    expect(webhook).toHaveBeenCalledTimes(5);
    expect(await driver.count("school_leads", { "delivery.webhook": "UNKNOWN" })).toBe(1);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    dbRouter.setDomainRoute("schools", "memory");
    dbRouter.setDomainRoute("commerce", "memory");
    await driver.disconnect();
  }
}, 60000);

it("selects one job only after authorization, without dispatching live messages", async () => {
  vi.stubEnv("CRON_SECRET", "test-only");
  const id = "job.recording_delivery";
  const url = "https://example.test/api/cron";
  const headers = { authorization: "Bearer test-only" };
  const run = vi.spyOn(globalCronEngine, "runJobNow").mockResolvedValue({} as never);
  try {
    const post = (body: object) => triggerJob(new Request(url, { method: "POST", headers, body: JSON.stringify(body) }));
    expect((await triggerJob(new Request(url, { method: "POST" }))).status).toBe(401);
    expect((await post({ jobId: "unknown" })).status).toBe(404);
    expect((await post({ jobId: id, runAll: true })).status).toBe(400);
    expect(globalCronEngine.getAllJobs()).toHaveLength(0);
    expect((await post({ jobId: id })).status).toBe(200);
    expect((await cronStatus(new Request(url + "?run=true&jobId=" + id, { headers }))).status).toBe(200);
    expect(globalCronEngine.getAllJobs().map(j => j.id)).toEqual([id]);
    expect(run.mock.calls).toEqual([[id], [id]]);
  } finally {
    run.mockRestore();
    globalCronEngine.removeJob(id);
    vi.unstubAllEnvs();
  }
});

it("checks the live session in the admin handler even after a valid middleware signature", async () => {
  const token = await createTestSession({ userId: "revoked-admin", role: "SUPER_ADMIN", email: "a@example.test",
    username: "admin", fullName: "Test Admin" });
  const req = new NextRequest("https://example.test/api/admin", { headers: { authorization: "Bearer " + token } });
  const lookup = vi.spyOn(dbRouter, "get");
  try {
    expect((await proxy(req)).status).toBe(200);
    expect(lookup).not.toHaveBeenCalled();
    lookup.mockResolvedValueOnce(null);
    expect((await dashboard(req)).status).toBe(401);
    expect(lookup).toHaveBeenCalledTimes(1);
  } finally { lookup.mockRestore(); }
});

it.skipIf(!uri)("returns 503 during Mongo disconnect and retries the same lead once after recovery", async () => {
  const port = uri?.match(/^mongodb:\/\/127\.0\.0\.1:(\d+)\/thinkova_class_test\?directConnection=true$/)?.[1];
  if (!port) throw Error("Disposable Mongo required.");
  const { createServer, createConnection } = await import("node:net");
  const connections = new Set<import("node:net").Socket>();
  let offline = false;
  const proxy = createServer(client => {
    if (offline) return client.destroy();
    const upstream = createConnection(Number(port), "127.0.0.1");
    connections.add(client);
    client.on("error", () => client.destroy()).on("close", () => {
      connections.delete(client);
      upstream.destroy();
    });
    upstream.on("error", () => upstream.destroy()).on("close", () => client.destroy());
    client.pipe(upstream).pipe(client);
  });
  await new Promise<void>((resolve, reject) => {
    proxy.once("error", reject);
    proxy.listen(0, "127.0.0.1", resolve);
  });
  const address = proxy.address();
  if (!address || typeof address === "string") throw Error("Missing test port");
  const driver = new MongoDatabaseDriver('mongodb://127.0.0.1:' + address.port + '/registry_recovery?directConnection=true');
  dbRouter.registerDriver("registry-recovery", driver);
  dbRouter.setDomainRoute("schools", "registry-recovery");
  vi.stubEnv("SCHOOL_PACK_WEBHOOK_URL", "");
  const send = vi.spyOn(defaultDispatcher, "sendEmail").mockResolvedValue({ status: "SENT" } as never);
  const submit = () => callback(new Request("https://example.test/api/school-pack", {
    method: "POST", headers: { "Idempotency-Key": "recovery" },
    body: JSON.stringify({ schoolName: "Recovery School", city: "Pune", name: "Test Teacher", phone: "9876543210" }),
  }));
  try {
    expect((await driver.ping()).ok).toBe(true);
    offline = true;
    for (const client of connections) client.destroy();
    const unavailable = await submit();
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toMatchObject({ ok: false, status: "error", code: "SERVICE_UNAVAILABLE" });
    expect(send).not.toHaveBeenCalled();
    offline = false;
    expect((await driver.ping()).ok).toBe(true);
    expect(await driver.count("school_registrations")).toBe(0);
    const saved = await submit();
    expect(saved.status).toBe(200);
    expect(await (await submit()).json()).toMatchObject({ duplicate: true, leadId: (await saved.json()).leadId });
    expect(await driver.count("school_leads")).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    offline = false;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    dbRouter.setDomainRoute("schools", "memory");
    await driver.disconnect();
    for (const client of connections) client.destroy();
    proxy.close();
  }
}, 45000);

it("rejects self-assigned admin roles and separates dashboard redirects", async () => {
  for (const role of ["admin", "SUPER_ADMIN", "SCHOOL_ADMIN"]) {
    expect((await signup(request("", "POST", { role }))).status).toBe(403);
  }
  expect(portalDestination("/tutor", "/tell-us-child")).toBe("/tutor");
  expect(portalDestination("/tutor-pending", "/tutor")).toBe("/tutor-pending");
  expect(portalDestination("/admin", "/tell-us-child")).toBe("/admin");
  expect(portalDestination("/admin", "/admin/recordings")).toBe("/admin/recordings");
  expect(portalDestination("/admin", "/admin/schools")).toBe("/admin/schools");
  expect(portalDestination("/who-is-learning", "/tutor")).toBe("/who-is-learning");
});

it.skipIf(!uri)("restricts tutor provisioning to verified one-time management invitations", async () => {
  if (!uri?.match(/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/)) throw Error("Local Mongo required.");
  const schools = new MongoDatabaseDriver(uri.replace("thinkova_class_test", "signup_schools"));
  const commerce = new MongoDatabaseDriver(uri.replace("thinkova_class_test", "signup_commerce"));
  dbRouter.registerDriver("signup-schools", schools);
  dbRouter.registerDriver("signup-commerce", commerce);
  dbRouter.setDomainRoute("schools", "signup-schools");
  dbRouter.setDomainRoute("commerce", "signup-commerce");
  const mail = vi.spyOn(defaultDispatcher, "sendEmail").mockResolvedValue({ status: "SENT" } as never);
  const wa = vi.spyOn(defaultDispatcher, "sendWhatsApp").mockResolvedValue({ status: "SENT" } as never);
  const payload = { fullName: "Tutor Example", phone: "9876543210", email: "teach@example.test",
    password: "fixture-only-password", role: "tutor", whatsappUpdates: true };
  const enter = (portal: string) => signIn(request("", "POST", { identifier: payload.email, password: payload.password, portal }));
  try {
    expect((await signup(request("", "POST", payload))).status).toBe(403);
    const admin = await login("registrar","SUPER_ADMIN");
    const fields={fullName:payload.fullName,email:payload.email,phone:payload.phone,backgroundVerified:true};
    expect((await issue(request(await login("family","PARENT"),"POST",fields))).status).toBe(403);
    expect((await issue(request(admin,"POST",{...fields,backgroundVerified:false}))).status).toBe(400);
    const first=await issue(request(admin,"POST",fields));
    expect(first.status).toBe(200);
    const pending=await schools.withDatabase(db=>db.collection("tutors").findOne({email:fields.email}));
    expect(pending).toMatchObject({status:"INACTIVE",invitePending:true});
    expect(await commerce.withDatabase(db=>db.collection("users").findOne({email:fields.email}))).toBeNull();
    const details={fullName:fields.fullName,email:fields.email,code:(await first.json()).code,password:payload.password,subject:"Science",availability:"Mondays",accepted:true};
    const second=await issue(request(admin,"POST",fields));
    expect((await activate(request("","POST",details))).status).toBe(403);
    details.code=(await second.json()).code;
    expect((await activate(request("","POST",{...details,email:"wrong@example.test"}))).status).toBe(403);
    expect((await activate(request("","POST",{...details,fullName:"Someone else"}))).status).toBe(403);
    const result=await activate(request("","POST",details));
    expect(result.status).toBe(201);
    expect(result.headers.get("set-cookie")).toBeNull();
    expect((await activate(request("","POST",details))).status).toBe(403);
    expect((await issue(request(admin,"POST",fields))).status).toBe(409);
    const user = await commerce.withDatabase(db => db.collection("users").findOne({ email: payload.email }));
    expect(user?.role).toBe("TUTOR");
    const profile = await schools.withDatabase(db => db.collection("tutors").findOne({ userId: user?.id }));
    expect(profile).toMatchObject({ id:pending?.id,status: "ACTIVE", backgroundVerified: true, email: payload.email });
    expect(profile).not.toHaveProperty("passwordHash");
    expect(await commerce.count("students")).toBe(0);
    expect(mail).not.toHaveBeenCalled();
    expect(wa).not.toHaveBeenCalled();
    await schools.update("tutors",profile!.id,{status:"INACTIVE",backgroundVerified:false});
    expect((await enter("tutor")).status).toBe(403);
    await commerce.update("users", "registrar", { passwordHash: hashPassword(payload.password) });
    const adminLogin = await signIn(request("", "POST", { identifier: "registrar@example.test", password: payload.password }));
    expect(adminLogin.status).toBe(403);
    expect(adminLogin.headers.get("set-cookie")).toBeNull();
    const approve = (token: string) => PATCH(request(token, "PATCH", { id: profile?.id, expectedStatus: "INACTIVE",
      status: "ACTIVE", backgroundVerified: true }), context("tutors"));
    expect((await approve(await login("family", "PARENT"))).status).toBe(403);
    expect((await approve(admin)).status).toBe(200);
    expect((await approve(admin)).status).toBe(409);
    expect((await enter("admin")).status).toBe(403);
    expect((await enter("student")).status).toBe(403);
    const approved = await enter("tutor");
    expect((await approved.json()).redirectTo).toBe("/tutor");
    const token = approved.headers.get("set-cookie")!.split(";")[0]!.split("=")[1]!;
    expect((await account(request(token))).status).toBe(200);
    expect((await batches(request(token))).status).toBe(200);
    expect((await addStudent(request(token, "POST", { fullName: "Child", currentGrade: 6 }))).status).toBe(403);
    expect((await checkout(request(token, "POST", {}))).status).toBe(403);
    expect((await dashboard(request(token))).status).toBe(403);
    expect(await commerce.count("students")).toBe(0);
    expect(await schools.count("tutors")).toBe(1);
    expect((await PATCH(request(admin, "PATCH", { id: profile?.id, status: "INACTIVE", backgroundVerified: false }),
      context("tutors"))).status).toBe(200);
    expect((await account(request(token))).status).toBe(401);
    expect((await enter("tutor")).status).toBe(403);
  } finally {
    vi.restoreAllMocks();
    dbRouter.setDomainRoute("schools", "memory");
    dbRouter.setDomainRoute("commerce", "memory");
    await Promise.all([schools.disconnect(), commerce.disconnect()]);
  }
}, 60000);

it.skipIf(!uri)("claims a rejected signup email once and holds uncertain sends for review", async () => {
  if (!uri?.startsWith("mongodb://127.0.0.1:")) throw Error("Local Mongo required.");
  const driver = new MongoDatabaseDriver(uri.replace("thinkova_class_test", "retry_commerce_" + crypto.randomUUID().slice(0, 8)));
  dbRouter.registerDriver("retry-commerce", driver);
  dbRouter.setDomainRoute("commerce", "retry-commerce");
  vi.stubEnv("ENABLE_EMAIL_FAILOVER", "false");
  vi.spyOn(graphMailer, "isConfigured").mockReturnValue(true);
  const reject = { code: "MailboxNotEnabledForRESTAPI" };
  const throttled = { statusCode: 429, headers: new Headers({ "Retry-After": "480" }) };
  const send = vi.spyOn(graphMailer, "sendEmail").mockRejectedValueOnce(throttled)
    .mockResolvedValueOnce({ sentAt: new Date(), messageId: "test" } as never)
    .mockRejectedValueOnce(reject).mockRejectedValue(new Error("lost ack"));
  try {
    await driver.withDatabase(async db => {
      const email = "signup@example.test";
      await db.collection("users").insertOne({ id: "u1", role: "TUTOR", email });
      const dispatch = () => defaultDispatcher.sendEmail({ to: email, subject: "Test", text: "Hello", html: "<p>Hello</p>",
        metadata: { event: "TUTOR_APPLICATION", userId: "u1" } });
      const first = await dispatch();
      const later = new Date(Date.now() + 600_000);
      await retrySignupEmail(db, new Date(Date.now() + 360_000));
      expect(send).toHaveBeenCalledTimes(1);
      await Promise.all(Array.from({ length: 12 }, () => retrySignupEmail(db, later)));
      expect(send).toHaveBeenCalledTimes(2);
      expect(await db.collection("notifications").findOne({ id: first.id })).toMatchObject({ status: "SENT", retryAttempts: 1 });
      const second = await dispatch();
      await retrySignupEmail(db, later);
      await retrySignupEmail(db, later);
      expect(send).toHaveBeenCalledTimes(4);
      expect(await db.collection("notifications").findOne({ id: second.id })).toMatchObject({ status: "FAILED", retryOutcome: "REVIEW" });
    });
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    dbRouter.setDomainRoute("commerce", "memory");
    await driver.disconnect();
  }
}, 30000);
