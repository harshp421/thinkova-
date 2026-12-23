import { dbManager, dbRouter } from "@backend/database/client";
import type { StudentProgressSummary } from "@shared/components/learning/types";
import { activeLearningEnrollment, enrollmentProgress, matchesLearningCourse } from "./student-enrollment";

type Issued = { id: string; studentId: string; courseId: string; enrollmentId: string; issuedAt: Date; title?: string; revokedAt?: Date; showOnProfile?: boolean };
type CourseChoice = { id: string; title: string };

export async function studentCertificate(studentId: string, requestedCourse?: string): Promise<(StudentProgressSummary & { courses: CourseChoice[]; portfolioTermId?: string }) | null> {
  const [student, enrollments, certificates] = await Promise.all([
    dbManager.commerce.getStudentById(studentId), dbManager.commerce.getEnrollmentsByStudentId(studentId),
    dbRouter.find<Issued>("certificates", { studentId, status: "ISSUED" }, { sort: { issuedAt: "desc" } }, "commerce"),
  ]);
  if (!student) return null;
  const issued = certificates.filter(row => !row.revokedAt && row.showOnProfile !== false);
  const active = activeLearningEnrollment(enrollments, requestedCourse);
  const record = issued.find((row) => enrollments.some((term) => term.id === row.enrollmentId && term.courseId === row.courseId) &&
    (active ? row.enrollmentId === active.id : !requestedCourse || matchesLearningCourse(row.courseId, requestedCourse)));
  const enrollment = record ? enrollments.find((term) => term.id === record.enrollmentId) : active;
  if (!enrollment?.courseId) return null;
  const courseId = enrollment.courseId;
  const [course, progress] = await Promise.all([
    dbManager.schools.getCourseById(courseId), enrollmentProgress(enrollment, enrollments),
  ]);
  const courseTitle = course?.title || progress?.courseTitle || courseId;
  const milestones = progress?.milestones ?? [];
  const path = course?.weeklyPlan?.length ? course.weeklyPlan : milestones.map((row) => ({ week: row.weekNumber, title: row.title }));
  const levelsDone = milestones.filter((row) => row.completed).length;
  const totalLevels = path.length || progress?.totalWeeks || 0;
  const minutes = progress?.completedMinutes || 0;
  const overallPercentage = progress?.completionPercentage || 0;
  const courseIds = [...new Set(enrollments.filter((term) => term.courseId &&
    (term.status === "ENROLLED" || issued.some((row) => row.enrollmentId === term.id && row.courseId === term.courseId)))
    .map((term) => term.courseId!))];
  const catalog = await dbRouter.find<CourseChoice>("courses", { id: { $in: courseIds } }, undefined, "schools");
  return {
    courseId, courseTitle, levelsDone, totalLevels, overallPercentage,
    portfolioTermId: !record && active?.cohortBatchId ? active.id : undefined,
    courses: courseIds.map((id) => ({ id, title: catalog.find((item) => item.id === id)?.title || id })),
    lessonsDone: levelsDone, totalLessons: totalLevels, timeLearning: `${Math.floor(minutes / 60)} h ${minutes % 60} m`,
    buildTasksReviewed: 0, buildTasks: [], badges: [], skills: [],
    pathSteps: path.map((week) => ({
      weekNumber: week.week, weekLabel: `Week ${week.week}`, title: week.title,
      status: milestones.some((row) => row.weekNumber === week.week && row.completed)
        ? "completed" : week.week === (progress?.currentWeek ?? 1) ? "active" : "upcoming",
    })),
    certificate: {
      id: record?.id || enrollment.id, courseId, courseTitle, studentId,
      studentName: student.fullName, isUnlocked: Boolean(record),
      unlockedText: record ? (record.title || "Issued by Thinkova") : "Submit your final portfolio for tutor review. Thinkova checks eligibility and issues your certificate.",
      levelsCompleted: levelsDone, totalLevels, completionPercentage: overallPercentage,
      certificateCode: record?.id,
      issuedAt: record ? new Date(record.issuedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : undefined,
    },
  };
}
