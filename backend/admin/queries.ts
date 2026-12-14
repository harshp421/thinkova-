import { z } from "zod";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import { database, DashboardError } from "./access";

// Only return fields used by the panel. In particular, omit meeting links, user credentials and payment URLs.
const resources = {
  schools: ["schools", "schools", "id schoolUid officialName city state board labCapacity partnerCommissionPct status createdAt"],
  tutors: ["schools", "tutors", "id userId fullName email phone backgroundVerified status createdAt"],
  batches: ["schools", "batches", "id schoolId tutorId batchCode gradeLevels dayOfWeek startTime endTime startDate maxCapacity confirmedStudentsCount status"],
  assignments: ["schools", "batch_course_assignments", "id batchId courseId status"],
  courses: ["schools", "courses", "id title summary trackId minGrade maxGrade price priceFormatted twoPartsPriceFormatted firstPartFormatted secondPartFormatted status"],
  tracks: ["schools", "tracks", "id name status"],
  requests: ["schools", "admin_requests", "id tutorId kind status startDate endDate reason course createdAt reviewedAt reviewedBy decisionNote"],
  audit: ["schools", "audit_events", "id actorUserId action targetId occurredAt revision"],
  students: ["commerce", "students", "id fullName currentGrade schoolUid section"],
  enrollments: ["commerce", "enrollments", "id cohortBatchId courseId studentId status enrolledAt paymentPlan installmentBalanceInPaise installment2Paid"],
  progress: ["commerce", "course_progress", "id studentId courseId enrollmentId currentWeek totalWeeks completedMinutes completionPercentage lastActiveAt status"],
  assessments: ["commerce", "assessments", "id courseId cohortBatchId studentId levelNumber attendance tutorScore tutorFeedback createdAt"],
  orders: ["commerce", "orders", "id enrollmentId orderType amountInPaise status createdAt expiresAt"],
  payments: ["commerce", "payments", "id orderId gateway gatewayPaymentId amountInPaise paidAt status"],
  refunds: ["commerce", "refunds", "id paymentId enrollmentId gatewayRefundId amountInPaise reason status initiatedAt completedAt"],
  notifications: ["commerce", "notifications", "id channel transport templateName status sentAt"],
  classes: ["dashboard", "class_sessions", "id title tutorId courseId batchId startsAt endsAt status weekNumber revision"],
  attendance: ["dashboard", "class_attendance", "classId studentId tutorId batchId courseId linkOpenedAt status markedAt markedBy"],
  "recording-events": ["dashboard", "class_recording_events", "eventId classId actorUserId kind createdAt reportedAt attempts durationSeconds sizeBytes"],
  "tutor-activity": ["dashboard", "tutor_activity", "tutorId day"],
} as const;

const paging = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
}).catchall(z.string().trim().min(1).max(128));

export async function listResource(name: string, params: URLSearchParams, owner?: string) {
  const resource = name === "installments" ? "enrollments" : name;
  if (!Object.hasOwn(resources, resource)) throw new DashboardError(404, "Unknown dashboard module.");
  const [domain, collection, columns] = resources[resource as keyof typeof resources];
  const fields = columns.split(" ");
  const { limit, offset, ...filter } = paging.parse(Object.fromEntries(params));
  for (const key of Object.keys(filter)) {
    if (!fields.includes(key) || !/^(id|status|kind|channel|paymentPlan|[a-zA-Z]+Id)$/.test(key)) {
      throw new DashboardError(400, "Unsupported filter.");
    }
  }
  if (owner) filter.tutorId = owner;
  const projection = Object.fromEntries(fields.map(field => [field, 1]));
  return database(domain === "dashboard" ? "schools" : domain).withDatabase(async db => {
    const source = domain === "dashboard" ? tutorDashboardDb(db) : db;
    const query = name === "installments" ? { ...filter, ...pending } : filter;
    const items = await source.collection(collection).find(query, { projection: { ...projection, _id: 0 } })
      .sort({ _id: -1 }).skip(offset).limit(limit + 1).toArray();
    return { items: items.slice(0, limit), nextOffset: items.length > limit ? offset + limit : null };
  });
}

