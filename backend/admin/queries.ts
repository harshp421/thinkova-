import { adminDashboardDb } from "@backend/database/admin-dashboard";
import { enrollmentOverview } from "./enrollment-overview";
import { generatedSchoolIds, visibleSchool } from "@backend/lib/school-identity";
import { globalCronEngine as scheduler } from "@backend/cron/engine";
import { jobCatalog } from "@backend/cron/catalog";
import { readRunHistory, summarizeRun } from "@backend/monitoring/job-history";
import { defaultMetrics } from "@backend/monitoring/metrics";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import { database, DashboardError } from "./access";

// Only return fields used by the panel. In particular, omit meeting links, user credentials and payment URLs.
const resources = {
  "school-leads": ["schools", "school_leads", "id schoolName city name role phone email status schoolId delivery attempts createdAt"],
  "school-code-reviews": ["schools", "school_code_reviews", "id schoolUid status createdAt"],
  schools: ["schools", "schools", "id schoolUid officialName city state board labCapacity partnerCommissionPct coordinatorName coordinatorPhone coordinatorEmail status createdAt"],
  tutors: ["schools", "tutors", "id userId fullName email phone backgroundVerified status createdAt invitePending availability"],
  batches: ["schools", "batches", "id schoolId tutorId batchCode gradeLevels dayOfWeek startTime endTime startDate maxCapacity confirmedStudentsCount status"],
  assignments: ["schools", "batch_course_assignments", "id batchId courseId status"],
  courses: ["schools", "courses", "id title summary trackId minGrade maxGrade price priceFormatted twoPartsPriceFormatted firstPartFormatted secondPartFormatted status"],
  tracks: ["schools", "tracks", "id name status"],
  requests: ["admin", "admin_requests", "id tutorId kind status startDate endDate reason course classId batchId courseId classTitle currentStartsAt requestedDay requestedTime requestedStartsAt requestedEndsAt createdAt reviewedAt reviewedBy decisionNote"],
  workflows: ["admin", "workflow_events", "id actorUserId action targetId occurredAt revision"],
  audit: ["schools", "audit_events", "id actorUserId action targetId occurredAt revision"],
  students: ["commerce", "students", "id fullName currentGrade schoolUid section"],
  enrollments: ["commerce", "enrollments", "id cohortBatchId courseId studentId status enrolledAt paymentPlan installmentBalanceInPaise installment2Paid"],
  progress: ["commerce", "course_progress", "id studentId courseId enrollmentId currentWeek totalWeeks completedMinutes completionPercentage lastActiveAt status"],
  assessments: ["commerce", "assessments", "id courseId cohortBatchId enrollmentId studentId levelNumber attendance tutorScore tutorFeedback createdAt"],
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
  cursor: z.string().min(1).max(1024).optional(),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
}).catchall(z.string().trim().min(1).max(128));

export async function listResource(name: string, params: URLSearchParams, owner?: string) {
  const resource = name === "installments" ? "enrollments" : name;
  if (!Object.hasOwn(resources, resource)) throw new DashboardError(404, "Unknown dashboard module.");
  const [domain, collection, columns] = resources[resource as keyof typeof resources];
  const fields = columns.split(" ");
  const { limit, offset, cursor, ...filter } = paging.parse(Object.fromEntries(params));
  for (const key of Object.keys(filter)) {
    if (!fields.includes(key) || !/^(id|schoolUid|status|action|kind|channel|paymentPlan|[a-zA-Z]+Id)$/.test(key)) {
      throw new DashboardError(400, "Unsupported filter.");
    }
  }
  if (filter.schoolUid) filter.schoolUid = filter.schoolUid.toUpperCase();
  if (owner) filter.tutorId = owner;
  const projection = Object.fromEntries(fields.map(field => [field, 1]));
  return database(domain === "commerce" ? "commerce" : "schools").withDatabase(async db => {
    const source = domain === "dashboard" ? tutorDashboardDb(db) : domain === "admin" ? adminDashboardDb(db) : db;
    const query = name === "installments" ? { ...filter, ...pending } : name === "schools"
      ? { ...filter, ...visibleSchool } : name === "batches"
        ? { $and: [filter, { schoolId: { $nin: await generatedSchoolIds(db) } }] } : filter;
    const rows = source.collection<{ _id: string | ObjectId }>(collection);
    let boundary = {};
    if (cursor) {
      if (offset) throw new DashboardError(400, "Use cursor or offset.");
      const [kind, value] = [cursor.slice(0, 2), cursor.slice(2)];
      if (kind === "o:" && /^[a-f0-9]{24}$/.test(value)) {
        // Mongo sorts ObjectIds above strings, but $lt alone only compares like types.
        boundary = { $or: [{ _id: { $lt: new ObjectId(value) } }, { _id: { $type: "string" as const } }] };
      } else if (kind === "s:" && value) boundary = { _id: { $lt: value } };
      else throw new DashboardError(400, "Invalid page cursor.");
    }
    const items = await rows.find({ ...query, ...boundary }, { projection: { ...projection, _id: 1 } })
      .sort({ _id: -1 }).skip(offset).limit(limit + 1).toArray();
    const last = items[limit - 1]?._id;
    const more = items.length > limit;
    return { items: items.slice(0, limit).map(({ _id, ...item }) => item),
      nextCursor: more ? (typeof last === "string" ? "s:" : "o:") + last : null,
      nextOffset: more && !cursor ? offset + limit : null };
  });
}

