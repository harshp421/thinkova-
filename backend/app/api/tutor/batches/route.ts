import { generatedSchool } from "@backend/lib/school-identity";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { NextRequest, NextResponse } from "next/server";
import { dbManager, dbRouter } from "@backend/database/client";
import type { SchoolEntity, StudentEntity, EnrollmentEntity, CourseProgressEntity, TutorEntity } from "@backend/database/types";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    if (!["SUPER_ADMIN", "TUTOR"].includes(session.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const selected = req.nextUrl.searchParams.get("batchId");
    const requested = req.nextUrl.searchParams.get("tutorId");
    const tutorId = requested || (session.role === "SUPER_ADMIN" && selected
      ? (await dbManager.schools.getBatch(selected))?.tutorId : undefined);
    const tutor = session.role === "TUTOR"
      ? (await dbRouter.find<TutorEntity>("tutors", { userId: session.userId, status: "ACTIVE" }, { limit: 1 }, "schools"))[0]
      : tutorId ? await dbManager.schools.getTutor(tutorId) : null;
    if (session.role === "TUTOR" && !tutor) return NextResponse.json({ error: "Your active tutor profile must be linked to this login." }, { status: 403 });
    if (tutorId && tutor?.id !== tutorId) return NextResponse.json({ error: "Tutor unavailable." }, { status: 404 });
    const chooseBatch = session.role === "SUPER_ADMIN" && !requested;
    const linked = chooseBatch ? await dbManager.schools.listAllBatches()
      : tutor ? await dbManager.schools.listBatchesByTutorId(tutor.id) : [];
    const schoolIds = [...new Set(linked.map(row => row.schoolId).filter(Boolean))];
    const schools = schoolIds.length ? await dbRouter.find<SchoolEntity>("schools",
      { id: { $in: schoolIds } }, undefined, "schools") : [];
    const byId = new Map(schools.map(row => [row.id, row]));
    const batches = linked.filter(row => {
      const profile = byId.get(row.schoolId);
      return !profile || (!generatedSchool(profile) && profile.status === "ACTIVE");
    });
    const activeBatch = selected ? batches.find(item => item.id === selected) : chooseBatch ? undefined : batches[0];
    if (selected && !activeBatch) return NextResponse.json({ error: "Assigned batch unavailable." }, { status: 404 });
    const school = activeBatch && byId.get(activeBatch.schoolId);

    // 4. Resolve real enrolled students in this batch from MongoDB Atlas
    const dbEnrollments = activeBatch
      ? await dbManager.commerce.getEnrollmentsByBatchId(activeBatch.id)
      : [];

    const links = activeBatch ? await dbRouter.find<{ courseId: string }>("batch_course_assignments",
      { batchId: activeBatch.id, status: "ACTIVE" }, undefined, "schools") : [];
    const courses = links.length ? await dbRouter.find<{ id: string; title: string }>("courses",
      { id: { $in: links.map(link => link.courseId) }, status: "ACTIVE" }, undefined, "schools") : [];
    const titles = new Map(courses.map(row => [row.id, row.title]));
    const enrolled = dbEnrollments.filter(row => row.status === "ENROLLED" && row.courseId && titles.has(row.courseId));
    const progressRows = enrolled.length ? await dbRouter.find<CourseProgressEntity>("course_progress",
      { enrollmentId: { $in: enrolled.map(row => row.id) } }, undefined, "commerce") : [];
    const byEnrollment = new Map(progressRows.map(row => [row.enrollmentId, row]));
    const roster: Array<{
      student: StudentEntity;
      enrollment: EnrollmentEntity;
      progress?: { percent: number; title: string; milestones: string[] };
      parentName?: string;
      parentPhone?: string;
      parentEmail?: string;
      trackTitle?: string;
    }> = [];

    if (dbEnrollments.length > 0) {
      for (const enr of enrolled) {
        const student = await dbManager.commerce.getStudentById(enr.studentId);
        if (student) {
          const parent = await dbManager.commerce.getUserById(student.parentUserId);
          const progress = byEnrollment.get(enr.id);
          roster.push({
            progress: progress?.studentId === student.id ? {
              percent: progress.completionPercentage,
              title: progress.courseTitle,
              milestones: (progress.milestones ?? []).filter(m => m.completed).map(m => m.title),
            } : undefined,
            student,
            enrollment: enr,
            parentName: parent?.fullName || parent?.username,
            parentPhone: parent?.phone,
            parentEmail: parent?.email,
            trackTitle: titles.get(enr.courseId!),
          });
        }
      }
    }

    // 5. Fetch Assessments for this batch
    const assessments = activeBatch
      ? await dbManager.commerce.getAssessmentsByBatchId(activeBatch.id)
      : [];

    return NextResponse.json({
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
      assessments: assessments.filter(item => item.courseId && titles.has(item.courseId)),
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
