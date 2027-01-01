import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Db, Document } from "mongodb";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import { paused } from "@backend/lib/enrolment-access";
import { finalPortfolioTaskId, TASK_DEFINITIONS } from "@shared/data/learning-tasks";
import { certificationStatuses, type CertificateDetails, type CertificationDirectory, type CertificationRow } from "@shared/lib/admin-certification";
import { DashboardError } from "./access";
import { notificationDispatcher } from "@backend/notifications/dispatcher";
import { ruleDefaults, type RuleSection, type RuleValues } from "@shared/lib/admin-settings";

const title = "Certificate of completion";
const date = (value: unknown) => {
  const time = value ? new Date(String(value)) : null;
  return time && Number.isFinite(+time) ? time.toISOString() : undefined;
};
const pair = (left: string, right: string) => JSON.stringify([left, right]);
function group(rows: Document[], key: (row: Document) => string) {
  const groups = new Map<string, Document[]>();
  for (const row of rows) {
    const bucket = key(row);
    if (!groups.has(bucket)) groups.set(bucket, []);
    groups.get(bucket)!.push(row);
  }
  return groups;
}

export function portfolioResult(courseId: string, rows: Document[]): CertificationRow["portfolio"] {
  const latest = new Map<string, Document>();
  for (const row of rows) {
    const previous = latest.get(row.taskId);
    if (!previous || row.version > previous.version) latest.set(row.taskId, row);
  }
  const tasks = Object.values(TASK_DEFINITIONS).filter(task => task.courseId === courseId);
  const lastLevel = Math.max(...tasks.map(task => task.levelNumber));
  const required = tasks.filter(task => task.levelNumber === lastLevel).map(task => task.taskId);
  const final = latest.get(finalPortfolioTaskId);
  const relevant = final ? [final] : required.map(id => latest.get(id));
  const missing = !relevant.length || relevant.some(row => !row);
  const revision = relevant.find(row => row?.status === "reviewed" && row.review?.grade === "Needs Revision");
  const pending = relevant.find(row => row?.status === "submitted");
  const approved = !missing && relevant.every(row => row?.status === "reviewed" && row.review?.reviewerId &&
    ["Pass", "Exemplary"].includes(row.review.grade));
  const display = revision || pending || relevant.find(Boolean);
  return {
    state: revision ? "Revision requested" : approved ? "Approved" : pending ? "Under review" : "Not submitted",
    title: display?.taskTitle, submittedAt: date(display?.submittedAt), reviewedAt: date(display?.reviewedAt),
    reviewer: display?.review?.tutorName, feedback: display?.review?.feedback, version: display?.version,
  };
}

export function completionModules(course: Document | undefined, progress: Document | undefined) {
  const weeks = course?.weeklyPlan?.map((week: Document) => week.week) as number[] | undefined;
  const milestones = (progress?.milestones || []) as Document[];
  const completed = new Set(milestones.filter(row => row.completed === true).map(row => row.weekNumber));
  const total = weeks?.length || progress?.totalWeeks || 0;
  const done = weeks?.length ? weeks.filter(week => completed.has(week)).length : Math.min(total, completed.size);
  return { done, total, passed: total > 0 && done === total };
}

