import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword, verifyPassword } from "@backend/auth/crypto";
import * as access from "@backend/admin/access";
import { GET as dashboard } from "@backend/app/api/admin/home/route";
import { GET as getAdminSettings, PATCH as patchAdminSettings } from "@backend/app/api/admin/settings/route";
import { GET as getAdminLearners, POST as postAdminLearners } from "@backend/app/api/admin/learners/route";
import { GET as getLearningProgress } from "@backend/app/api/learning/progress/route";
import { MongoDatabaseDriver } from "@backend/database/drivers/mongo-driver";
import { defaultAdminPreferences } from "@shared/lib/admin-preferences";
import { indiaDay } from "@shared/lib/admin-learners";
import { createTestSession } from "./fixtures";
import { dbManager, dbRouter } from "@backend/database/client";
import { graphMailer } from "@backend/notifications/graph-mailer";
import { POST as login } from "@backend/app/api/auth/login/route";
import { POST as admin } from "@backend/app/api/auth/admin/route";
import { POST as invite } from "@backend/app/api/admin/admin-invites/route";
import { createSessionToken, signedSessionClaims, verifySessionToken } from "@backend/lib/auth-session";
import {
  prodTestAdminEnabled,
  prodTestStudentEnabled,
  prodTestTutorEnabled,
  testAdminEnabled,
  testTutorEnabled,
} from "@backend/lib/test-admin";

const email = "owner@example.test";
const password = "private-test-password";
const user = {
  id: "owner",
  email,
  username: "Owner",
  role: "SUPER_ADMIN" as const,
  isEmailVerified: true,
  isPhoneVerified: false,
  consentTimestamp: new Date(),
  createdAt: new Date(),
  passwordHash: await hashPassword(password),
};
const origin = "https://app.example.test";
function request(data: unknown, cookie = "", route = "auth/admin") {
  return new NextRequest(origin + "/api/" + route, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie, origin },
    body: JSON.stringify(data),
  });
}
const start = () => login(request({ email, password, portal: "admin" }, "", "auth/login"));
const send = vi.fn();
const code = () => String(send.mock.calls.at(-1)?.[0].html).match(/<strong>(\d{6})/)![1]!;
const consume = (cookie: string, otp = code()) => admin(request({ action: "verify", code: otp }, cookie));

// Simulate only the Redis REST boundary. Production Lua needs a Redis-backed integration run.
const store = new Map<string, string>();
let expires = 0;
let tries = 0;
let signed = "";
function command([op, script, n, key, arg, proof, ttl]: string[]) {
  if (op === "SET") {
    if (key === "NX" && store.has(script!)) return null;
    store.set(script!, n!);
    return "OK";
  }
  if (op === "GET" || op === "DEL" || op === "TTL")
    return op === "TTL" ? expires : op === "GET" ? (store.get(script!) ?? null) : store.delete(script!);
  if (op === "HGET") return store.get(script!) ?? null;
  if (op !== "EVAL") throw Error("Unexpected Redis command");
  if (script!.includes("EXPIRE")) {
    expires = Number(ttl);
    signed = proof!;
    tries = 0;
    store.set(key!, arg!);
    return 1;
  }
  const value = store.get(key!);
  if (!value || !expires) return null;
  if (script!.includes("HINCRBY")) {
    if (signed !== arg) {
      if (++tries >= 5) store.delete(key!);
      return null;
    }
    store.delete(key!);
    return value;
  }
  if (script!.includes("remaining")) {
    signed = arg!;
    return expires;
  }
  if (value === arg) {
    store.delete(key!);
    return 1;
  }
  return 0;
}