const pending = { status: "ENROLLED", paymentPlan: "INSTALLMENTS", installment2Paid: { $ne: true } };

// Only aggregate results are shared. Authentication and row-level queries never enter this cache.
type Entry = { version: string; until: number; value: Promise<unknown> };
const snapshots = new WeakMap<object, Map<string, Entry>>();
export function invalidateOverview() { snapshots.get(database("schools"))?.delete("overview"); }

function snapshot<T>(driver: object, key: string, version: string, read: () => Promise<T>): Promise<T> {
  const cache = snapshots.get(driver) ?? new Map<string, Entry>();
  snapshots.set(driver, cache);
  const old = cache.get(key);
  if (old && old.version === version && old.until > Date.now()) return old.value as Promise<T>;
  const value = read();
  const entry = { value, version, until: Date.now() + 3000 };
  cache.set(key, entry);
  value.catch(() => { if (cache.get(key) === entry) cache.delete(key); });
  return value;
}

export async function finance() {
  const driver = database("commerce");
  return driver.withDatabase(async db => {
    // Refresh only affected sources on local writes. TTL reconciles other processes and order expiry.
    const totals = (name: string, match: object, amount: string, splitRefunds = false) =>
      snapshot(driver, name, String(driver.version(name)), async () => {
        return db.collection(name).aggregate([
          { $match: match },
          { $group: {
            _id: splitRefunds ? { $eq: ["$status", "COMPLETED"] } : null,
            count: { $sum: 1 }, paise: { $sum: "$" + amount },
            missingAmounts: { $sum: { $cond: [{ $isNumber: "$" + amount }, 0, 1] } },
          } },
        ]).toArray();
      });
    const [payments, refunds, enrollments, orders] = await Promise.all([
      totals("payments", { status: { $in: ["SUCCESS", "REFUNDED"] } }, "amountInPaise"),
      totals("refunds", { status: { $in: ["COMPLETED", "PROCESSING", "INITIATED"] } }, "amountInPaise", true),
      totals("enrollments", pending, "installmentBalanceInPaise"),
      totals("orders", { status: "AWAITING_PAYMENT", expiresAt: { $gt: new Date() } }, "amountInPaise"),
    ]);
    const summary = (rows: typeof payments, group: boolean | null = null) => {
      const row = rows.find(item => item._id === group);
      return { count: row?.count ?? 0, paise: row?.paise ?? 0, missingAmounts: row?.missingAmounts ?? 0 };
    };
    const gross = summary(payments), refunded = summary(refunds, true), pendingRefunds = summary(refunds, false);
    const installmentsDue = summary(enrollments), awaitingPayment = summary(orders);
    return { currency: "INR", gross, refunded, pendingRefunds, installmentsDue, awaitingPayment,
      netCollectedPaise: gross.paise - refunded.paise };
  });
}

export function overview() {
  const schools = database("schools");
  const commerce = database("commerce");
  const version = ["students", "enrollments", "course_progress"].map(name => commerce.version(name)).join("/");
  return snapshot(schools, "overview", version, readOverview);
}

async function readOverview() {
  const [schools, commerce] = await Promise.all([
    database("schools").withDatabase(async db => {
      const [activeSchools, activeTutors, activeCourses, pendingRequests, scheduledClasses] = await Promise.all([
        db.collection("schools").countDocuments({ status: "ACTIVE", ...visibleSchool }),
        db.collection("tutors").countDocuments({ status: "ACTIVE" }),
        db.collection("courses").countDocuments({ status: "ACTIVE" }),
        adminDashboardDb(db).collection("admin_requests").countDocuments({ status: "PENDING" }),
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
  if (name === "enrollment-overview") return enrollmentOverview(params);
  if (name === "finance") return finance();
  if (name === "cron-logs") {
    const history = await database("commerce").withDatabase(db => readRunHistory(db, jobCatalog.map(j => j.id)))
      .catch(() => null);
    const jobs = jobCatalog.map(({ id, name }) => {
      const unique = new Map([...history?.get(id) ?? [], ...defaultMetrics.getJobLogs(id)].map(log => [log.id, log]));
      const runs = [...unique.values()].sort((a, b) => +b.startedAt - +a.startedAt).slice(0, 10).map(summarizeRun);
      const status = scheduler.getJobStatus(id);
      return { id, name, status: status === "IDLE" ? runs[0]?.status ?? status : status, runs };
    });
    const health = scheduler.getHealth();
    return { health: { historyAvailable: !!history, status: health.status, totalExecutions: health.totalExecutions,
      overallSuccessRate: health.overallSuccessRate, uptimeSeconds: health.uptimeSeconds },
      jobs, deliveries: await listResource("notifications", params) };
  }
  return listResource(name, params);
}
