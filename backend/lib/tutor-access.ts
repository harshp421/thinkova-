import type { AuthSessionPayload } from "@backend/lib/auth-session";
import { dbManager } from "@backend/database/client";
import type { CourseEntity, CourseWeeklyPlanItem } from "@backend/database/types";
import { allCourses } from "@shared/data/tracks";

export interface CatalogCourseSummary {
  id: string;
  title: string;
  trackName: string;
  grades: string;
  duration: string;
}

/**
 * Verifies whether a TUTOR or SUPER_ADMIN session is authorized to publish or upload
 * videos for the requested batch scope.
 */
export async function verifyTutorVideoAccess(
  session: AuthSessionPayload,
  batchId?: string
): Promise<{ allowed: true } | { allowed: false; status: number; error: string }> {
  if (session.role === "SUPER_ADMIN") {
    if (batchId && !await dbManager.schools.getBatch(batchId)) {
      return { allowed: false, status: 404, error: "Cohort batch not found." };
    }
    return { allowed: true };
  }

  if (session.role !== "TUTOR") {
    return { allowed: false, status: 403, error: "Forbidden: Tutor or Administrator access required." };
  }

  const normalizedEmail = session.email.toLowerCase();

  if (batchId) {
    const batch = await dbManager.schools.getBatch(batchId);
    if (!batch) {
      return { allowed: false, status: 404, error: "Cohort batch not found." };
    }
    const tutor = await dbManager.schools.getTutor(batch.tutorId);
    if (!tutor || tutor.status !== "ACTIVE" || tutor.email.toLowerCase() !== normalizedEmail) {
      return { allowed: false, status: 403, error: "Forbidden: You are not assigned to this cohort batch." };
    }
    return { allowed: true };
  }

  // Course-wide publishing requires an active registered tutor.
  const tutors = await dbManager.schools.listAllTutors();
  if (!tutors.some((t) => t.status === "ACTIVE" && t.email.toLowerCase() === normalizedEmail)) {
    return { allowed: false, status: 403, error: "Active tutor registration required." };
  }

  return { allowed: true };
}

function buildFallbackWeeklyPlan(course: {
  title: string;
  duration?: string;
  weeklyPlan?: Array<{ week: number; title: string; subtitle: string; tags?: string[] }>;
}): CourseWeeklyPlanItem[] {
  if (course.weeklyPlan && course.weeklyPlan.length > 0) {
    return course.weeklyPlan.map((wp) => ({
      week: wp.week,
      title: wp.title,
      subtitle: wp.subtitle,
      tags: wp.tags,
    }));
  }

  const match = (course.duration || "6 weeks").match(/(\d+)/);
  const totalWeeks = Math.min(12, Math.max(4, match ? Number(match[1]) : 6));
  return Array.from({ length: totalWeeks }, (_, idx) => {
    const week = idx + 1;
    const isFinal = week === totalWeeks;
    return {
      week,
      title: isFinal ? `${course.title} · Demo Day` : `Week ${week} · Studio Lab Session`,
      subtitle: isFinal
        ? "Live parent & tutor showcase of the completed project."
        : `Hands-on guided workshop and mentor walkthrough for Week ${week}.`,
    };
  });
}

export async function getMergedCourseCatalog(): Promise<CatalogCourseSummary[]> {
  const dbCourses = await dbManager.schools.listAllCourses();
  const byId = new Map<string, CatalogCourseSummary>();

  for (const c of allCourses) {
    byId.set(c.id, {
      id: c.id,
      title: c.title,
      trackName: c.trackName,
      grades: c.grades,
      duration: c.duration,
    });
  }

  for (const c of dbCourses) {
    byId.set(c.id, {
      id: c.id,
      title: c.title,
      trackName: c.trackName,
      grades: c.grades,
      duration: c.duration,
    });
  }

  return Array.from(byId.values());
}

export function resolveCourseFallback(
  courseId: string,
  dbCourse: CourseEntity | null
): { courseTitle: string; weeklyPlan: CourseWeeklyPlanItem[] } {
  const staticCourse = allCourses.find((c) => c.id.toLowerCase() === courseId.toLowerCase());
  const courseTitle = dbCourse?.title || staticCourse?.title || "ThinkOva Lab Studio";
  const rawPlan =
    dbCourse?.weeklyPlan && dbCourse.weeklyPlan.length > 0
      ? dbCourse.weeklyPlan
      : staticCourse
      ? buildFallbackWeeklyPlan(staticCourse)
      : buildFallbackWeeklyPlan({ title: courseTitle, duration: dbCourse?.duration || "6 weeks" });

  return { courseTitle, weeklyPlan: rawPlan };
}
