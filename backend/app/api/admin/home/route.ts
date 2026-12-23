import {activeSeat} from "@backend/lib/enrolment-access";
import type { NextRequest } from "next/server";
import { dashboardRequest, database } from "@backend/admin/access";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import { generatedSchoolIds } from "@backend/lib/school-identity";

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
        const month = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - ist);
        const sessions = tutorDashboardDb(schools).collection("class_sessions");
        const draftIds = await schools.collection("batches").distinct("id", {status:"DRAFT"});
        const published = {batchId:{$nin:draftIds}};
        const today = {
          ...published,
          status: { $in: ["SCHEDULED", "ONGOING", "LIVE", "COMPLETED"] },
          startsAt: { $gte: start, $lt: new Date(+start + day) },
        };
        const enrollments = commerce.collection("enrollments");
        const unassigned = {
          status: { $in: ["RUNNING", "UPCOMING"] },
          tutorId: { $in: [null, ""] },
          schoolId: { $nin: await generatedSchoolIds(schools) },
        };
        const failed = { status: "FAILED", createdAt: { $gte: new Date(+now - 7 * day) } };
        const refunds = { status: { $in: ["INITIATED", "PROCESSING"] } };
        const [
          user,
          gross,
          active,
          recent,
          todayCount,
          live,
          upcoming,
          classes,
          rows,
          ordersDue,
          refundsDue,
          batchesDue,
        ] = await Promise.all([
          commerce.collection("users").findOne({ id: actor }, { projection: fields("fullName username") }),
          commerce
            .collection("payments")
            .aggregate([
              { $match: { status: { $in: ["SUCCESS", "REFUNDED"] }, paidAt: { $gte: month, $lte: now } } },
              { $group: { _id: null, total: { $sum: "$amountInPaise" } } },
            ])
            .next(),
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
            startsAt: { $gt: now, $lt: new Date(+start + day) },
          }),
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
          commerce.collection("orders").countDocuments(failed),
          Promise.all([commerce.collection("refunds").countDocuments(refunds),commerce.collection("learner_refund_requests").countDocuments({status:"PENDING_APPROVAL"})]).then(([open,pending])=>open+pending),
          schools.collection("batches").countDocuments(unassigned),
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
          revenue: gross?.total ?? 0,
          active: active?.count ?? 0,
          recent,
          todayCount,
          live,
          upcoming,
          alerts: { ordersDue, refundsDue, batchesDue },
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
