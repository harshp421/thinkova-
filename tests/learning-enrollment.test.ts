import { expect, it } from "vitest";
import { NextRequest } from "next/server";
import { authenticateParent } from "./fixtures";
import { dbManager, dbRouter } from "@backend/database/client";
import { GET as progress } from "@backend/app/api/learning/progress/route";
import { POST as gradeQuiz } from "@backend/app/api/learning/quiz/route";

it("uses active enrolment progress and saves verified quiz results separately from tutor grades", async () => {
  const studentId = "learning-fixture-child";
  const courseId = "ai-study-helper";
  const now = new Date();
  await dbManager.commerce.upsertStudent({ id: studentId, parentUserId: "fixture-parent", fullName: "Test Student", schoolUid: "TEST", currentGrade: 6, createdAt: now });
  for (const [id, status] of [["old-term", "REFUNDED"], ["new-term", "ENROLLED"]] as const) {
    await dbManager.commerce.upsertEnrollment({ id, status, studentId, courseId, cohortBatchId: "test-batch", schoolUid: "TEST", paymentPlan: "FULL", currentLevel: 1, enrolledAt: now });
    await dbManager.commerce.upsertCourseProgress({ id: `progress-${id}`, enrollmentId: id, studentId, courseId, parentUserId: "fixture-parent",
      completionPercentage: id === "old-term" ? 100 : 10, currentWeek: 6, milestones: [{ id: "m6", weekNumber: 6, title: "Build", summary: "", completed: true, score: 4 }],
    });
  }
  const view = new NextRequest(`http://localhost/api/learning/progress?studentId=${studentId}`);
  await authenticateParent(view);
  expect(await (await progress(view)).json()).toMatchObject({ isEnrolled: true, progress: { enrollmentId: "new-term", completionPercentage: 10 } });
  const attempt = async (answers: Record<string, string>) => {
    const req = new NextRequest("http://localhost/api/learning/quiz", {
      method: "POST", body: JSON.stringify({ studentId, courseId, levelNumber: 6, answers }),
    });
    await authenticateParent(req);
    return gradeQuiz(req);
  };
  expect((await attempt({ q1: "B" })).status).toBe(422);
  const scored = await attempt({ q1: "B", q2: "B", q3: "A", q4: "B", q5: "B" });
  expect(await scored.json()).toMatchObject({ score: 5, passed: true });
  expect(await dbRouter.get("quiz_results", "new-term:test-two-tasks", "commerce")).toMatchObject({ enrollmentId: "new-term", lastPassingScore: 5 });
  expect(await dbManager.commerce.getCourseProgressByStudent(studentId, courseId, "new-term")).toMatchObject({ completionPercentage: 10, milestones: [{ score: 4 }] });
});
