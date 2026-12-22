import { authenticateParent } from "./fixtures";
import { dbManager, dbRouter } from "../backend/database/client";
import { describe, it, expect } from "vitest";
import { getStudentProgressData, CANONICAL_COURSES_PROGRESS } from "@shared/data/progress-data";
import { GET as getCertificates, POST as postCertificates } from "../backend/app/api/learning/certificates/route";
import { GET as downloadCertificate } from "../backend/app/api/learning/certificates/download/route";
import { NextRequest } from "next/server";

describe("Progress & Certificates Engine and API", () => {
  it("1. Loads canonical course progress matching exact Figma image specifications", () => {
    const progress = getStudentProgressData("aarav", "ai-for-young-creators", "Aarav Sharma");

    // Top 4 stats
    expect(progress.lessonsDone).toBe(27);
    expect(progress.totalLessons).toBe(40);
    expect(progress.levelsDone).toBe(5);
    expect(progress.totalLevels).toBe(8);
    expect(progress.timeLearning).toBe("18 h 30 m");
    expect(progress.buildTasksReviewed).toBe(4);
    expect(progress.overallPercentage).toBe(68);

    // 8-Week path steps
    expect(progress.pathSteps.length).toBe(8);
    expect(progress.pathSteps[0]?.title).toBe("Problem map");
    expect(progress.pathSteps[0]?.status).toBe("completed");
    expect(progress.pathSteps[5]?.title).toBe("Working agent");
    expect(progress.pathSteps[5]?.status).toBe("active");
    expect(progress.pathSteps[7]?.title).toBe("Demo day");
    expect(progress.pathSteps[7]?.status).toBe("upcoming");

    // Build tasks list
    expect(progress.buildTasks.length).toBe(6);
    expect(progress.buildTasks[0]?.title).toBe("Problem map and safety pledge");
    expect(progress.buildTasks[0]?.badgeLabel).toBe("Great");
    expect(progress.buildTasks[5]?.title).toBe("Give your agent a memory");
    expect(progress.buildTasks[5]?.badgeLabel).toBe("Due Fri");
    expect(progress.buildTasks[5]?.actionLabel).toBe("Open");

    // Badges & Skills
    expect(progress.badges.length).toBe(3);
    expect(progress.badges[0]?.title).toBe("Agent Builder badge");
    expect(progress.skills.length).toBe(4);
    expect(progress.skills.find((s) => s.name === "Prompting")?.percentage).toBe(80);
    expect(progress.skills.find((s) => s.name === "Safety")?.percentage).toBe(90);
  });

  async function learnerFixture() {
    const studentId = "certificate-learner";
    const courseId = "ai-study-helper";
    const enrollmentId = "certificate-enrolment";
    await dbManager.commerce.upsertStudent({ id: studentId, parentUserId: "fixture-parent", fullName: "Aarav & Sharma", schoolUid: "TEST", currentGrade: 6, createdAt: new Date() });
    await dbManager.commerce.upsertEnrollment({ id: enrollmentId, studentId, courseId, cohortBatchId: "batch", schoolUid: "TEST", status: "ENROLLED", paymentPlan: "FULL", currentLevel: 1, enrolledAt: new Date() });
    await dbRouter.upsert("courses", { id: courseId, title: "AI for Young Creators" }, "schools");
    return { studentId, courseId, enrollmentId };
  }

  it("loads actual course progress and withholds an unissued certificate", async () => {
    const { studentId } = await learnerFixture();
    const req = new NextRequest("http://localhost/api/learning/certificates?studentId=" + studentId + "&courseId=ai-for-young-creators&studentName=Untrusted");
    await authenticateParent(req);
    const res = await getCertificates(req);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ courseId: "ai-study-helper", summary: { levelsDone: 0 }, certificate: { studentName: "Aarav & Sharma", isUnlocked: false }, downloadUrl: null });
  });

  it("requires an issued record for claiming or downloading a certificate", async () => {
    const { studentId, courseId } = await learnerFixture();
    const claim = new NextRequest("http://localhost/api/learning/certificates", { method: "POST", body: JSON.stringify({ studentId, courseId, action: "claim" }) });
    await authenticateParent(claim);
    expect((await postCertificates(claim)).status).toBe(409);
    const download = new NextRequest("http://localhost/api/learning/certificates/download?studentId=" + studentId + "&courseId=" + courseId);
    await authenticateParent(download);
    expect((await downloadCertificate(download)).status).toBe(404);
  });

  it("exports the exact credential stored by the admin workflow", async () => {
    const { studentId, courseId, enrollmentId } = await learnerFixture();
    await dbRouter.upsert("certificates", { id: "CERT-ISSUED-FIXTURE", studentId, courseId, enrollmentId, status: "ISSUED", issuedAt: new Date("2026-04-12T00:00:00Z") }, "commerce");
    const req = new NextRequest("http://localhost/api/learning/certificates/download?studentId=" + studentId + "&courseId=" + courseId);
    await authenticateParent(req);
    const res = await downloadCertificate(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const text = await res.text();
    expect(text).toContain("<svg");
    expect(text).toContain("Aarav &amp; Sharma");
    expect(text).toContain("AI for Young Creators");
    expect(text).toContain("CERT-ISSUED-FIXTURE");
    expect(text).toContain("12 Apr 2026");

    const record = { id: "CERT-ISSUED-FIXTURE", studentId, courseId, enrollmentId, status: "ISSUED", issuedAt: new Date("2026-04-12T00:00:00Z") };
    await dbRouter.upsert("certificates", { ...record, showOnProfile: false }, "commerce");
    expect((await downloadCertificate(req)).status).toBe(404);
    await dbRouter.upsert("certificates", { ...record, showOnProfile: true, status: "REVOKED", revokedAt: new Date() }, "commerce");
    expect((await downloadCertificate(req)).status).toBe(404);
    await dbRouter.upsert("certificates", { ...record, showOnProfile: true, revokedAt: null }, "commerce");
    await dbManager.commerce.upsertEnrollment({ id: "new-certification-term", studentId, courseId,
      cohortBatchId: "new-batch", schoolUid: "TEST", status: "ENROLLED", paymentPlan: "FULL", currentLevel: 1,
      enrolledAt: new Date(Date.now() + 60_000) });
    expect((await downloadCertificate(req)).status).toBe(404);
    expect(await (await getCertificates(req)).json()).toMatchObject({ summary: { portfolioTermId: "new-certification-term" } });
  });

  it("5. Supports multiple enrolled courses dynamically", () => {
    const robProgress = getStudentProgressData("aarav", "robotics-starter", "Aarav Sharma");
    expect(robProgress.courseTitle).toBe("Robotics Starter: Build a Rover");
    expect(robProgress.levelsDone).toBe(0);
    expect(robProgress.totalLevels).toBe(8);
    expect(robProgress.pathSteps[0]?.title).toBe("Unbox & Motors");
  });
});