describe("Thinkova admin verification", () => {
  beforeEach(async () => {
    dbManager.memory.clearAll();
    store.clear();
    send.mockReset();
    expires = 0;
    vi.stubEnv("AUTH_SECRET", "a".repeat(40));
    vi.stubEnv("DASHBOARD_ORIGIN", origin);
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://redis.example.test");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test");
    vi.stubEnv("MAIL_SENDER", "admin@thinkova.ai");
    vi.stubEnv("THINKOVA_MANAGEMENT_EMAIL", "owner@thinkova.ai");
    vi.stubEnv("AZURE_TENANT_ID", "test");
    vi.stubEnv("AZURE_CLIENT_ID", "test");
    vi.stubEnv("AZURE_CLIENT_SECRET", "test");
    vi.spyOn(graphMailer, "sendEmail").mockImplementation(send);
    vi.stubGlobal("fetch", async (_: unknown, init: RequestInit) =>
      Response.json({ result: command(JSON.parse(String(init.body))) }),
    );
    await dbManager.commerce.upsertUser({ ...user });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  it("issues only a 300 second pending cookie, requires both factors and consumes once", async () => {
    const r = await start();
    expect(r.status).toBe(202);
    const cookie = r.headers.get("set-cookie")!;
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Max-Age=300");
    expect(expires).toBe(300);
    expect(cookie).not.toContain("thinkova_session=");
    expect(send.mock.calls[0]![0]).toMatchObject({ to: email, saveToSentItems: false });
    expect((await consume("")).status).toBe(401);
    expect((await consume("thinkova_admin_challenge=" + "0".repeat(64))).status).toBe(401);
    const responses = await Promise.all([consume(cookie), consume(cookie)]);
    expect(responses.map((x) => x.status).sort()).toEqual([200, 401]);
    const token = responses.find((x) => x.ok)!.cookies.get("thinkova_session")!.value;
    expect((await verifySessionToken(token))?.role).toBe("SUPER_ADMIN");
  });
  it("allows only the dedicated development account to sign in without email verification", async () => {
    const testEmail = "gunvanth-admin@gmail.com";
    const testPassword = "testing-password";
    await dbManager.commerce.upsertUser({
      ...user, id: "admin_test_gunvanth", email: testEmail, username: testEmail,
      passwordHash: await hashPassword(testPassword),
    });
    const signIn = (password: string) => login(request({ email: testEmail, password, portal: "admin" }, "", "auth/login"));
    vi.stubEnv("THINKOVA_ENABLE_TEST_ADMIN", "true");
    expect((await signIn("wrong")).status).toBe(401);
    const response = await signIn(testPassword);
    expect(response.status).toBe(200);
    const token = response.cookies.get("thinkova_session")!.value;
    expect((await verifySessionToken(token))?.role).toBe("SUPER_ADMIN");
    expect(send).not.toHaveBeenCalled();
    expect((await start()).status).toBe(202);
    vi.stubEnv("THINKOVA_ENABLE_TEST_ADMIN", "false");
    expect((await signIn(testPassword)).status).toBe(403);
    expect(await verifySessionToken(token)).toBeNull();
    vi.stubEnv("THINKOVA_ENABLE_TEST_ADMIN", "true");
    vi.stubEnv("NODE_ENV", "production");
    expect((await signIn(testPassword)).status).toBe(403);
    expect(await verifySessionToken(token)).toBeNull();
  });
  it("allows only the dedicated production test admin to bypass 2FA in production while keeping 2FA for other admins", async () => {
    const prodTestEmail = "prod-test-admin@thinkova.ai";
    const prodTestId = "admin_prod_test_thinkova";
    const prodTestPassword = "ProdTestAdmin#2026!Secure";
    await dbManager.commerce.upsertUser({
      ...user,
      id: prodTestId,
      email: prodTestEmail,
      username: prodTestEmail,
      fullName: "Thinkova Prod Test Admin",
      role: "SUPER_ADMIN",
      bypassAdminTwoFactor: true,
      adminDisabled: false,
      passwordHash: await hashPassword(prodTestPassword),
    });
    // Even if another admin has bypassAdminTwoFactor=true in DB, 2FA must remain enforced.
    await dbManager.commerce.upsertUser({ ...user, bypassAdminTwoFactor: true });

    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    const signIn = (candidate: string, portal?: string) =>
      login(request({ email: prodTestEmail, password: candidate, ...(portal !== undefined ? { portal } : {}) }, "", "auth/login"));

    expect((await signIn("wrong-password", "admin")).status).toBe(401);
    expect((await signIn(prodTestPassword, "tutor")).status).toBe(403);
    expect((await signIn(prodTestPassword, "student")).status).toBe(403);
    expect((await signIn(prodTestPassword)).status).toBe(403);

    const response = await signIn(prodTestPassword, "admin");
    expect(response.status).toBe(200);
    const token = response.cookies.get("thinkova_session")!.value;
    expect((await verifySessionToken(token))?.role).toBe("SUPER_ADMIN");
    expect(send).not.toHaveBeenCalled();

    // Regular SUPER_ADMIN still hits 2FA (503 here because Redis is unset).
    expect((await start()).status).toBe(503);

    // Production runtime keeps prod test admin active while keeping dev test admin disabled.
    vi.stubEnv("NODE_ENV", "production");
    expect(testAdminEnabled()).toBe(false);
    expect(prodTestAdminEnabled()).toBe(true);
    expect(signedSessionClaims(token)).toMatchObject({
      userId: prodTestId,
      email: prodTestEmail,
      role: "SUPER_ADMIN",
    });

    // Revoking via env immediately blocks both login and existing sessions in production.
    vi.stubEnv("THINKOVA_DISABLE_PROD_TEST_ADMIN", "true");
    expect(prodTestAdminEnabled()).toBe(false);
    expect((await signIn(prodTestPassword, "admin")).status).toBe(403);
    expect(signedSessionClaims(token)).toBeNull();

    // Revoking via DB flag immediately blocks both login and existing sessions.
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("THINKOVA_DISABLE_PROD_TEST_ADMIN", "false");
    await dbManager.commerce.upsertUser({
      ...user,
      id: prodTestId,
      email: prodTestEmail,
      username: prodTestEmail,
      role: "SUPER_ADMIN",
      bypassAdminTwoFactor: false,
      passwordHash: await hashPassword(prodTestPassword),
    });
    expect((await signIn(prodTestPassword, "admin")).status).toBe(403);
    expect(await verifySessionToken(token)).toBeNull();
  });
  it("allows dedicated production test tutor and student accounts in production with env kill switches", async () => {
    const tutorEmail = "prod-test-tutor@thinkova.ai";
    const tutorId = "tutor_prod_test_thinkova";
    const tutorProfileId = "profile_prod_test_thinkova";
    const tutorPassword = "ProdTestTutor#2026!Secure";
    const studentEmail = "prod-test-student@thinkova.ai";
    const studentId = "student_prod_test_thinkova";
    const studentPassword = "ProdTestStudent#2026!Secure";

    await dbManager.commerce.upsertUser({
      ...user,
      id: tutorId,
      email: tutorEmail,
      username: tutorEmail,
      fullName: "Thinkova Prod Test Tutor",
      role: "TUTOR",
      passwordHash: await hashPassword(tutorPassword),
    });
    await dbRouter.upsert(
      "tutors",
      { id: tutorProfileId, userId: tutorId, email: tutorEmail, status: "ACTIVE", backgroundVerified: true },
      "schools",
    );
    await dbManager.commerce.upsertUser({
      ...user,
      id: studentId,
      email: studentEmail,
      username: studentEmail,
      fullName: "Thinkova Prod Test Parent",
      role: "PARENT",
      passwordHash: await hashPassword(studentPassword),
    });
    await dbManager.commerce.upsertStudent({
      id: "std_prod_test_thinkova",
      parentUserId: studentId,
      fullName: "Aarav Prod Test",
      schoolUid: "SCH-VIS-399",
      schoolName: "Little Angel School",
      currentGrade: 6,
      createdAt: new Date(),
    });

    const tutorLogin = (portal = "tutor", candidate = tutorPassword) =>
      login(request({ email: tutorEmail, password: candidate, portal }, "", "auth/login"));
    const studentLogin = (portal = "student", candidate = studentPassword) =>
      login(request({ email: studentEmail, password: candidate, portal }, "", "auth/login"));

    expect((await tutorLogin("tutor", "wrong")).status).toBe(401);
    expect((await tutorLogin("admin")).status).toBe(403);
    expect((await tutorLogin("student")).status).toBe(403);
    const tutorRes = await tutorLogin("tutor");
    expect(tutorRes.status).toBe(200);
    const tutorToken = tutorRes.cookies.get("thinkova_session")!.value;
    expect(await verifySessionToken(tutorToken)).toMatchObject({
      userId: tutorId,
      email: tutorEmail,
      role: "TUTOR",
      tutorProfileId,
    });

    expect((await studentLogin("student", "wrong")).status).toBe(401);
    expect((await studentLogin("admin")).status).toBe(403);
    expect((await studentLogin("tutor")).status).toBe(403);
    const studentRes = await studentLogin("student");
    expect(studentRes.status).toBe(200);
    expect((await studentRes.json()).redirectTo).toBe("/who-is-learning");
    const studentToken = studentRes.cookies.get("thinkova_session")!.value;
    expect(await verifySessionToken(studentToken)).toMatchObject({
      userId: studentId,
      email: studentEmail,
      role: "PARENT",
    });

    // Both remain valid in production runtime unless explicitly disabled.
    vi.stubEnv("NODE_ENV", "production");
    expect(prodTestTutorEnabled()).toBe(true);
    expect(prodTestStudentEnabled()).toBe(true);
    expect(signedSessionClaims(tutorToken)).toMatchObject({ userId: tutorId, role: "TUTOR", tutorProfileId });
    expect(signedSessionClaims(studentToken)).toMatchObject({ userId: studentId, role: "PARENT" });

    // Global kill switch disables all prod test accounts immediately.
    vi.stubEnv("THINKOVA_DISABLE_PROD_TEST_ACCOUNTS", "true");
    expect(prodTestAdminEnabled()).toBe(false);
    expect(prodTestTutorEnabled()).toBe(false);
    expect(prodTestStudentEnabled()).toBe(false);
    expect((await tutorLogin("tutor")).status).toBe(403);
    expect((await studentLogin("student")).status).toBe(403);
    expect(signedSessionClaims(tutorToken)).toBeNull();
    expect(signedSessionClaims(studentToken)).toBeNull();
  });
  it("allows the development tutor only with a linked approved profile and disables existing sessions outside development", async () => {
    const testEmail = "gunvanth-tutor@gmail.com";
    const testId = "tutor_test_gunvanth";
    const profileId = "profile_test_gunvanth";
    await dbManager.commerce.upsertUser({ ...user, id: testId, email: testEmail, username: testEmail, role: "TUTOR" });
    const signIn = (portal = "tutor", candidate = password) => login(request({ email: testEmail, password: candidate, portal }, "", "auth/login"));
    vi.stubEnv("THINKOVA_ENABLE_TEST_TUTOR", "true");
    expect((await signIn()).status).toBe(403);
    await dbRouter.upsert("tutors", { id: profileId, userId: testId, status: "ACTIVE", backgroundVerified: true }, "schools");
    expect((await signIn("tutor", "wrong")).status).toBe(401);
    expect((await signIn("admin")).status).toBe(403);
    expect((await signIn("student")).status).toBe(403);
    expect((await login(request({ email: testEmail, password }, "", "auth/login"))).status).toBe(200);
    const response = await signIn();
    expect(response.status).toBe(200);
    const token = response.cookies.get("thinkova_session")!.value;
    expect(await verifySessionToken(token)).toMatchObject({ userId: testId, role: "TUTOR", tutorProfileId: profileId });
    vi.stubEnv("THINKOVA_ENABLE_TEST_TUTOR", "false");
    expect((await signIn()).status).toBe(403);
    expect(await verifySessionToken(token)).toBeNull();
    vi.stubEnv("THINKOVA_ENABLE_TEST_TUTOR", "true");
    vi.stubEnv("NODE_ENV", "production");
    expect(testTutorEnabled()).toBe(false);
    expect((await signIn()).status).toBe(403);
    expect(await verifySessionToken(token)).toBeNull();
    // Allowed on local production builds (loopback DASHBOARD_ORIGIN, non-cloud) when explicitly enabled
    vi.stubEnv("DASHBOARD_ORIGIN", "http://localhost:3107");
    expect(testTutorEnabled()).toBe(true);
    expect(signedSessionClaims(token)).toMatchObject({ userId: testId, role: "TUTOR", tutorProfileId: profileId });
    // Still blocked on cloud deployments even if DASHBOARD_ORIGIN is loopback
    vi.stubEnv("VERCEL", "1");
    expect(testTutorEnabled()).toBe(false);
    expect((await signIn()).status).toBe(403);
    expect(signedSessionClaims(token)).toBeNull();
  });
  it("blocks alternate portals and invalid credentials", async () => {
    for (const portal of [undefined, "tutor", "student"])
      expect((await login(request({ email, password, portal }))).status).toBe(403);
    expect((await login(request({ email, password: "wrong", portal: "admin" }))).status).toBe(401);
    expect(send).not.toHaveBeenCalled();
  });
  it("keeps the deadline on resend and rejects expired codes", async () => {
    const cookie = (await start()).headers.get("set-cookie")!;
    const resend = () => admin(request({ action: "resend" }, cookie));
    expect((await resend()).status).toBe(429);
    for (const k of store.keys()) if (k.startsWith("admin:limit:")) store.delete(k);
    expires = 130;
    expect((await (await resend()).json()).expiresIn).toBe(130);
    expires = 0;
    expect((await consume(cookie)).status).toBe(401);
  });
  it("locks after five wrong attempts", async () => {
    const cookie = (await start()).headers.get("set-cookie")!;
    for (let i = 0; i < 5; i++)
      expect((await consume(cookie, code() === "111111" ? "222222" : "111111")).status).toBe(401);
    expect((await consume(cookie)).status).toBe(401);
  });
  it("fails closed on delivery or Redis errors", async () => {
    send.mockRejectedValueOnce(new Error("mail failed"));
    expect((await start()).status).toBe(503);
    expect([...store.keys()].some((k) => k.startsWith("admin:otp:"))).toBe(false);
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    expect((await start()).status).toBe(503);
  });
  it("checks account again before granting access", async () => {
    const cookie = (await start()).headers.get("set-cookie")!;
    await dbManager.commerce.upsertUser({ ...user, role: "PARENT" });
    expect((await consume(cookie)).status).toBe(403);
  });
  it("routes requests to management and restricts setup to the invited mailbox", async () => {
    const target = "new@example.test";
    expect((await admin(request({ action: "request", email: target }))).status).toBe(200);
    expect(send.mock.calls[0]![0].to).toBe("owner@thinkova.ai");
    expect((await invite(request({ email: target }))).status).toBe(401);
    const session = await createSessionToken({
      userId: user.id,
      username: "Owner",
      fullName: "Owner",
      role: "SUPER_ADMIN",
      email,
    });
    expect(
      (await invite(request({ email: target }, "thinkova_session=" + session, "admin/admin-invites"))).status,
    ).toBe(200);
    const message = send.mock.calls.at(-1)![0];
    expect(message.to).toBe(target);
    const token = message.html.match(/invite=([a-f0-9]{64})/)[1];
    const input = { action: "accept", fullName: "New Admin", password, token };
    expect((await admin(request({ ...input, email: "other@example.test" }))).status).toBe(403);
    const pending = await admin(request({ ...input, email: target }));
    expect(pending.status).toBe(202);
    expect(await dbManager.commerce.getUserByEmail(target)).toBeNull();
    const storage = {
      collection: () => ({
        findOne: () => dbManager.commerce.getUserByEmail(target),
        insertOne: (record: typeof user) => dbManager.commerce.upsertUser(record),
      }),
    };
    vi.spyOn(access, "database").mockReturnValue({
      withDatabase: (work: (db: typeof storage) => Promise<void>) => work(storage),
    } as unknown as ReturnType<typeof access.database>);
    const cookie = pending.headers.get("set-cookie")!;
    const activated = await consume(cookie);
    expect(activated.status).toBe(200);
    const created = await dbManager.commerce.getUserByEmail(target);
    expect(created?.role).toBe("SUPER_ADMIN");
    expect(await verifyPassword(password, created!.passwordHash!)).toBe(true);
    expect((await consume(cookie)).status).toBe(401);
    expect((await admin(request({ ...input, email: target }))).status).toBe(403);
  });
  it("rejects pending cookies at the dashboard", async () => {
    const cookie = (await start()).headers.get("set-cookie")!;
    expect(
      (await dashboard(new NextRequest(origin + "/api/admin/home", { headers: { cookie } }))).status,
    ).toBe(401);
  });
});

const mongoTestUri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;

it.skipIf(!mongoTestUri)("stores Admin preferences for the signed-in administrator only", async () => {
  if (!mongoTestUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/.test(mongoTestUri)) {
    throw Error("Disposable Mongo only");
  }
  const driver = new MongoDatabaseDriver(mongoTestUri.replace("class_test", "admin_settings_test"));
  dbRouter.registerDriver("admin-settings-test", driver);
  dbRouter.setDomainRoute("commerce", "admin-settings-test");

  try {
    const tokens = await Promise.all((["SUPER_ADMIN", "SUPER_ADMIN", "PARENT"] as const).map(async (role, index) => {
      const id = `settings-user-${index}`;
      const emailAddr = `${id}@example.test`;
      return createTestSession({ userId: id, role, email: emailAddr, username: id, fullName: id });
    }));
    const settingsReq = (index: number, body?: object, query = "") => new NextRequest("http://localhost/api/admin/settings" + query, {
      headers: { authorization: `Bearer ${tokens[index]}`, "content-type": "application/json" },
      ...(body ? { method: "PATCH", body: JSON.stringify(body) } : {}),
    });

    expect((await getAdminSettings(settingsReq(2))).status).toBe(403);
    expect(await (await getAdminSettings(settingsReq(0))).json()).toMatchObject({ preferences: defaultAdminPreferences });
    expect((await patchAdminSettings(settingsReq(0, { timeZone: "Not/AZone" }))).status).toBe(400);
    expect((await patchAdminSettings(settingsReq(0, { role: "SUPER_ADMIN" }))).status).toBe(400);
    expect(await (await patchAdminSettings(settingsReq(0, { locale: "en-US", timeZone: "America/New_York", clock: "24" }))).json())
      .toMatchObject({ preferences: { locale: "en-US", timeZone: "America/New_York", clock: "24" } });
    expect(await (await patchAdminSettings(settingsReq(0, { alerts: { ordersDue: false, refundsDue: true, batchesDue: true } }))).json())
      .toMatchObject({ preferences: { locale: "en-US", alerts: { ordersDue: false } } });
    expect(await (await getAdminSettings(settingsReq(1))).json()).toMatchObject({ preferences: defaultAdminPreferences });
    const team = await (await getAdminSettings(settingsReq(0, undefined, "?view=team"))).json();
    expect(team.members.map((member: { id: string }) => member.id)).toEqual(["settings-user-0", "settings-user-1"]);
  } finally {
    await driver.withDatabase(db => db.dropDatabase());
    await driver.disconnect();
    dbRouter.setDomainRoute("commerce", "memory");
  }
}, 60000);

it.skipIf(!mongoTestUri)("resumes a paused learner with a missing original batch into a compatible open batch", async () => {
  if (!mongoTestUri?.match(/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/))
    throw Error("Use disposable local MongoDB.");
  const driver = new MongoDatabaseDriver(mongoTestUri.replace("thinkova_class_test", "thinkova_resume_test"));
  dbRouter.registerDriver("resume-test", driver);
  dbRouter.setDomainRoute("schools", "resume-test");
  dbRouter.setDomainRoute("commerce", "resume-test");
  vi.stubEnv("DASHBOARD_ORIGIN", "http://127.0.0.1:3107");
  try {
    const session = (id: string, role: "PARENT" | "SUPER_ADMIN") => createTestSession({
      userId: id, role, username: id, fullName: id, email: id + "@example.test",
    });
    const [adminToken, parentToken] = await Promise.all([session("admin", "SUPER_ADMIN"), session("parent", "PARENT")]);
    await driver.withDatabase(async db => {
      await db.collection("schools").insertOne({ id: "school", schoolUid: "SCHOOL", status: "ACTIVE" });
      await db.collection("students").insertOne({ id: "learner", parentUserId: "parent", fullName: "Learner", schoolUid: "SCHOOL", currentGrade: 6 });
      await db.collection("enrollments").insertOne({
        id: "term", studentId: "learner", schoolUid: "SCHOOL", courseId: "ai-study-helper",
        status: "ENROLLED", paymentPlan: "FULL", currentLevel: 3, enrolledAt: new Date(),
        pause: { id: "pause", from: indiaDay(), holdLive: true, keepRecordings: true },
      });
      await db.collection("course_progress").insertOne({
        id: "progress", enrollmentId: "term", studentId: "learner", courseId: "ai-study-helper",
        currentWeek: 3, completionPercentage: 40, milestones: [],
      });
      await db.collection("batches").insertMany([
        { id: "open", batchCode: "AI-NEW", schoolId: "school", maxCapacity: 1, gradeLevels: [6], status: "UPCOMING" },
        { id: "wrong-grade", batchCode: "AI-OTHER", schoolId: "school", maxCapacity: 2, gradeLevels: [8], status: "RUNNING" },
        { id: "ended", batchCode: "AI-ENDED", schoolId: "school", maxCapacity: 2, gradeLevels: [6],
          status: "RUNNING", scheduleManaged: true, endsAt: new Date(0) },
      ]);
      await db.collection("batch_course_assignments").insertMany(["open", "wrong-grade", "ended"].map(batchId => ({
        batchId, courseId: "ai-study-helper", status: "ACTIVE",
      })));
    });
    const learnerReq = (token: string, body?: object) => new NextRequest("http://127.0.0.1:4000/api/admin/learners?student=learner", {
      method: body ? "POST" : "GET", body: body && JSON.stringify(body),
      headers: { authorization: "Bearer " + token, origin: "http://127.0.0.1:3107", "content-type": "application/json" },
    });
    const body = { kind: "resume", student: "learner", id: "term", pauseId: "pause" };
    const view = await getAdminLearners(learnerReq(adminToken));
    const profile = await view.json();
    expect(view.status, JSON.stringify(profile)).toBe(200);
    expect(profile.courses[0]).toMatchObject({ status: "Paused", resumeOptions: [{ id: "open", seats: 1, clash: false }] });
    expect((await postAdminLearners(learnerReq(parentToken, { ...body, batch: "open" }))).status).toBe(403);
    expect((await postAdminLearners(learnerReq(adminToken, { ...body, batch: "wrong-grade" }))).status).toBe(409);
    expect((await postAdminLearners(learnerReq(adminToken, { ...body, batch: "ended" }))).status).toBe(409);
    const resumed = await postAdminLearners(learnerReq(adminToken, { ...body, batch: "open" }));
    expect(resumed.status, JSON.stringify(await resumed.json())).toBe(200);
    expect((await postAdminLearners(learnerReq(adminToken, { ...body, batch: "open" }))).status).toBe(409);
    const progress = await getLearningProgress(new NextRequest("http://127.0.0.1:4000/api/learning/progress?studentId=learner", {
      headers: { authorization: "Bearer " + parentToken },
    }));
    expect(await progress.json()).toMatchObject({ isEnrolled: true, progress: { enrollmentId: "term", completionPercentage: 40 } });
    await driver.withDatabase(async db => {
      expect(await db.collection("enrollments").countDocuments({ studentId: "learner" })).toBe(1);
      expect(await db.collection("enrollments").findOne({ id: "term" })).toMatchObject({ cohortBatchId: "open", currentLevel: 3 });
      expect(await db.collection("learner_actions").countDocuments({ kind: "resume" })).toBe(1);
      expect(await db.collection("learner_batch_moves").countDocuments({ to: "open" })).toBe(1);
    });
  } finally {
    vi.unstubAllEnvs();
    await driver.disconnect();
    dbRouter.setDomainRoute("schools", "memory");
    dbRouter.setDomainRoute("commerce", "memory");
  }
}, 60000);
