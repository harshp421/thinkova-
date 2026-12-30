import { classCompletion } from "../backend/jobs/class-completion";
import { createTestSession } from "./fixtures";
import {POST as ticket} from "../backend/app/api/tutor/videos/upload/route";
import {POST as publish} from "../backend/app/api/tutor/videos/route";
import { tutorDashboardDb } from "../backend/database/tutor-dashboard";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { MongoDatabaseDriver } from "../backend/database/drivers/mongo-driver";
import { dbRouter } from "../backend/database/router/db-router";
import { hashPassword } from "../backend/auth/crypto";
import { POST as login } from "../backend/app/api/auth/login/route";
import { GET as list, POST as create } from "../backend/app/api/tutor/class-sessions/route";
import { POST as tutorJoin, PATCH as update } from "../backend/app/api/tutor/class-sessions/[classId]/route";
import { GET as history, POST as capture } from "../backend/app/api/tutor/class-sessions/[classId]/capture/route";
import { GET as tutorBatches } from "../backend/app/api/tutor/batches/route";
import { GET as attendance, PATCH as mark } from "../backend/app/api/tutor/class-sessions/[classId]/attendance/route";
import { GET as studentClasses, POST as join } from "../backend/app/api/learning/class-sessions/route";
import { createSessionToken, SESSION_COOKIE_NAME } from "../backend/lib/auth-session";
import { meetingLink } from "@shared/lib/class-session-schema";
import { GET as feedbackOptions, POST as sendFeedback } from "../backend/app/api/learning/feedback/route";
import { GET as adminFeedback, PATCH as reviewFeedback } from "../backend/app/api/admin/feedback/route";
import { GET as tutorFeedback } from "../backend/app/api/tutor/feedback/route";

describe("Meeting link policy", () => {
  it("accepts common provider links and configured custom hosts", () => {
    const examples = [
      ["https://meet.google.com/abc-defg-hij", "Google Meet"],
      ["https://us02web.zoom.us/j/123456789?pwd=join-code", "Zoom"],
      ["https://teams.microsoft.com/l/meetup-join/meeting-code/0", "Microsoft Teams"],
      ["https://example.webex.com/meet/classroom", "Webex"],
      ["https://meet.jit.si/ThinkOvaDemo", "Jitsi"],
      ["https://meeting-school.example/room", "Other meeting"],
    ];
    for (const [url, provider] of examples) {
      expect(meetingLink(url!, "meeting-school.example")?.provider).toBe(provider);
    }
  });

  it("rejects deceptive hosts, unsupported paths and credentials", () => {
    for (const url of [
      "https://meet.google.com.example/abc-defg-hij",
      "https://zoom.us@redirect.example/j/123456789",
      "https://meet.google.com/landing",
      "http://meet.google.com/abc-defg-hij",
      "https://meeting-school.example.evil.test/class",
      "https://meet.google.com:444/abc-defg-hij",
    ]) {
      expect(meetingLink(url, "meeting-school.example")).toBeNull();
    }
  });
});

const fixturePassword = await hashPassword("fixture-password-123");
const disposableUri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
if (disposableUri && !/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/.test(disposableUri)) {
  throw new Error("Class integration tests require a dedicated loopback test database.");
}

