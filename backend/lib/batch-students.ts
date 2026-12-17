import { NextResponse } from "next/server";
import { database } from "@backend/admin/access";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import type { CohortBatchEntity, CourseProgressEntity } from "@backend/database/types";


const unavailable = () => NextResponse.json({ error: "Enrollment or course unavailable." }, { status: 404 });
const ok = (value: object) =>
  NextResponse.json({ success: true, ...value }, { headers: { "Cache-Control": "private, no-store" } });

// Called after the route resolves the tutor's active school and assigned batch.
export async function batchStudents(
  batch: CohortBatchEntity,
  params: URLSearchParams,
  view: "student" | "students",
) {
  const courseId = params.get("courseId");
  const studentId = view === "student" ? params.get("studentId") : null;
  if (!courseId || (view === "student" && !studentId)) return unavailable();
  const scope = { batchId: batch.id, courseId };
  const schools = database("schools");
  const course = await schools.withDatabase(async (db) => {
    const link = await db
      .collection("batch_course_assignments")
      .findOne({ ...scope, status: "ACTIVE" }, { projection: { _id: 1 } });
    return (
      link &&
      db
        .collection("courses")
        .findOne({ id: courseId, status: "ACTIVE" }, { projection: { duration: 1, "weeklyPlan.week": 1 } })
    );
  });
  if (!course) return unavailable();
  return database("commerce").withDatabase(async (db) => {
    const enrollments = await db
      .collection("enrollments")
      .find(
        { cohortBatchId: batch.id, courseId, status: "ENROLLED", ...(studentId ? { studentId } : {}) },
        { projection: { id: 1, studentId: 1, enrolledAt: 1 } },
      )
      .sort({ enrolledAt: -1 })
      .toArray();
    const byStudent = new Map<string, string>();
    for (const e of enrollments) if (!byStudent.has(e.studentId)) byStudent.set(e.studentId, e.id);
    if (!byStudent.size) return studentId ? unavailable() : ok({ students: [] });
    const [students, progress] = await Promise.all([
      db
        .collection("students")
        .find({ id: { $in: [...byStudent.keys()] } }, { projection: { id: 1, fullName: 1, avatarUrl: 1 } })
        .sort({ fullName: 1, id: 1 })
        .toArray(),
      db
        .collection<CourseProgressEntity>("course_progress")
        .find(
          { courseId, enrollmentId: { $in: [...byStudent.values()] } },
          {
            projection: {
              studentId: 1,
              enrollmentId: 1,
              lastActiveAt: 1,
              currentWeek: 1,
              totalWeeks: 1,
              "milestones.completed": 1,
              "milestones.completedAt": 1,
              "milestones.title": 1,
            },
          },
        )
        .toArray(),
    ]);
    const byEnrollment = new Map(progress.map((p) => [p.enrollmentId, p]));
    const list = students.map((s) => {
      const row = byEnrollment.get(byStudent.get(s.id)!);
      const p = row?.studentId === s.id ? row : undefined;
      return {
        id: s.id,
        name: s.fullName,
        avatar:
          typeof s.avatarUrl === "string" && /^\/images\/[\w./-]+$/.test(s.avatarUrl) ? s.avatarUrl : null,
        done: p?.milestones?.filter((m) => m.completed).length ?? 0,
        total:
          p?.milestones?.length ||
          p?.totalWeeks ||
          course.weeklyPlan?.length ||
          Number.parseInt(course.duration, 10) ||
          null,
        lastActive: p?.lastActiveAt,
        currentWeek: p?.currentWeek,
      };
    });
    if (!studentId) return ok({ students: list });
    if (!list.length) return unavailable();
    const filter = { ...scope, studentId };
    const [open, questions, builds, attendance] = await Promise.all([
      db.collection("tutor_questions").countDocuments({ ...filter, status: { $in: ["submitted","waiting"] } }),
      db
        .collection("tutor_questions")
        .find(filter, { projection: { questionText: 1, status: 1, createdAt: 1 } })
        .sort({ createdAt: -1 })
        .limit(5)
        .toArray(),
      db
        .collection("build_submissions")
        .find(
          {
            studentId,
            ...scope,termId:byStudent.get(studentId),
            status: { $in: ["submitted", "reviewed"] },
          },
          { projection: { taskTitle: 1, status: 1, submittedAt: 1 } },
        )
        .sort({ submittedAt: -1 })
        .limit(5)
        .toArray(),
      schools.withDatabase(async (schoolDb) => {
        const dash = tutorDashboardDb(schoolDb);
        const held = await dash
          .collection("class_sessions")
          .distinct("id", {
            ...scope,
            status: "COMPLETED",
            ...(enrollments[0]?.enrolledAt ? { endsAt: { $gte: new Date(enrollments[0].enrolledAt) } } : {}),
          });
        const present = held.length
          ? await dash
              .collection("class_attendance")
              .distinct("classId", { ...filter, classId: { $in: held }, status: "PRESENT" })
          : [];
        return { held: held.length, present: present.length };
      }),
    ]);
    const activity = [
      ...questions.map((q) => ({
        title: q.questionText,
        kind: "Doubt raised",
        date: q.createdAt,
        status: q.status === "answered" ? "Resolved" : q.status === "waiting" ? "Waiting" : "Open",
      })),
      ...builds.map((b) => ({
        title: b.taskTitle,
        kind: "Assignment submitted",
        date: b.submittedAt,
        status: b.status === "reviewed" ? "Reviewed" : "Submitted",
      })),
      ...progress.flatMap((p) =>
        p.studentId === studentId
          ? (p.milestones ?? [])
              .filter((m) => m.completed && m.completedAt)
              .map((m) => ({
                title: m.title,
                kind: "Lesson completed",
                date: m.completedAt,
                status: "Completed",
              }))
          : [],
      ),
    ]
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .slice(0, 5);
    return ok({ student: list[0], open, attendance, activity });
  });
}