async function loadRows(db: Db, schools: Db, selector?: { id: string; studentId: string }, chunk?: Document[]) {
  const policy = await db.collection<{ _id: RuleSection; values: RuleValues }>("admin_platform_rules").findOne({ _id: "commerce" });
  const minimum = Number.parseInt(String(policy?.values.attendance ?? ruleDefaults("commerce").attendance), 10);
  const terms = chunk ?? await db.collection("enrollments").find(selector || { courseId: { $type: "string" } }).toArray();
  const ids = terms.map(term => term.id);
  const studentIds = [...new Set(terms.map(term => term.studentId))];
  const courseIds = [...new Set(terms.flatMap(term => term.courseId ? [term.courseId] : []))];
  const batchIds = [...new Set(terms.flatMap(term => term.cohortBatchId ? [term.cohortBatchId] : []))];
  const dash = tutorDashboardDb(schools);
  const [students, catalog, batches, progress, work, certificates, drafts, classes, presence, messages, reminders] =
    await Promise.all([
      db.collection("students").find({ id: { $in: studentIds } }, { projection: { id: 1, fullName: 1, currentGrade: 1 } }).toArray(),
      schools.collection("courses").find({ id: { $in: courseIds } }).toArray(),
      schools.collection("batches").find({ id: { $in: batchIds } }).toArray(),
      db.collection("course_progress").find({ enrollmentId: { $in: ids }, studentId: { $in: studentIds } }).sort({ updatedAt: -1 }).toArray(),
      db.collection("build_submissions").find({ termId: { $in: ids }, studentId: { $in: studentIds }, status: { $in: ["submitted", "reviewed"] } },
        { projection: { files: 0, draftReview: 0 } }).toArray(),
      db.collection("certificates").find({ enrollmentId: { $in: ids }, studentId: { $in: studentIds } }).toArray(),
      selector ? db.collection("certificate_drafts").find({ _id: { $in: ids } }).toArray() : [],
      dash.collection("class_sessions").find({ batchId: { $in: batchIds }, courseId: { $in: courseIds }, status: "COMPLETED" }).toArray(),
      dash.collection("class_attendance").find({ studentId: { $in: studentIds }, batchId: { $in: batchIds }, courseId: { $in: courseIds }, status: "PRESENT" }).toArray(),
      selector ? db.collection("learner_messages").find({ id: { $in: ids }, student: { $in: studentIds }, kind: "certificate", status: "sent" }).toArray() : [],
      selector ? db.collection("certificate_teacher_reminders").find({ enrollmentId: { $in: ids }, studentId: { $in: studentIds }, sentAt: { $exists: true } }).toArray() : [],
    ]);
  const tutors = await schools.collection("tutors").find({ id: { $in: batches.map(batch => batch.tutorId) } }, { projection: { photo: 0 } }).toArray();
  const studentsById = new Map(students.map(row => [row.id, row]));
  const coursesById = new Map(catalog.map(row => [row.id, row]));
  const batchesById = new Map(batches.map(row => [row.id, row]));
  const tutorsById = new Map(tutors.map(row => [row.id, row]));
  const progressByTerm = group(progress, row => row.enrollmentId);
  const workByTerm = group(work, row => row.termId);
  const certByTerm = group(certificates, row => row.enrollmentId);
  const draftsByTerm = new Map(drafts.map(row => [row._id, row]));
  const held = group(classes, row => pair(row.batchId, row.courseId));
  const present = group(presence, row => pair(row.studentId, row.batchId));
  const sent = group(messages, row => pair(row.student, row.id));
  const reminded = group(reminders, row => pair(row.studentId, row.enrollmentId));

  const rows: CertificationRow[] = terms.flatMap(term => {
    const student = studentsById.get(term.studentId);
    if (!student || !term.courseId) return [];
    const sameTerm = (row: Document) => row.studentId === term.studentId && row.courseId === term.courseId;
    const current = progressByTerm.get(term.id)?.find(sameTerm);
    const course = coursesById.get(term.courseId);
    const batch = batchesById.get(term.cohortBatchId);
    const tutor = tutorsById.get(batch?.tutorId);
    const modules = completionModules(course, current);
    const portfolio = portfolioResult(term.courseId, (workByTerm.get(term.id) || [])
      .filter(row => sameTerm(row) && row.batchId === term.cohortBatchId));
    const enrolled = +new Date(term.enrolledAt);
    const sessions = new Set((held.get(pair(term.cohortBatchId, term.courseId)) || [])
      .filter(row => Number.isFinite(enrolled) && +new Date(row.endsAt) >= enrolled).map(row => row.id));
    const attended = new Set((present.get(pair(term.studentId, term.cohortBatchId)) || [])
      .filter(row => row.courseId === term.courseId && sessions.has(row.classId)).map(row => row.classId)).size;
    const attendance = { percent: sessions.size ? Math.round(attended * 100 / sessions.size) : null,
      minimum, passed: sessions.size > 0 && attended * 100 >= sessions.size * minimum };
    const exempt = ["ADMIN_ASSIGNMENT", "PILOT_GRANT"].includes(term.accessSource);
    const settled = term.paymentPlan === "FULL" || term.paymentPlan === "INSTALLMENTS" && term.installment2Paid === true ||
      term.paymentPlan === "SUBSCRIPTION" && Boolean(date(term.subscriptionAccessUntil));
    const fees = { passed: ["ENROLLED", "COMPLETED"].includes(term.status) && (exempt || settled),
      label: exempt ? "No course fee due" : settled ? (term.paymentPlan === "SUBSCRIPTION" ? "Subscription covered" : "Paid in full") : "Payment incomplete" };
    const stored = certByTerm.get(term.id)?.find(sameTerm);
    const draft = draftsByTerm.get(term.id);
    const checks = Boolean(course) && modules.passed && attendance.passed && fees.passed && !paused({ pause: term.pause });
    const certificate = stored && date(stored.issuedAt) ? {
      id: stored.id, title: stored.title || title, showOnProfile: stored.showOnProfile !== false,
      issuedBy: stored.issuedByName || stored.issuedBy, issuedAt: date(stored.issuedAt)!,
      revokedAt: date(stored.revokedAt),
    } : undefined;
    const status = stored?.status === "REVOKED" || stored?.revokedAt ? "Revoked" : stored?.status === "ISSUED" ? "Issued"
      : checks && portfolio.state === "Approved" ? "Ready to issue"
      : modules.passed && ["Under review", "Revision requested"].includes(portfolio.state) ? "Waiting for teacher"
      : "In progress";
    const activity = [
      { label: "Portfolio submitted", at: portfolio.submittedAt },
      { label: "Tutor review published", at: portfolio.reviewedAt },
      { label: "Certificate issued", at: certificate?.issuedAt },
      { label: "Certificate revoked", at: certificate?.revokedAt },
      ...(sent.get(pair(student.id, term.id)) || []).map(row => ({ label: "Certificate emailed to parent", at: date(row.sentAt) })),
      ...(reminded.get(pair(student.id, term.id)) || []).map(row => ({ label: "Tutor reminder delivered", at: date(row.sentAt) })),
    ].flatMap(event => event.at ? [{ ...event, at: event.at }] : []).sort((a, b) => b.at.localeCompare(a.at));
    return [{ id: term.id, studentId: student.id, name: student.fullName, grade: student.currentGrade, courseId: term.courseId,
      course: course?.title || term.courseId, batch: batch?.batchCode, tutor: tutor?.fullName, enrolledAt: date(term.enrolledAt),
      modules, portfolio, attendance, fees, certificate, status, activity,
      draft: draft && draft.studentId === student.id && draft.courseId === term.courseId
        ? { title: draft.title, showOnProfile: draft.showOnProfile } : undefined }];
  });
  return { rows, courses: catalog.map(row => ({ id: String(row.id), title: String(row.title || row.id) })) };
}