describe.skipIf(!disposableUri)("Tutor scheduling with a MongoDB replica set", () => {
  let driver: MongoDatabaseDriver;
  let commerce: MongoDatabaseDriver;
  let credentials: string;
  const unique = randomUUID();
  const user = {
    id: `user_${unique}`, fullName: "Fixture Tutor", username: "fixture-tutor",
    email: `${unique}@example.test`, role: "TUTOR", passwordHash: fixturePassword,
  };
  const batchId = `batch_${unique}`;
  const courseId = `course_${unique}`;
  const tutorId = `tutor_${unique}`;
  const body = {
    batchId, courseId, weekNumber: 2, title: "Robotics Lab",
    startsAt: "2030-12-10T12:30:00Z", endsAt: "2030-12-10T13:30:00Z",
    timezone: "Asia/Kolkata", meetingUrl: "https://meet.google.com/abc-defg-hij", prepNotes: "Bring questions.",
  };
  function req(method: string, url: string, payload?: object, authenticated = true, origin?: string) {
    return new NextRequest(`https://thinkova.test${url}`, {
      method,
      body: payload && JSON.stringify(payload),
      headers: {
        "Content-Type": "application/json",
        ...(authenticated ? { cookie: credentials } : {}),
        ...(origin ? { origin } : {}),
      },
    });
  }

  beforeAll(async () => {
    driver = new MongoDatabaseDriver(disposableUri!);
    commerce = new MongoDatabaseDriver(disposableUri!.replace("/thinkova_class_test?", "/thinkova_class_commerce_test?"));
    dbRouter.registerDriver("class_integration_test", driver);
    dbRouter.registerDriver("class_commerce_test", commerce);
    dbRouter.setDomainRoute("schools", "class_integration_test");
    dbRouter.setDomainRoute("commerce", "class_commerce_test");
    await commerce.withDatabase(db => db.collection("users").insertOne(user));
    await driver.withDatabase(async (db) => {
      await db.collection("tutors").insertOne({ id: tutorId, userId: user.id, status: "ACTIVE", backgroundVerified: true });
      await db.collection("batches").insertOne({ id: batchId, tutorId, batchCode: "CLASS-TEST" });
      await db.collection("courses").insertOne({ id: courseId, status: "ACTIVE", title: "Robotics" });
      await db.collection("batch_course_assignments").insertOne({ batchId, courseId, status: "ACTIVE" });
    });
    const reply = await login(req("POST", "/api/auth/login", { email: user.email, password: "fixture-password-123" }, false));
    expect(reply.status).toBe(200);
    expect((await reply.json()).redirectTo).toBe("/tutor");
    expect(reply.headers.get("set-cookie")).toContain("thinkova_session=");
    credentials = reply.headers.get("set-cookie")!.split(";")[0]!;
  });

  afterAll(async () => { await Promise.all([driver?.disconnect(), commerce?.disconnect()]); });

  it("persists elapsed live sessions once and exposes completion to admin, tutor and parent", async () => {
    const { closeEndedClasses } = await import("../backend/lib/class-completion");
    const now = new Date();
    const endsAt = new Date(+now - 1000);
    const startsAt = new Date(+now - 60_000);
    const ids = { ended: "ended-" + unique, unopened: "unopened-" + unique, live: "live-" + unique };
    await driver.withDatabase(async db => {
      const rows = tutorDashboardDb(db).collection<{ _id: string } & Record<string, unknown>>("class_sessions");
      await rows.insertMany(Object.entries(ids).map(([state, id]) => ({
        ...body, _id: id, id, tutorId, startsAt,
        endsAt: state === "live" ? new Date(+now + 3600_000) : endsAt,
        status: state === "unopened" ? "SCHEDULED" : "ONGOING", revision: 3,
        provider: "Google Meet", createdAt: startsAt, updatedAt: startsAt,
      })));
    });
    const testAccount = (role: "PARENT" | "SUPER_ADMIN" | "TUTOR", name: string) => createTestSession({
      userId: name + unique, email: name.replace(" ", "-").toLowerCase() + unique + "@example.test", fullName: name, username: name, role,
    });
    const [admin, parent, other, unrelatedTutor] = await Promise.all([
      testAccount("SUPER_ADMIN", "Completion admin"), testAccount("PARENT", "Completion parent"),
      testAccount("PARENT", "Unrelated parent"), testAccount("TUTOR", "Unrelated tutor"),
    ]);
    await driver.withDatabase(async db => {
      await db.collection("tutors").insertOne({ id: "unrelated-tutor-" + unique, userId: "Unrelated tutor" + unique, status: "ACTIVE" });
      await tutorDashboardDb(db).collection("class_feedback").createIndex({ studentId: 1, classId: 1 }, {
        name: "feedback_by_learner_class", unique: true,
      });
    });
    const studentId = "completion-" + unique;
    await commerce.withDatabase(async db => {
      await db.collection("students").insertOne({ id: studentId, parentUserId: "Completion parent" + unique, fullName: "Fixture Learner", currentGrade: 7 });
      await db.collection("enrollments").insertOne({
        id: "term-" + unique, studentId, courseId, cohortBatchId: batchId,
        paymentPlan: "FULL", status: "ENROLLED", enrolledAt: startsAt,
      });
    });
    const authReq = (path: string, token: string) => new NextRequest("https://thinkova.test" + path, {
      headers: { authorization: "Bearer " + token },
    });
    const tutorUrl = "/api/tutor/class-sessions?batchId=" + batchId;
    const parentUrl = "/api/learning/class-sessions?studentId=" + studentId;
    expect((await studentClasses(authReq(parentUrl, other))).status).toBe(404);
    const [tutorView, adminView, studentView] = await Promise.all([
      list(req("GET", tutorUrl)), list(authReq(tutorUrl, admin)), studentClasses(authReq(parentUrl, parent)),
    ]);
    for (const view of [tutorView, adminView]) {
      expect(view.status).toBe(200);
      const data = await view.json();
      expect(data.classes.find((row: { id: string }) => row.id === ids.ended)).toMatchObject({
        status: "COMPLETED", revision: 4, completedAt: endsAt.toISOString(),
      });
    }
    const recordingUrl = "/api/tutor/class-sessions?view=recording";
    expect((await list(req("GET", recordingUrl))).status).toBe(403);
    const recordingChoices = await (await list(authReq(recordingUrl, admin))).json();
    expect(recordingChoices.assignments).toEqual(expect.arrayContaining([expect.objectContaining({ batchId, courseId })]));
    expect(recordingChoices.classes).toEqual([]);
    const recordingClasses = await (await list(authReq(recordingUrl + "&batchId=" + batchId + "&courseId=" + courseId, admin))).json();
    expect(recordingClasses.classes).toEqual([expect.objectContaining({ id: ids.ended, status: "COMPLETED" })]);
    const learner = await studentView.json();
    expect(learner.classes.map((row: { id: string }) => row.id)).toEqual([ids.live]);
    expect(learner.completedClasses).toEqual([expect.objectContaining({ id: ids.ended, status: "COMPLETED" })]);
    expect(learner.completedClasses[0]).not.toHaveProperty("meetingUrl");
    const month = new Date(+startsAt + 19_800_000).toISOString().slice(0, 7);
    const calendarPath = parentUrl + "&month=" + month;
    const calendar = await (await studentClasses(authReq(calendarPath, parent))).json();
    expect(calendar.classes).toEqual(expect.arrayContaining([expect.objectContaining({ id: ids.ended, status: "COMPLETED" })]));
    expect(calendar.classes.every((row: { startsAt: string }) => new Date(+new Date(row.startsAt) + 19_800_000).toISOString().startsWith(month))).toBe(true);
    expect(calendar.classes[0]).not.toHaveProperty("meetingUrl");
    expect((await studentClasses(authReq(calendarPath, other))).status).toBe(404);
    expect((await studentClasses(authReq(parentUrl + "&month=2026-13", parent))).status).toBe(400);
    const quickRefresh = await studentClasses(authReq(parentUrl + "&activeOnly=1", parent));
    expect(await quickRefresh.json()).toEqual({ success: true, classes: learner.classes });
    expect((await studentClasses(authReq(parentUrl + "&activeOnly=1", other))).status).toBe(404);
    const feedbackPath = "/api/learning/feedback";
    const input = { studentId, classId: ids.ended, rating: 2, positive: ["Fun activities"], improvements: ["Audio or video"],
      comment: "=test", recommend: false, shareName: false };
    const write = (path: string, token: string, method: string, payload: object) => new NextRequest("https://thinkova.test" + path, {
      method, headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify(payload),
    });
    expect((await sendFeedback(write(feedbackPath, parent, "POST", input))).status).toBe(404);
    await driver.withDatabase(db => tutorDashboardDb(db).collection<{ _id: string } & Record<string, unknown>>("class_attendance").insertOne({
      _id: JSON.stringify([ids.ended, studentId]), classId: ids.ended, studentId, batchId, courseId, tutorId, status: "PRESENT",
    }));
    const options = feedbackPath + "?studentId=" + studentId;
    expect(await (await feedbackOptions(authReq(options, parent))).json()).toEqual([expect.objectContaining({ id: ids.ended, submitted: false })]);
    expect((await feedbackOptions(authReq(options, other))).status).toBe(404);
    expect((await sendFeedback(write(feedbackPath, other, "POST", input))).status).toBe(404);
    expect((await sendFeedback(write(feedbackPath, parent, "POST", { ...input, rating: 6 }))).status).toBe(400);
    const concurrentSubmissions = await Promise.all(Array.from({ length: 4 }, () => sendFeedback(write(feedbackPath, parent, "POST", input))));
    expect(concurrentSubmissions.map(response => response.status)).toEqual([200, 200, 200, 200]);
    expect((await sendFeedback(write(feedbackPath, parent, "POST", { ...input, rating: 5 }))).status).toBe(200);
    expect(await (await feedbackOptions(authReq(options, parent))).json()).toEqual([expect.objectContaining({ id: ids.ended, submitted: true })]);
    const directory = "/api/admin/feedback";
    expect((await adminFeedback(authReq(directory, parent))).status).toBe(403);
    const listing = await (await adminFeedback(authReq(directory + "?status=attention", admin))).json();
    expect(listing).toMatchObject({ total: 1, needsAttention: 1, rows: [{ learner: "Fixture Learner", rating: 2 }] });
    expect(await (await adminFeedback(authReq(directory + "?status=attention&rating=5", admin))).json()).toMatchObject({ total: 0 });
    const csv = await adminFeedback(authReq(directory + "?export=csv", admin));
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(await csv.text()).toContain("'=test");
    const recordId = listing.rows[0].id;
    expect((await reviewFeedback(write(directory, admin, "PATCH", { id: recordId, action: "message", text: "Please check the microphone." }))).status).toBe(200);
    const tutorList = await (await tutorFeedback(req("GET", "/api/tutor/feedback"))).json();
    expect(tutorList[0]).toMatchObject({ learner: "Anonymous learner", rating: 2, messages: [{ text: "Please check the microphone." }] });
    expect(tutorList[0]).not.toHaveProperty("studentId");
    expect(await (await tutorFeedback(authReq("/api/tutor/feedback", unrelatedTutor))).json()).toEqual([]);
    expect((await tutorFeedback(authReq("/api/tutor/feedback", parent))).status).toBe(403);
    expect((await reviewFeedback(write(directory, parent, "PATCH", { id: recordId, action: "review" }))).status).toBe(403);
    expect((await reviewFeedback(write(directory, admin, "PATCH", { id: recordId, action: "review" }))).status).toBe(200);
    expect(await (await adminFeedback(authReq(directory, admin))).json()).toMatchObject({ needsAttention: 0, reviewedCount: 1 });
    expect(classCompletion.id).toBe("job.class_completion");
    await driver.withDatabase(async db => {
      const classes = tutorDashboardDb(db).collection("class_sessions");
      expect(await classes.findOne({ id: ids.ended })).toMatchObject({ status: "COMPLETED", revision: 4, completionSource: "SCHEDULED_END" });
      expect(await classes.findOne({ id: ids.unopened })).toMatchObject({ status: "SCHEDULED", revision: 3 });
      expect(await closeEndedClasses(db, { batchId })).toBe(0);
      // Leave this fixture's sessions outside the separate manual-hosting case.
      await classes.deleteMany({ id: { $in: Object.values(ids) } });
      await tutorDashboardDb(db).collection("class_feedback").deleteMany({ classId: ids.ended });
      await tutorDashboardDb(db).collection("class_attendance").deleteMany({ classId: ids.ended });
    });
    await commerce.withDatabase(db => db.collection("enrollments").deleteOne({ id: "term-" + unique }));
  });

  it("locks a managed Google Meet before ending it and keeps joins closed while Google retries", async () => {
    const tutorCookie = credentials;
    const host = { userId: `meet-host-${unique}`, email: `meet-host-${unique}@example.test`, fullName: "Meet fixture host", username: "meet-host", role: "SUPER_ADMIN" as const };
    const parent = { userId: `meet-parent-${unique}`, email: `meet-parent-${unique}@example.test`, fullName: "Meet fixture parent", username: "meet-parent", role: "PARENT" as const };
    const studentId = `meet-student-${unique}`;
    await commerce.withDatabase(async db => {
      await db.collection("users").insertMany([{ ...host, id: host.userId }, { ...parent, id: parent.userId }]);
      await db.collection("students").insertOne({ id: studentId, parentUserId: parent.userId });
      await db.collection("enrollments").insertOne({ id: studentId, studentId, courseId, cohortBatchId: batchId, status: "ENROLLED" });
    });
    const adminCookie = SESSION_COOKIE_NAME + "=" + await createSessionToken(host);
    const parentCookie = SESSION_COOKIE_NAME + "=" + await createSessionToken(parent);
    const meetingUrl = "https://meet.google.com/abc-defg-hij";
    const provider = { active: true, publicEntry: true, endAttempts: 0 };
    const calls: string[] = [];
    let managedId: string | undefined;
    vi.stubEnv("GOOGLE_MEET_CLIENT_ID", "local-fixture");
    vi.stubEnv("GOOGLE_MEET_CLIENT_SECRET", "local-fixture");
    vi.stubEnv("GOOGLE_MEET_REFRESH_TOKEN", "local-fixture");
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const target = new URL(url);
      const method = init?.method;
      if (target.hostname === "oauth2.googleapis.com") return Response.json({ access_token: "fixture-token" });
      expect(target.hostname).toBe("meet.googleapis.com");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture-token");
      calls.push(`${method} ${target.pathname}`);
      if (target.pathname === "/v2/spaces") {
        expect(JSON.parse(String(init?.body))).toMatchObject({ config: { accessType: "RESTRICTED", entryPointAccess: "ALL" } });
        return Response.json({ name: "spaces/isolated", meetingUri: meetingUrl });
      }
      if (method === "PATCH") {
        expect(target.searchParams.get("updateMask")).toBe("config.entryPointAccess");
        expect(JSON.parse(String(init?.body))).toEqual({ config: { entryPointAccess: "CREATOR_APP_ONLY" } });
        provider.publicEntry = false;
        return Response.json({ config: { entryPointAccess: "CREATOR_APP_ONLY" } });
      }
      expect(target.pathname).toBe("/v2/spaces/isolated:endActiveConference");
      expect(provider.publicEntry).toBe(false);
      if (++provider.endAttempts === 1) return Response.json({}, { status: 503 });
      provider.active = false;
      return Response.json({});
    }));

    try {
      credentials = adminCookie;
      const path = "/api/tutor/class-sessions";
      const scheduled = await create(req("POST", path, { ...body, managedGoogleMeet: true,
        meetingUrl: "", startsAt: new Date(Date.now() - 60000).toISOString(),
        endsAt: new Date(Date.now() + 600000).toISOString() }));
      expect(scheduled.status).toBe(201);
      const { class: { id } } = await scheduled.json();
      managedId = id;
      const params = { params: Promise.resolve({ classId: id }) };
      const route = `${path}/${id}`;
      const setStatus = (status: "ONGOING" | "COMPLETED", expectedRevision: number) =>
        update(req("PATCH", route, { action: "status", status, expectedRevision }), params);
      const learnerJoin = () => join(new NextRequest("https://thinkova.test/api/learning/class-sessions", {
        method: "POST", headers: { cookie: parentCookie, "content-type": "application/json" },
        body: JSON.stringify({ studentId, classId: id }),
      }));
      expect(await (await setStatus("ONGOING", 1)).json()).toMatchObject({ class: { status: "ONGOING", meetingUrl } });
      expect((await learnerJoin()).status).toBe(200);
      expect((await setStatus("COMPLETED", 2)).status).toBe(503);
      expect(provider).toMatchObject({ active: true, publicEntry: false });
      expect((await learnerJoin()).status).toBe(404);
      credentials = tutorCookie;
      expect((await tutorJoin(req("POST", route, {}), params)).status).toBe(409);
      credentials = adminCookie;
      expect(await (await list(req("GET", path))).json()).toMatchObject({ classes: expect.arrayContaining([
        expect.objectContaining({ id, meetingUrl: "", googleMeetClosing: "COMPLETED" }),
      ]) });
      expect(await (await setStatus("COMPLETED", 2)).json()).toMatchObject({ class: { status: "COMPLETED", meetingUrl: "" } });
      expect(provider).toMatchObject({ active: false, publicEntry: false, endAttempts: 2 });
      expect((await learnerJoin()).status).toBe(404);
      expect(calls).toEqual([
        "POST /v2/spaces", "PATCH /v2/spaces/isolated", "POST /v2/spaces/isolated:endActiveConference",
        "PATCH /v2/spaces/isolated", "POST /v2/spaces/isolated:endActiveConference",
      ]);
    } finally {
      credentials = tutorCookie;
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      if (managedId) await driver.withDatabase(db => tutorDashboardDb(db).collection("class_sessions").deleteOne({ id: managedId }));
      await commerce.withDatabase(db => db.collection("enrollments").deleteOne({ id: studentId }));
    }
  });

  it("creates and edits an assigned class, enforces revisions, and stores one completion event", async () => {
    const base = "/api/tutor/class-sessions";
    expect((await create(req("POST", base, body, false))).status).toBe(401);
    expect((await create(req("POST", base, body, true, "https://elsewhere.test"))).status).toBe(403);
    const tutorCookie=credentials;
    expect((await create(req("POST",base,body))).status).toBe(403);
    expect((await ticket(req("POST", "/api/tutor/videos/upload", {
      batchId, courseId, weekNumber: 2, fileName: "fixture.mp4", contentType: "video/mp4", sizeBytes: 4096,
    }))).status).toBe(403);
    expect((await publish(req("POST","/api/tutor/videos",{}))).status).toBe(403);
    const host={userId:"admin-"+unique,email:"admin-"+unique+"@example.test",fullName:"Admin Host",username:"host",role:"SUPER_ADMIN" as const};
    await commerce.withDatabase(db=>db.collection("users").insertOne({...host,id:host.userId}));
    const adminCookie=SESSION_COOKIE_NAME+"="+await createSessionToken(host);
    credentials=adminCookie;
    expect((await create(req("POST", base, { ...body, courseId: "unassigned-course" }))).status).toBe(404);
    expect((await create(req("POST", base, { ...body, endsAt: body.startsAt }))).status).toBe(400);
    const created = await create(req("POST", base, {
      ...body, startsAt: new Date(Date.now() - 60_000).toISOString(),
      endsAt: new Date(Date.now() + 600_000).toISOString(),
    }));
    expect(created.status).toBe(201);
    const data = await created.json();
    const id = data.class.id as string;
    const params = { params: Promise.resolve({ classId: id }) };
    const classPath = `${base}/${id}`;
    const listing = await list(req("GET", `${base}?batchId=${batchId}`));
    expect(await listing.json()).toMatchObject({ classes: [{ id, revision: 1, status: "SCHEDULED" }] });
    credentials=tutorCookie;
    expect((await (await list(req("GET",base))).json()).classes[0]).toMatchObject({meetingUrl:"",hostName:"Admin Host"});
    expect((await tutorJoin(req("POST",classPath,{}),params)).status).toBe(409);
    expect((await update(req("PATCH",classPath,{action:"status",status:"ONGOING",expectedRevision:1}),params)).status).toBe(403);
    expect((await capture(req("POST",classPath+"/capture",{}),params)).status).toBe(403);
    credentials=adminCookie;
    const editable = {
      weekNumber: body.weekNumber, timezone: body.timezone, prepNotes: body.prepNotes,
      startsAt: data.class.startsAt, endsAt: data.class.endsAt,
      meetingUrl: "https://meet.google.com/def-ghij-klm",
    };
    const edits = await Promise.all([
      update(req("PATCH", classPath, { ...editable, action: "edit", expectedRevision: 1, title: "Revised class" }), params),
      update(req("PATCH", classPath, { ...editable, action: "edit", expectedRevision: 1, title: "Other edit" }), params),
    ]);
    expect(edits.map((res) => res.status).sort()).toEqual([200, 409]);
    expect((await update(req("PATCH", classPath, { action: "status", status: "COMPLETED", expectedRevision: 2 }), params)).status).toBe(409);
    expect((await update(req("PATCH", classPath, { action: "status", status: "ONGOING", expectedRevision: 2 }), params)).status).toBe(200);
    credentials=tutorCookie;
    expect(await (await tutorJoin(req("POST",classPath,{}),params)).json()).toMatchObject({joinUrl:editable.meetingUrl});
    credentials=adminCookie;
    const parent = { userId: `parent_${unique}`, email: `parent-${unique}@example.test`, fullName: "Fixture Parent", username: "parent", role: "PARENT" as const };
    const studentId = `student_${unique}`;
    const enrollmentId = `enrollment_${unique}`;
    await commerce.withDatabase(async db => {
      await db.collection("users").insertOne({ ...parent, id: parent.userId });
      await db.collection("students").insertOne({ id: studentId, parentUserId: parent.userId, fullName: "Fixture Learner" });
      await db.collection("enrollments").insertOne({ id: enrollmentId, studentId, courseId, cohortBatchId: batchId, status: "ENROLLED" });
    });
    const parentToken = await createSessionToken(parent);
    const studentRequest = (method: string, targetStudent = studentId) => new NextRequest(
      "https://thinkova.test/api/learning/class-sessions?studentId=" + targetStudent, {
        method, headers: { cookie: `${SESSION_COOKIE_NAME}=${parentToken}`, "content-type": "application/json" },
        body: method === "POST" ? JSON.stringify({ studentId: targetStudent, classId: id }) : undefined,
      },
    );
    await driver.withDatabase(db=>tutorDashboardDb(db).collection("tutor_recording_publications").insertMany([
      {courseId,batchId,title:"Allowed",videoUrl:"/api/learning/videos/blob/allowed"},
      {courseId,batchId:"unrelated",title:"Other"},
      {courseId,batchId,title:"Withdrawn",unpublishedAt:new Date()}
    ]));
    const studentListing = await (await studentClasses(studentRequest("GET"))).json();
    expect(studentListing).toMatchObject({ classes: [{ id }] });
    expect(studentListing.replays).toMatchObject([{title:"Allowed"}]);
    expect(studentListing.classes[0]).not.toHaveProperty("meetingUrl");
    expect((await join(studentRequest("POST", "another-student"))).status).toBe(404);
    for (const mismatch of [{ courseId: "wrong-course" }, { cohortBatchId: "wrong-batch" }, { status: "PENDING_PAYMENT" }]) {
      await commerce.withDatabase(db => db.collection("enrollments").updateOne(
        { id: enrollmentId }, { $set: { courseId, cohortBatchId: batchId, status: "ENROLLED", ...mismatch } },
      ));
      expect(await (await studentClasses(studentRequest("GET"))).json()).toMatchObject({ classes: [] });
      expect((await join(studentRequest("POST"))).status).toBe(404);
    }
    await commerce.withDatabase(db => db.collection("enrollments").updateOne({ id: enrollmentId }, { $set: { status: "ENROLLED" } }));
    const joined = await Promise.all([join(studentRequest("POST")), join(studentRequest("POST"))]);
    expect(joined.map(result => result.status)).toEqual([200, 200]);
    for (const result of joined) expect(await result.json()).toMatchObject({ joinUrl: editable.meetingUrl });
    const attendancePath = classPath + "/attendance";
    expect(await (await attendance(req("GET", attendancePath), params)).json()).toMatchObject({ registered: 1, linkOpened: 1, present: 0 });
    expect((await mark(req("PATCH", attendancePath, { studentId, status: "PRESENT" }), params)).status).toBe(200);
    expect(await (await attendance(req("GET", attendancePath), params)).json()).toMatchObject({ registered: 1, linkOpened: 1, present: 1 });
    const ended = await update(req("PATCH", classPath, { action: "status", status: "COMPLETED", expectedRevision: 3 }), params);
    expect(ended.status).toBe(200);
    expect(await ended.json()).toMatchObject({ class: { id, status: "COMPLETED", meetingUrl: "" } });
    const learnerAfterEnd = await (await studentClasses(studentRequest("GET"))).json();
    expect(learnerAfterEnd.classes).toEqual([]);
    expect(learnerAfterEnd.completedClasses).toEqual(expect.arrayContaining([expect.objectContaining({ id, status: "COMPLETED" })]));
    const learnerRejoin = await join(studentRequest("POST"));
    expect([404, 409]).toContain(learnerRejoin.status);
    expect(await learnerRejoin.json()).not.toHaveProperty("joinUrl");
    const recorded = { eventId: randomUUID(), mimeType: "video/webm", sizeBytes: 7000, durationSeconds: 12 };
    for (const event of [recorded, recorded]) {
      expect((await capture(req("POST", `${classPath}/capture`, event), params)).status).toBe(200);
    }
    expect((await capture(req("POST", `${classPath}/capture`, { ...recorded, sizeBytes: 7001 }), params)).status).toBe(409);
    const historyPath = `${classPath}/capture`;
    expect((await history(req("GET", historyPath, undefined, false), params)).status).toBe(401);
    const result = await history(req("GET", historyPath), params);
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ success: true, hasMore: false, recordings: [
      { ...recorded, delivery: "queued", createdAt: expect.any(String) },
    ] });
    credentials=tutorCookie;
    const tutorRejoin = await tutorJoin(req("POST",classPath,{}),params);
    expect(tutorRejoin.status).toBe(409);
    expect(await tutorRejoin.json()).not.toHaveProperty("joinUrl");
    expect((await (await list(req("GET",base))).json()).classes).toEqual(
      expect.arrayContaining([expect.objectContaining({ id, status: "COMPLETED", meetingUrl: "" })]),
    );
    expect((await tutorBatches(req("GET", "/api/tutor/batches?batchId=unassigned"))).status).toBe(404);
    const batchResponse = await tutorBatches(req("GET", "/api/tutor/batches?batchId=" + batchId));
    expect(await batchResponse.json()).toMatchObject({ success: true, activeBatch: { id: batchId } });
    await driver.withDatabase(async (db) => {
      expect(await tutorDashboardDb(db).collection("class_recording_events").countDocuments({ classId: id })).toBe(1);
      expect(await db.collection("audit_events").countDocuments({ targetId: id })).toBe(4);
      await db.collection("tutors").updateOne({ id: tutorId }, { $set: { status: "INACTIVE" } });
    });
    // Deactivation invalidates the signed-in tutor session before the class lookup.
    expect((await list(req("GET", base))).status).toBe(401);
    expect((await history(req("GET", historyPath), params)).status).toBe(401);
  });
});