const pending = { status: "ENROLLED", paymentPlan: "INSTALLMENTS", installment2Paid: { $ne: true } };

export async function finance() {
  return database("commerce").withDatabase(async db => {
    const totals = async (name: string, match: object, amount: string) => {
      const [row] = await db.collection(name).aggregate([
        { $match: match }, { $group: { _id: null, count: { $sum: 1 }, paise: { $sum: "$" + amount },
          missingAmounts: { $sum: { $cond: [{ $isNumber: "$" + amount }, 0, 1] } } } },
        { $project: { _id: 0 } },
      ]).toArray();
      return row ?? { count: 0, paise: 0, missingAmounts: 0 };
    };
    const [gross, refunded, pendingRefunds, installmentsDue, awaitingPayment] = await Promise.all([
      totals("payments", { status: { $in: ["SUCCESS", "REFUNDED"] } }, "amountInPaise"),
      totals("refunds", { status: "COMPLETED" }, "amountInPaise"),
      totals("refunds", { status: { $in: ["PROCESSING", "INITIATED"] } }, "amountInPaise"),
      totals("enrollments", pending, "installmentBalanceInPaise"),
      totals("orders", { status: "AWAITING_PAYMENT", expiresAt: { $gt: new Date() } }, "amountInPaise"),
    ]);
    return { currency: "INR", gross, refunded, pendingRefunds, installmentsDue, awaitingPayment,
      netCollectedPaise: gross.paise - refunded.paise };
  });
}

export async function overview() {
  const [schools, commerce] = await Promise.all([
    database("schools").withDatabase(async db => {
      const [activeSchools, activeTutors, activeCourses, pendingRequests, scheduledClasses] = await Promise.all([
        db.collection("schools").countDocuments({ status: "ACTIVE" }),
        db.collection("tutors").countDocuments({ status: "ACTIVE" }),
        db.collection("courses").countDocuments({ status: "ACTIVE" }),
        db.collection("admin_requests").countDocuments({ status: "PENDING" }),
        tutorDashboardDb(db).collection("class_sessions").countDocuments({ status: "SCHEDULED", endsAt: { $gt: new Date() } }),
      ]);
      return { activeSchools, activeTutors, activeCourses, pendingRequests, scheduledClasses };
    }),
    database("commerce").withDatabase(async db => {
      const [students, enrolled, installmentsDue, completedCourses] = await Promise.all([
        db.collection("students").countDocuments(),
        db.collection("enrollments").countDocuments({ status: "ENROLLED" }),
        db.collection("enrollments").countDocuments(pending),
        db.collection("course_progress").countDocuments({ status: "COMPLETED" }),
      ]);
      return { students, enrolled, installmentsDue, completedCourses };
    }),
  ]);
  return { ...schools, ...commerce };
}

export async function dashboardData(name: string, params: URLSearchParams) {
  if (name === "dashboard" || name === "overview") return overview();
  if (name === "finance") return finance();
  if (name === "cron-logs") {
    const { getScheduler } = await import("@backend/cron/scheduler");
    const { defaultMetrics } = await import("@backend/monitoring/metrics");
    const scheduler = getScheduler();
    const jobs = scheduler.getAllJobs().map(({ id, name }) => ({
      id, name, status: scheduler.getJobStatus(id),
      runs: defaultMetrics.getJobLogs(id).slice(0, 10).map(({ startedAt, durationMs, status, recordsProcessed }) =>
        ({ startedAt, durationMs, status, recordsProcessed })),
    }));
    const health = scheduler.getHealth();
    return { health: { status: health.status, totalExecutions: health.totalExecutions,
      overallSuccessRate: health.overallSuccessRate, uptimeSeconds: health.uptimeSeconds },
      jobs, deliveries: await listResource("notifications", params) };
  }
  return listResource(name, params);
}
