import {activeSeat} from "@backend/lib/enrolment-access";
import type { NextRequest } from "next/server";
import { dashboardRequest, database } from "@backend/admin/access";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import { generatedSchoolIds } from "@backend/lib/school-identity";
import { paymentHomeTotals, readPaymentHomeTotals } from "@backend/admin/payments";
import { closeEndedClasses } from "@backend/lib/class-completion";
import { adminSupportOverview } from "@backend/lib/support";

const day = 86400000;
const ist = 330 * 60000;
const fields = (names: string) => ({ _id: 0, ...Object.fromEntries(names.split(" ").map((x) => [x, 1])) });

export function GET(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", async (actor) =>
    database("commerce").withDatabase(async (commerce) =>
      database("schools").withDatabase(async (schools) => {
        const q = req.nextUrl.searchParams.get("q")?.trim().slice(0, 64);
        if (q) {
          const match = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
          const groups = await Promise.all([
            commerce
              .collection("students")
              .find({ fullName: match }, { projection: fields("id fullName") })
              .limit(6)
              .toArray(),
            schools
              .collection("tutors")
              .find({ fullName: match }, { projection: fields("id fullName") })
              .limit(6)
              .toArray(),
            schools
              .collection("batches")
              .find({ batchCode: match }, { projection: fields("id batchCode") })
              .limit(6)
              .toArray(),
            commerce
              .collection("orders")
              .find({ id: match }, { projection: fields("id status") })
              .limit(6)
              .toArray(),
          ]);
          return {
            results: groups.flatMap((rows, i) =>
              rows.map((r) => ({
                id: r.id,
                label: r.fullName || r.batchCode || r.id,
                module: ["students", "tutors", "batches", "orders"][i],
              })),
            ),
          };
        }
        const now = new Date();
        const local = new Date(+now + ist);
        const start = new Date(Math.floor(+local / day) * day - ist);
        const endOfDay = new Date(+start + day);
        const sessions = tutorDashboardDb(schools).collection("class_sessions");
        const sidebarOnly = req.nextUrl.searchParams.get("sidebar") === "1";

        if (sidebarOnly) {
          const [draftIds, user, refundsDue] = await Promise.all([
            schools.collection("batches").distinct("id", { status: "DRAFT" }),
            commerce.collection("users").findOne({ id: actor }, { projection: fields("fullName username") }),
            commerce.collection("learner_refund_requests").countDocuments({ status: "PENDING_APPROVAL" }),
          ]);
          const today = {
            batchId: { $nin: draftIds },
            status: { $in: ["SCHEDULED", "ONGOING", "LIVE", "COMPLETED"] },
            startsAt: { $gte: start, $lt: endOfDay },
          };
          const [todayCount, live, upcoming, completed] = await Promise.all([
            sessions.countDocuments(today),
            sessions.countDocuments({
              ...today,
              status: { $in: ["ONGOING", "LIVE"] },
              startsAt: { $gte: start, $lte: now },
              endsAt: { $gt: now },
            }),
            sessions.countDocuments({
              ...today,
              status: "SCHEDULED",
              startsAt: { $gt: now, $lt: endOfDay },
            }),
            sessions.countDocuments({ ...today, status: "COMPLETED" }),
          ]);
          return {
            name: user?.fullName || user?.username || "Admin",
            todayCount,
            live,
            upcoming,
            completed,
            alerts: { ordersDue: 0, refundsDue, batchesDue: 0 },
          };
        }

        const [draftIds, hiddenSchoolIds] = await Promise.all([
          schools.collection("batches").distinct("id", { status: "DRAFT" }),
          generatedSchoolIds(schools),
        ]);
        const published = { batchId: { $nin: draftIds } };
        const today = {
          ...published,
          status: { $in: ["SCHEDULED", "ONGOING", "LIVE", "COMPLETED"] },
          startsAt: { $gte: start, $lt: endOfDay },
        };
        const enrollments = commerce.collection("enrollments");
        const unassigned = {
          status: { $in: ["RUNNING", "UPCOMING"] },
          tutorId: { $in: [null, ""] },
          schoolId: { $nin: hiddenSchoolIds },
        };
        const sessionSummary = closeEndedClasses(schools, { ...published, startsAt: today.startsAt }, now).then(() =>
          Promise.all([
            sessions.countDocuments(today),
            sessions.countDocuments({
              ...today,
              status: { $in: ["ONGOING", "LIVE"] },
              startsAt: { $gte: start, $lte: now },
              endsAt: { $gt: now },
            }),
            sessions.countDocuments({
              ...today,
              status: "SCHEDULED",
              startsAt: { $gt: now, $lt: endOfDay },
            }),
            sessions.countDocuments({ ...today, status: "COMPLETED" }),
            sessions
              .find(
                {
                  ...published,
                  status: { $in: ["SCHEDULED", "ONGOING", "LIVE"] },
                  endsAt: { $gt: now },
                  startsAt: { $lt: new Date(+start + 7 * day) },
                },
                { projection: fields("id title tutorId courseId batchId startsAt endsAt") },
              )
              .sort({ startsAt: 1 })
              .limit(3)
              .toArray(),
          ]),
        );
        const [
          user,
          paymentTotals,
          active,
          recent,
          [todayCount, live, upcoming, completed, classes],
          rows,
          batchesDue,
          lowFeedback,
          recordings,
          support,
        ] = await Promise.all([
          commerce.collection("users").findOne({ id: actor }, { projection: fields("fullName username") }),
          process.env.NODE_ENV === "production" ? readPaymentHomeTotals(commerce) : paymentHomeTotals(),
          enrollments
            .aggregate([
              { $match: { status: "ENROLLED", ...activeSeat() } },
              { $group: { _id: "$studentId" } },
              { $count: "count" },
            ])
            .next(),
          enrollments.countDocuments({
            status: "ENROLLED",
            enrolledAt: { $gte: new Date(+now - 30 * day), $lte: now },
          }),
          sessionSummary,
          enrollments
            .aggregate([
              { $sort: { enrolledAt: -1 } },
              { $limit: 3 },
              { $lookup: { from: "students", localField: "studentId", foreignField: "id", as: "student" } },
              {
                $lookup: {
                  from: "orders",
                  localField: "id",
                  foreignField: "enrollmentId",
                  as: "orders",
                  pipeline: [{ $sort: { createdAt: -1 } }, { $limit: 1 }],
                },
              },
              {
                $project: {
                  ...fields(
                    "id studentId courseId cohortBatchId status enrolledAt installmentBalanceInPaise installment2Paid",
                  ),
                  name: { $first: "$student.fullName" },
                  amount: { $first: "$orders.amountInPaise" },
                },
              },
            ])
            .toArray(),
          schools.collection("batches").countDocuments(unassigned),
          tutorDashboardDb(schools).collection("class_feedback").countDocuments({ reviewedAt: { $exists: false }, rating: { $lte: 3 } }),
          schools.collection("video_uploads").countDocuments({ status: "PENDING_REVIEW", approvalRequired: true }),
          adminSupportOverview(),
        ]);
        const [courses, batches, tutors, classSeats] = await Promise.all([
          schools
            .collection("courses")
            .find(
              { id: { $in: [...rows, ...classes].map((r) => r.courseId) } },
              { projection: fields("id title") },
            )
            .toArray(),
          schools
            .collection("batches")
            .find(
              { id: { $in: rows.map((r) => r.cohortBatchId).concat(classes.map((r) => r.batchId)) } },
              { projection: fields("id batchCode confirmedStudentsCount") },
            )
            .toArray(),
          schools
            .collection("tutors")
            .find({ id: { $in: classes.map((r) => r.tutorId) } }, { projection: fields("id fullName") })
            .toArray(),
          enrollments.aggregate([
            {$match:{cohortBatchId:{$in:classes.map(row=>row.batchId)},status:"ENROLLED",...activeSeat()}},
            {$group:{_id:"$cohortBatchId",count:{$sum:1}}},
          ]).toArray(),
        ]);
        const course = (id: string) => courses.find((c) => c.id === id)?.title || id;
        const batch = (id: string) => batches.find((b) => b.id === id);
        return {
          name: user?.fullName || user?.username || "Admin",
          revenue: paymentTotals?.collected ?? null,
          paymentSummaryAsOf: paymentTotals && "asOf" in paymentTotals ? paymentTotals.asOf : null,
          active: active?.count ?? 0,
          recent,
          todayCount,
          live,
          upcoming,
          completed,
          alerts: { ordersDue: paymentTotals?.failed ?? 0, refundsDue: paymentTotals?.awaiting ?? 0, batchesDue, lowFeedback, recordings },
          support,
          enrollments: rows.map((r) => ({
            ...r,
            course: course(r.courseId),
            batch: batch(r.cohortBatchId)?.batchCode,
          })),
          classes: classes.map((r) => ({
            ...r,
            course: course(r.courseId),
            tutor: tutors.find((t) => t.id === r.tutorId)?.fullName,
            students: classSeats.find(row=>row._id===r.batchId)?.count ?? 0,
          })),
        };
      }),
    ),
  );
}
