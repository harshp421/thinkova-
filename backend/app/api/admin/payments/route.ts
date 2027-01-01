import type { NextRequest } from "next/server";
import { dashboardRequest, readBody, database } from "@backend/admin/access";
import { paymentDirectory, paymentAction } from "@backend/admin/payments";
import { profile } from "@backend/admin/learners";
import { invalidatePaymentPages } from "@backend/admin/payment-pages";

export const dynamic = "force-dynamic";
export function GET(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", async (actor) => {
    const student = req.nextUrl.searchParams.get("student");
    if (student)
      return database("commerce").withDatabase((db) =>
        database("schools").withDatabase(async (schools) => {
          const { result } = await profile(db, schools, student);
          const history = await db
            .collection("learner_messages")
            .find(
              { student, kind: { $in: ["receipt", "receiptDownload", "reminder"] } },
              { projection: { id: 1, kind: 1, channel: 1, status: 1, createdAt: 1, sentAt: 1 } },
            )
            .sort({ createdAt: -1 })
            .limit(100)
            .toArray();
          const drafts = await db
            .collection("payment_reminder_queue")
            .find({ actor, status: "DRAFT", "input.items.studentId": student })
            .sort({ at: -1 })
            .limit(10)
            .toArray();
          const scheduled = await db.collection("payment_reminder_queue").find({
            status: { $in: ["SCHEDULED", "SENDING", "NEEDS_REVIEW"] }, "input.items.studentId": student,
          }, { projection: { status: 1, runAt: 1, finishedAt: 1, "input.items.studentId": 1, "input.items.id": 1 } })
            .sort({ runAt: -1 }).limit(25).toArray();
          return {
            profile: result,
            history: [...history, ...scheduled.flatMap((job) => job.input.items.filter((item: { studentId: string }) => item.studentId === student)
              .map((item: { id: string }) => ({ id: item.id, kind: "reminder", channel: "Scheduled reminder", status: job.status.replaceAll("_", " ").toLowerCase(), createdAt: job.finishedAt || job.runAt })))],
            drafts: drafts.map((row) => ({ id: row._id, input: row.input })),
          };
        }),
      );
    return paymentDirectory(actor, false, req.nextUrl.searchParams);
  });
}
export function POST(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", async (actor) => {
    const result = await paymentAction(actor, await readBody(req));
    await database("commerce").withDatabase(invalidatePaymentPages)
      .catch(() => console.warn("Payment page refresh deferred until cache expiry"));
    return result;
  });
}
