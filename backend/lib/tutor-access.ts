import type { AuthSessionPayload } from "@backend/lib/auth-session";
import { dbManager, dbRouter } from "@backend/database/client";
import type { CourseEntity } from "@backend/database/types";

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

  const tutor = (await dbRouter.find<{ id: string }>("tutors",
    { userId: session.userId, status: "ACTIVE" }, { limit: 1 }, "schools"))[0];
  if (!tutor) return { allowed: false, status: 403, error: "An active linked tutor profile is required." };

  if (batchId) {
    const batch = await dbManager.schools.getBatch(batchId);
    if (!batch) {
      return { allowed: false, status: 404, error: "Cohort batch not found." };
    }
    if (batch.tutorId !== tutor.id) {
      return { allowed: false, status: 403, error: "Forbidden: You are not assigned to this cohort batch." };
    }
    return { allowed: true };
  }

  return { allowed: true };
}

export async function getAssignedCatalog(courseIds: string[] | null): Promise<CatalogCourseSummary[]> {
  if (courseIds?.length === 0) return [];
  const courses = await dbRouter.find<CourseEntity>("courses",
    { status: "ACTIVE", ...(courseIds ? { id: { $in: courseIds } } : {}) }, undefined, "schools");
  return courses.map(({ id, title, trackName, grades, duration }) => ({ id, title, trackName, grades, duration }));
}
