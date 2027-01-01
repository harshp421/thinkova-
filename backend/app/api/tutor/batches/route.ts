import { database } from "@backend/admin/access";
import type { Work } from "@backend/lib/portfolios";
import { generatedSchool } from "@backend/lib/school-identity";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { NextRequest, NextResponse } from "next/server";
import { dbManager, dbRouter } from "@backend/database/client";
import { batchStudents } from "@backend/lib/batch-students";
import type {
  CourseEntity,
  SchoolEntity,
  StudentEntity,
  EnrollmentEntity,
  CourseProgressEntity,
  TutorEntity,
  UserEntity,
} from "@backend/database/types";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    if (!["SUPER_ADMIN", "TUTOR"].includes(session.role))
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const selected = req.nextUrl.searchParams.get("batchId");
    const requested = req.nextUrl.searchParams.get("tutorId");
    const tutorId =
      requested ||
      (session.role === "SUPER_ADMIN" && selected
        ? (await dbManager.schools.getBatch(selected))?.tutorId
        : undefined);
    const chooseBatch = session.role === "SUPER_ADMIN" && !requested;
    let tutor: TutorEntity | null = null;
    let prefetchedBatches: Awaited<ReturnType<typeof dbManager.schools.listBatchesByTutorId>> | null = null;
    if (session.role === "TUTOR") {
      if (session.tutorProfileId) {
        const [matchedTutors, candidateBatches] = await Promise.all([
          dbRouter.find<TutorEntity>(
            "tutors",
            { userId: session.userId, status: "ACTIVE" },
            { limit: 1, exclude: ["photo"] },
            "schools",
          ),
          dbManager.schools.listBatchesByTutorId(session.tutorProfileId),
        ]);
        tutor = matchedTutors[0] ?? null;
        if (tutor && tutor.id === session.tutorProfileId) {
          prefetchedBatches = candidateBatches;
        }
      } else {
        tutor =
          (
            await dbRouter.find<TutorEntity>(
              "tutors",
              { userId: session.userId, status: "ACTIVE" },
              { limit: 1, exclude: ["photo"] },
              "schools",
            )
          )[0] ?? null;
      }
    } else if (tutorId) {
      tutor = (await dbRouter.find<TutorEntity>("tutors", { id: tutorId }, { limit: 1, exclude: ["photo"] }, "schools"))[0] ?? null;
    }
    if (session.role === "TUTOR" && !tutor)
      return NextResponse.json(
        { error: "Your active tutor profile must be linked to this login." },
        { status: 403 },
      );
    if (tutorId && tutor?.id !== tutorId)
      return NextResponse.json({ error: "Tutor unavailable." }, { status: 404 });
    const linked = chooseBatch
      ? await dbManager.schools.listAllBatches()
      : prefetchedBatches !== null
        ? prefetchedBatches
        : tutor
          ? await dbManager.schools.listBatchesByTutorId(tutor.id)
          : [];
    const view = req.nextUrl.searchParams.get("view");
    const schoolIds = [...new Set(linked.map((row) => row.schoolId).filter(Boolean))];
    const linkedIds = linked.map((b) => b.id);
    const [schools, overviewLinks, overviewEnrollments] = await Promise.all([
      schoolIds.length
        ? dbRouter.find<SchoolEntity>("schools", { id: { $in: schoolIds } }, undefined, "schools")
        : Promise.resolve([] as SchoolEntity[]),
      view === "overview" && linkedIds.length
        ? dbRouter.find<{ batchId: string; courseId: string }>(
            "batch_course_assignments",
            { batchId: { $in: linkedIds }, status: "ACTIVE" },
            undefined,
            "schools",
          )
        : Promise.resolve([] as { batchId: string; courseId: string }[]),
      view === "overview" && linkedIds.length
        ? dbRouter.find<EnrollmentEntity>(
            "enrollments",
            { status: "ENROLLED", cohortBatchId: { $in: linkedIds } },
            undefined,
            "commerce",
          )
        : Promise.resolve([] as EnrollmentEntity[]),
    ]);
    const byId = new Map(schools.map((row) => [row.id, row]));
    const batches = linked.filter((row) => {
      const profile = byId.get(row.schoolId);
      return !profile || (!generatedSchool(profile) && profile.status === "ACTIVE");
    });
    const activeBatch = selected
      ? batches.find((item) => item.id === selected)
      : chooseBatch
        ? undefined
        : batches[0];
    if (selected && !activeBatch)
      return NextResponse.json({ error: "Assigned batch unavailable." }, { status: 404 });
    const school = activeBatch && byId.get(activeBatch.schoolId);

    if (view === "students" || view === "student") {
      if (!selected || !activeBatch)
        return NextResponse.json({ error: "Assigned batch required." }, { status: 404 });
      return await batchStudents(activeBatch, req.nextUrl.searchParams, view);
    }

    // Overview uses only currently assigned courses. No family contact details are returned.
    if (view === "overview") {
      const validBatchIds = new Set(batches.map((b) => b.id));
      const links = overviewLinks.filter((l) => validBatchIds.has(l.batchId));
      const courseIds = [...new Set(links.map((l) => l.courseId))];
      const linkKeys = new Set(links.map((l) => `${l.batchId}\0${l.courseId}`));
      const candidateEnrollments = overviewEnrollments.filter(
        (e) => e.cohortBatchId && e.courseId && linkKeys.has(`${e.cohortBatchId}\0${e.courseId}`),
      );
      const ids = [...new Set(candidateEnrollments.map((e) => e.studentId))];
      const tutorIds = [...new Set(batches.map((b) => b.tutorId))];
      const [courses, students, work, teachers] = await Promise.all([
        courseIds.length
          ? dbRouter.find<CourseEntity>(
              "courses",
              { id: { $in: courseIds }, status: "ACTIVE" },
              undefined,
              "schools",
            )
          : Promise.resolve([] as CourseEntity[]),
        ids.length
          ? dbRouter.find<StudentEntity>("students", { id: { $in: ids } }, undefined, "commerce")
          : Promise.resolve([] as StudentEntity[]),
        ids.length
          ? database("commerce").withDatabase((db) =>
              db
                .collection<Work>("build_submissions")
                .find(
                  {
                    status: "submitted",
                    batchId: { $in: batches.map((b) => b.id) },
                    termId: { $in: candidateEnrollments.map((e) => e.id) },
                  },
                  { projection: { "files.data": 0, draftReview: 0 } },
                )
                .sort({ submittedAt: -1 })
                .toArray(),
            )
          : Promise.resolve([] as Work[]),
        tutor
          ? Promise.resolve([tutor])
          : tutorIds.length
            ? dbRouter.find<TutorEntity>(
                "tutors",
                { id: { $in: tutorIds }, status: "ACTIVE" },
                { exclude: ["photo"] },
                "schools",
              )
            : Promise.resolve([] as TutorEntity[]),
      ]);
      const active = new Set(courses.map((c) => c.id));
      const pairs = links
        .filter((l) => active.has(l.courseId))
        .map((l) => ({ cohortBatchId: l.batchId, courseId: l.courseId }));
      const enrollments = candidateEnrollments.filter((e) => e.courseId && active.has(e.courseId));
      const names = new Map(students.map((s) => [s.id, s.fullName]));
      const membership = new Set(enrollments.map((e) => JSON.stringify([e.courseId, e.studentId,e.id,e.cohortBatchId])));
      const reviews = work.flatMap((w) => {
        const courseId = w.courseId;
        if (!courseId || !membership.has(JSON.stringify([courseId, w.studentId,w.termId,w.batchId]))) return [];
        return [
          {
            id: w.submissionId,
            taskId: w.taskId,
            studentId: w.studentId,
            courseId,
            title: w.taskTitle,
            submittedAt: w.submittedAt,
            note: w.note,
            files: w.files.map((f) => ({ name: f.name, size: f.size })),
          },
        ];
      });
      const offerings = pairs.map(({ cohortBatchId: batchId, courseId }) => {
        const course = courses.find((c) => c.id === courseId)!;
        const group = batches.find((b) => b.id === batchId);
        return {
          batchId,
          courseId,
          title: course.title,
          summary: course.summary,
          track: course.trackName || course.trackId,
          weeks: course.weeklyPlan?.length || Number.parseInt(course.duration, 10) || null,
          tutorName: teachers.find((t) => t.id === group?.tutorId)?.fullName,
        };
      });
      return NextResponse.json(
        {
          success: true,
          batches,
          tutor,
          offerings,
          students: enrollments.map((e) => ({
            id: e.studentId,
            name: names.get(e.studentId),
            batchId: e.cohortBatchId,
            courseId: e.courseId,
          })),
          reviews,
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }

    // 4. Resolve real enrolled students, course links, and assessments in parallel
    const [dbEnrollments, links, assessments] = activeBatch
      ? await Promise.all([
          dbManager.commerce.getEnrollmentsByBatchId(activeBatch.id),
          dbRouter.find<{ courseId: string }>(
            "batch_course_assignments",
            { batchId: activeBatch.id, status: "ACTIVE" },
            undefined,
            "schools",
          ),
          dbManager.commerce.getAssessmentsByBatchId(activeBatch.id),
        ])
      : [[], [], []];
    const courses = links.length
      ? await dbRouter.find<{ id: string; title: string }>(
          "courses",
          { id: { $in: links.map((link) => link.courseId) }, status: "ACTIVE" },
          undefined,
          "schools",
        )
      : [];
    const titles = new Map(courses.map((row) => [row.id, row.title]));
    const enrolled = dbEnrollments.filter(
      (row) => row.status === "ENROLLED" && row.courseId && titles.has(row.courseId),
    );
    const enrolledStudentIds = [...new Set(enrolled.map((row) => row.studentId).filter(Boolean))];
    const [progressRows, studentRows] = enrolled.length
      ? await Promise.all([
          dbRouter.find<CourseProgressEntity>(
            "course_progress",
            { enrollmentId: { $in: enrolled.map((row) => row.id) } },
            undefined,
            "commerce",
          ),
          enrolledStudentIds.length
            ? dbRouter.find<StudentEntity>(
                "students",
                { id: { $in: enrolledStudentIds } },
                undefined,
                "commerce",
              )
            : Promise.resolve([] as StudentEntity[]),
        ])
      : [[] as CourseProgressEntity[], [] as StudentEntity[]];
    const parentUserIds = [...new Set(studentRows.map((student) => student.parentUserId).filter(Boolean))];
    const parentRows = parentUserIds.length
      ? await dbRouter.find<UserEntity>(
          "users",
          { id: { $in: parentUserIds } },
          undefined,
          "commerce",
        )
      : [];
    const byEnrollment = new Map(progressRows.map((row) => [row.enrollmentId, row]));
    const studentsById = new Map(studentRows.map((student) => [student.id, student]));
    const parentsById = new Map(parentRows.map((parent) => [parent.id, parent]));
    const roster: Array<{
      student: StudentEntity;
      enrollment: EnrollmentEntity;
      progress?: { percent: number; title: string; milestones: string[] };
      parentName?: string;
      parentPhone?: string;
      parentEmail?: string;
      trackTitle?: string;
    }> = [];

    for (const enr of enrolled) {
      const student = studentsById.get(enr.studentId);
      if (student) {
        const parent = parentsById.get(student.parentUserId);
        const progress = byEnrollment.get(enr.id);
        roster.push({
          progress:
            progress?.studentId === student.id
              ? {
                  percent: progress.completionPercentage,
                  title: progress.courseTitle,
                  milestones: (progress.milestones ?? []).filter((m) => m.completed).map((m) => m.title),
                }
              : undefined,
          student,
          enrollment: enr,
          parentName: parent?.fullName || parent?.username,
          parentPhone: parent?.phone,
          parentEmail: parent?.email,
          trackTitle: titles.get(enr.courseId!),
        });
      }
    }

    return NextResponse.json(
      {
        success: true,
        tutor,
        batches,
        activeBatch: activeBatch
          ? {
              ...activeBatch,
              schoolName: school?.officialName ?? null,
              schoolCity: school?.city || "",
              labRoom: school?.labRoomNumber || "",
            }
          : null,
        roster,
        assessments: assessments.filter((item) => item.courseId && titles.has(item.courseId)),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
