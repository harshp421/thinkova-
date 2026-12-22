import { dbManager, dbRouter } from "@backend/database/client";
import type { EnrollmentEntity } from "@backend/database/types";
import { paused, hasSubscriptionAccess } from "./enrolment-access";

export const aiCreatorsCourseId = "ai-study-helper";

export function matchesLearningCourse(actual: string | undefined, requested: string) {
  const normalize = (id: string | undefined) => id === "ai-for-young-creators" ? aiCreatorsCourseId : id;
  return normalize(actual) === normalize(requested);
}

export function activeLearningEnrollment(enrollments: EnrollmentEntity[], courseId?: string) {
  return enrollments
    .filter((row) => row.status === "ENROLLED" && !paused(row) && hasSubscriptionAccess(row) && row.courseId &&
      (!courseId || matchesLearningCourse(row.courseId, courseId)))
    .sort((a, b) => (+new Date(b.enrolledAt) || 0) - (+new Date(a.enrolledAt) || 0) || a.id.localeCompare(b.id))[0];
}

export async function enrollmentProgress(enrollment: EnrollmentEntity, enrollments: EnrollmentEntity[]) {
  if (!enrollment.courseId) return null;
  const exact = await dbManager.commerce.getCourseProgressByStudent(enrollment.studentId, enrollment.courseId, enrollment.id);
  if (exact || enrollments.filter((row) => matchesLearningCourse(row.courseId, enrollment.courseId!)).length !== 1) return exact;
  const legacy = await dbManager.commerce.getCourseProgressByStudent(enrollment.studentId, enrollment.courseId);
  return legacy && !legacy.enrollmentId ? legacy : null;
}

export async function parentLearnerRoster(parentId: string, includePending = false) {
  const students = await dbManager.commerce.getStudentsByParentId(parentId);
  if (!students.length) return [];
  const terms = await dbRouter.find<EnrollmentEntity>("enrollments", {
    studentId: { $in: students.map(student => student.id) }, status: { $in: includePending ? ["ENROLLED", "PENDING_PAYMENT"] : ["ENROLLED"] },
  }, undefined, "commerce");
  const byStudent = new Map<string, EnrollmentEntity[]>();
  for (const term of terms) {
    const rows = byStudent.get(term.studentId) || [];
    rows.push(term);
    byStudent.set(term.studentId, rows);
  }
  return students.map(student => {
    const rows = byStudent.get(student.id) || [];
    const activeEnrollment = activeLearningEnrollment(rows);
    const activeCourseIds = [...new Set(rows.flatMap(row =>
      row.courseId && activeLearningEnrollment([row]) ? [row.courseId] : []
    ))];
    return { ...student, isEnrolled: Boolean(activeEnrollment), activeEnrollment: activeEnrollment ?? (includePending ? rows.find(row => row.status === "PENDING_PAYMENT") : null) ?? null, activeCourseIds };
  });
}
