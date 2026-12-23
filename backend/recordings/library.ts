import { generatedSchool } from "../lib/school-identity";
import type { Db } from "mongodb";
import { dbRouter } from "@backend/database/client";
import type { CohortBatchEntity, CourseEntity, TutorEntity } from "@backend/database/types";
import type { MongoDatabaseDriver } from "@backend/database/drivers/mongo-driver";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import type { RecordingMetadata } from "@shared/types/recording-metadata";
import type { AuthSessionPayload } from "@backend/lib/auth-session";

type Assignment = { batchId: string; courseId: string; status: "ACTIVE" | "INACTIVE" };
export type TutorPublication = {
  classId?: string;
  uploadedBy?: string;
  _id: string;
  tutorId: string;
  tutorName: string;
  courseId: string;
  courseTitle: string;
  batchId?: string;
  weekNumber: number;
  title: string;
  videoUrl: string;
  metadata?: RecordingMetadata;
  publishedAt: Date;
  unpublishedAt?: Date;
};

export function publications(db: Db) {
  return tutorDashboardDb(db).collection<TutorPublication>("tutor_recording_publications");
}

export async function assignedRecordingCourses(
  session: AuthSessionPayload,
  batchId?: string,
): Promise<{
  tutor: TutorEntity | null;
  courseIds: string[] | null;
  pairs?: { batchId: string; courseId: string; batchCode: string }[];
}> {
  if (session.role === "SUPER_ADMIN") return { tutor: null, courseIds: null };
  const tutor = (
    await dbRouter.find<TutorEntity>(
      "tutors",
      { userId: session.userId, status: "ACTIVE" },
      { limit: 1 },
      "schools",
    )
  )[0];
  if (!tutor) return { tutor: null, courseIds: [] };
  const batches = await dbRouter.find<CohortBatchEntity>(
    "batches",
    { tutorId: tutor.id, ...(batchId ? { id: batchId } : {}) },
    undefined,
    "schools",
  );
  const ids = [...new Set(batches.map((row) => row.schoolId).filter(Boolean))];
  const schools = ids.length
    ? await dbRouter.find<{ id: string; schoolUid: string; officialName: string }>(
        "schools",
        { id: { $in: ids } },
        undefined,
        "schools",
      )
    : [];
  const excluded = new Set(schools.filter(generatedSchool).map((row) => row.id));
  const assignments = await dbRouter.find<Assignment>(
    "batch_course_assignments",
    {
      batchId: { $in: batches.filter((row) => !excluded.has(row.schoolId)).map((batch) => batch.id) },
      status: "ACTIVE",
    },
    undefined,
    "schools",
  );
  const courses = await dbRouter.find<CourseEntity>(
    "courses",
    { id: { $in: assignments.map((assignment) => assignment.courseId) }, status: "ACTIVE" },
    undefined,
    "schools",
  );
  const courseIds = courses.map((course) => course.id);
  return {
    tutor,
    courseIds,
    pairs: assignments
      .filter((a) => courseIds.includes(a.courseId))
      .map((a) => ({
        batchId: a.batchId,
        courseId: a.courseId,
        batchCode: batches.find((b) => b.id === a.batchId)?.batchCode || a.batchId,
      })),
  };
}

export function listCourseRecordings(courseId: string, weekNumber: number, batchId?: string) {
  const driver = dbRouter.getDriverForDomain("schools");
  if (driver.dialect !== "mongodb" || !("withDatabase" in driver)) return Promise.resolve([]);
  return (driver as MongoDatabaseDriver).withDatabase((db) =>
    publications(db)
      .find({
        courseId,
        weekNumber,
        unpublishedAt: { $exists: false },
        $or: [{ batchId: { $exists: false } }, ...(batchId ? [{ batchId }] : [])],
      })
      .sort({ publishedAt: -1 })
      .limit(50)
      .toArray(),
  );
}

export function findPublication(id: string) {
  const driver = dbRouter.getDriverForDomain("schools");
  if (driver.dialect !== "mongodb" || !("withDatabase" in driver)) return Promise.resolve(null);
  return (driver as MongoDatabaseDriver).withDatabase((db) =>
    publications(db).findOne({ _id: id, unpublishedAt: { $exists: false } }),
  );
}

export function latestPublications(tutorId?: string) {
  const driver = dbRouter.getDriverForDomain("schools");
  if (driver.dialect !== "mongodb" || !("withDatabase" in driver)) return Promise.resolve([]);
  return (driver as MongoDatabaseDriver).withDatabase((db) =>
    publications(db)
      .find({ unpublishedAt: { $exists: false }, ...(tutorId ? { tutorId } : {}) })
      .sort({ publishedAt: -1 })
      .limit(100)
      .toArray(),
  );
}
