import { it, expect } from "vitest";
import { NextRequest } from "next/server";
import { GET, POST, PATCH } from "../backend/app/api/admin/[module]/route";
import { GET as own, POST as submit } from "../backend/app/api/tutor/requests/route";
import { dbRouter } from "../backend/database/client";
import { MongoDatabaseDriver } from "../backend/database/drivers/mongo-driver";
import { createTestSession } from "./fixtures";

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
    expect(school.schoolUid).toMatch(/^TH-/);
    expect((await write("schools", { id: school.id, status: "ACTIVE" }, "PATCH")).status).toBe(200);
    const linked = await (await write("tutors", { userId: "teacher", fullName: "Tutor", phone: "1234567890" })).json();
    expect((await own(request(tutor))).status).toBe(403);
    expect((await write("tutors", { id: linked.id, backgroundVerified: true, status: "ACTIVE" }, "PATCH")).status).toBe(200);
    const course = { id: "rover", trackId: "robotics", title: "Rover", price: 5499, weeks: 6,
      minGrade: 5, maxGrade: 7, summary: "Learn robotics", whatTheyBuild: "A rover" };
    const proposal = await (await submit(request(tutor, "POST", { kind: "COURSE", course }))).json();
    const decide = () => write("requests", { id: proposal.id, status: "APPROVED", decisionNote: "Reviewed" }, "PATCH");
    const responses = await Promise.all([decide(), decide()]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
    expect((await read("courses")).items[0].secondPartFormatted).toBe("₹2,999");
    expect((await write("courses", { id: "rover", expectedPrice: 5499, price: 5999 }, "PATCH")).status).toBe(200);
    expect((await write("courses", { id: "rover", expectedPrice: 5499, price: 5000 }, "PATCH")).status).toBe(409);
    const batch = await (await write("batches", { schoolId: school.id, tutorId: linked.id, batchCode: "B1",
      startDate: "2027-01-01", level5Date: "2027-02-01", demoDayDate: "2027-03-01", gradeLevels: [6],
      startTime: "10:00", endTime: "11:00", dayOfWeek: "Friday", maxCapacity: 15 })).json();
    expect((await write("assignments", { batchId: batch.id, courseId: "rover", status: "ACTIVE" }, "PATCH")).status).toBe(200);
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