export async function certificationDetail(db: Db, schools: Db, studentId: string, id: string) {
  const { rows: [row] } = await loadRows(db, schools, { id, studentId });
  if (!row) throw new DashboardError(404, "Certification record unavailable.");
  return row;
}

export async function certificationDirectory(db: Db, schools: Db, params: URLSearchParams): Promise<CertificationDirectory> {
  const term = (params.get("q") || "").trim().slice(0, 160).toLowerCase();
  const course = params.get("course");
  const status = params.get("status") || "Ready to issue";
  const page = Math.max(0, Number.parseInt(params.get("page") || "0", 10) || 0);
  const counts = Object.fromEntries(certificationStatuses.map(value => [value, 0])) as CertificationDirectory["counts"];
  const month = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", timeZone: "Asia/Kolkata" });
  const currentMonth = month.format(new Date());
  const catalog = new Map<string, string>();
  const filtered: CertificationRow[] = [];
  let issuedThisMonth = 0;
  let total = 0;
  const chunk: Document[] = [];
  async function consume() {
    const { rows, courses } = await loadRows(db, schools, undefined, chunk);
    chunk.length = 0;
    for (const c of courses) catalog.set(c.id, c.title);
    for (const row of rows) {
      if (row.status === "Issued" && row.certificate && month.format(new Date(row.certificate.issuedAt)) === currentMonth)
        issuedThisMonth++;
      if (course && row.courseId !== course) continue;
      if (term && ![row.name, row.studentId, row.course, row.certificate?.id].some(value => value?.toLowerCase().includes(term))) continue;
      counts[row.status]++;
      if (row.status !== status) continue;
      total++;
      filtered.push(row);
    }
    filtered.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    if (filtered.length > (page + 1) * 8) filtered.length = (page + 1) * 8;
  }
  for await (const term of db.collection("enrollments").find({ courseId: { $type: "string" } }).batchSize(200)) {
    chunk.push(term);
    if (chunk.length === 200) await consume();
  }
  if (chunk.length) await consume();
  const courses = Array.from(catalog, ([id, title]) => ({ id, title })).sort((a,b) => a.title.localeCompare(b.title));
  return { rows: filtered.slice(page * 8), counts, issuedThisMonth, total, courses };
}

type Stored = CertificateDetails & {
  _id: string; id: string; studentId: string; courseId: string; enrollmentId: string;
  issuedAt: Date; issuedBy: string; issuedByName?: string; status: string; revokedAt?: Date | null; revokedBy?: string;
};

export async function issueCertificate(db: Db, schools: Db, actor: string, studentId: string, id: string, details?: CertificateDetails) {
  const row = await certificationDetail(db, schools, studentId, id);
  if (row.status !== "Ready to issue") throw new DashboardError(409, "All completion checks must pass before a certificate can be issued.");
  const [issuer, policy] = await Promise.all([
    db.collection("users").findOne({ id: actor }, { projection: { fullName: 1, adminRole: 1 } }),
    db.collection<{ _id: RuleSection; values: RuleValues }>("admin_platform_rules").findOne({ _id: "commerce" }),
  ]);
  if (issuer?.adminRole && issuer.adminRole !== (policy?.values.signOff ?? ruleDefaults("commerce").signOff))
    throw new DashboardError(403, "The configured certificate sign-off role is required.");
  const record = {
    id: "CERT-" + randomUUID().toUpperCase(), studentId, courseId: row.courseId, enrollmentId: id,
    status: "ISSUED", issuedAt: new Date(), issuedBy: actor, issuedByName: issuer?.fullName,
    ...(details || row.draft || { title, showOnProfile: true }),
  };
  const result = await db.collection<Stored>("certificates").updateOne({ _id: id }, { $setOnInsert: record }, { upsert: true });
  if (!result.upsertedCount) throw new DashboardError(409, "Certificate already recorded.");
  return { message: "Certificate issued." };
}

const key = z.string().trim().min(1).max(180);
export const certificationAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("issue"), studentId: key, id: key, title: key, showOnProfile: z.boolean() }),
  z.object({ action: z.literal("draft"), studentId: key, id: key, title: key, showOnProfile: z.boolean() }),
  z.object({ action: z.literal("revoke"), studentId: key, id: key }),
  z.object({ action: z.literal("remind"), studentId: key, id: key }),
]);

export async function actOnCertification(db: Db, schools: Db, actor: string, body: unknown) {
  const input = certificationAction.parse(body);
  const { studentId, id } = input;
  if (input.action === "issue") return issueCertificate(db, schools, actor, studentId, id, {
    title: input.title, showOnProfile: input.showOnProfile,
  });
  const row = await certificationDetail(db, schools, studentId, id);
  if (input.action === "draft") {
    if (["Issued", "Revoked"].includes(row.status)) throw new DashboardError(409, "A certificate is already recorded.");
    await db.collection<{ _id: string }>("certificate_drafts").updateOne({ _id: id }, { $set: {
      studentId, courseId: row.courseId, title: input.title, showOnProfile: input.showOnProfile, updatedBy: actor, updatedAt: new Date(),
    } }, { upsert: true });
    return { message: "Draft saved." };
  }
  if (input.action === "revoke") {
    const result = await db.collection<Stored>("certificates").updateOne(
      { id: row.certificate?.id || "", studentId, enrollmentId: id, courseId: row.courseId, status: "ISSUED", revokedAt: null },
      { $set: { status: "REVOKED", revokedAt: new Date(), revokedBy: actor } },
    );
    if (!result.modifiedCount) throw new DashboardError(409, "The certificate is no longer issued.");
    return { message: "Certificate revoked." };
  }
  if (row.status !== "Waiting for teacher" || row.portfolio.state !== "Under review")
    throw new DashboardError(409, "There is no portfolio awaiting tutor review.");
  const enrollment = await db.collection("enrollments").findOne({ id, studentId, courseId: row.courseId });
  const group = await schools.collection("batches").findOne({ id: enrollment?.cohortBatchId });
  const tutor = await schools.collection("tutors").findOne({ id: group?.tutorId, status: "ACTIVE" });
  const user = tutor?.userId ? await db.collection("users").findOne({ id: tutor.userId, role: "TUTOR", isEmailVerified: true }) : null;
  if (!user?.email) throw new DashboardError(409, "The assigned tutor has no verified email.");
  const reminders = db.collection<{ _id: string; requestedAt?: Date; sentAt?: Date }>("certificate_teacher_reminders");
  const now = new Date();
  await reminders.updateOne({ _id: id }, { $setOnInsert: { enrollmentId: id, studentId } }, { upsert: true });
  const claimed = await reminders.updateOne({ _id: id, $or: [
    { requestedAt: { $exists: false } }, { requestedAt: { $lt: new Date(+now - 60 * 60 * 1000) } },
  ] }, { $set: { requestedAt: now, requestedBy: actor } });
  if (!claimed.modifiedCount) throw new DashboardError(409, "A reminder was recently requested.");
  const result = await notificationDispatcher.sendEmail({ to: user.email, subject: "Thinkova portfolio review reminder",
    text: "A portfolio is awaiting your review. Open Tutor → Portfolio reviews to see the submission.", html: "<p>A portfolio is awaiting your review. Open the Tutor dashboard and select Portfolio reviews.</p>" });
  if (result.status !== "SENT" || result.metadata?.deliveredLive !== true)
    throw new DashboardError(409, "Reminder delivery could not be confirmed.");
  await reminders.updateOne({ _id: id }, { $set: { sentAt: now } });
  return { message: "Tutor reminder sent." };
}
