import { requestRefund, reviewRefund, refundInput, reviewInput } from "./learner-refunds";
import { claimSeat, pauseCourse, pauseInput, resumeInput, resumeCourse } from "./learner-seats";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Db } from "mongodb";
import { notificationDispatcher } from "@backend/notifications/dispatcher";
import { DashboardError, database } from "./access";
import { profile } from "./learners";
import { learnerDocument } from "./learner-documents";
import { claimPaymentReminder } from "./payment-reminders";

const key = z.string().trim().min(1).max(180);
const input = z.discriminatedUnion("kind", [
  refundInput,
  reviewInput,
  pauseInput,
  resumeInput,
  z.object({
    kind: z.literal("message"),
    student: key,
    id: z.literal(""),
    subject: z
      .string()
      .trim()
      .min(1)
      .max(140)
      .regex(/^[^\r\n]+$/),
    text: z.string().trim().min(1).max(2000),
    channels: z.array(z.enum(["Email", "WhatsApp"])).length(1),
    save: z.boolean(),
  }),
  z.object({
    kind: z.literal("reminder"),
    student: key,
    id: key,
    preview: z.string().max(2048),
    channels: z
      .array(z.enum(["Email", "WhatsApp", "SMS"]))
      .min(1)
      .max(3),
  }),
  z.object({ kind: z.literal("receipt"), student: key, id: key }),
  z.object({ kind: z.literal("certificate"), student: key, id: key }),
  z.object({ kind: z.literal("issue"), student: key, id: key }),
  z.object({
    kind: z.literal("move"),
    student: key,
    id: key,
    batch: key,
    reason: z.string().trim().min(1).max(400),
  }),
]);
const conflict = (message: string): never => {
  throw new DashboardError(409, message);
};

export async function act(db: Db, schools: Db, actor: string, body: unknown) {
  const a = input.parse(body);
  if (a.kind === "refund") return requestRefund(a, actor);
  if (a.kind === "review") return reviewRefund(a, actor);
  const { result: p, parent, es } = await profile(db, schools, a.student);
  if (a.kind === "pause") {
    const c = p.courses.find((c) => c.id === a.id),
      e = es.find((e) => e.id === a.id);
    if (
      !c ||
      !e ||
      e.status !== "ENROLLED" ||
      !["Active", "Upcoming"].includes(c.status) ||
      c.certificate ||
      c.pause
    )
      return conflict("Course is not eligible for a pause.");
    return pauseCourse(a, actor, e, c.name, p.channels.includes("Email") ? parent?.email : undefined);
  }
  if (a.kind === "resume") return resumeCourse(a, actor, schools);
  if (a.kind === "issue") {
    const course = p.courses.find((c) => c.id === a.id),
      en = es.find((e) => e.id === a.id);
    if (!course?.canIssue || !en)
      return conflict("Only completed courses without a certificate are eligible.");
    const issued = await db
      .collection<{
        _id: string;
        id: string;
        studentId: string;
        courseId: string;
        enrollmentId: string;
        status: string;
        issuedAt: Date;
        issuedBy: string;
      }>("certificates")
      .updateOne(
        { _id: en.id },
        {
          $setOnInsert: {
            id: "CERT-" + crypto.randomUUID().toUpperCase(),
            studentId: p.id,
            courseId: en.courseId,
            enrollmentId: en.id,
            status: "ISSUED",
            issuedAt: new Date(),
            issuedBy: actor,
          },
        },
        { upsert: true },
      );
    if (!issued.upsertedCount) return conflict("Certificate already recorded.");
    return { message: "Certificate issued." };
  }
  if (a.kind === "move") {
    const course = p.courses.find((c) => c.id === a.id),
      e = es.find((x) => x.id === a.id);
    if (!course?.moves.some((m) => m.id === a.batch) || !e || e.status !== "ENROLLED" || course.certificate)
      return conflict("Batch unavailable.");
    const target = await schools.collection("batches").findOne({ id: a.batch });
    if (!target || !target.maxCapacity) return conflict("Batch unavailable.");
    const driver = database("commerce");
    await driver.transaction(() =>
      driver.withDatabase(async (tx, session) => {
        await claimSeat(tx, schools, e, a.batch, session);
        const change = await tx.collection("enrollments").updateOne(
          {
            id: e.id,
            studentId: a.student,
            status: "ENROLLED",
            cohortBatchId: e.cohortBatchId,
            courseId: e.courseId,
          },
          { $set: { cohortBatchId: a.batch } },
          { session },
        );
        if (change.modifiedCount !== 1) return conflict("Enrolment changed. Refresh and retry.");
        await tx.collection("learner_batch_moves").insertOne(
          {
            actor,
            studentId: a.student,
            enrollmentId: e.id,
            reason: a.reason,
            from: e.cohortBatchId,
            to: a.batch,
            at: new Date(),
          },
          { session },
        );
      }),
    );
    return { message: "Batch changed." };
  }
  const channels = "channels" in a ? [...new Set(a.channels)] : ["Email"];
  if (!parent || channels.some((ch) => !p.channels.includes(ch)))
    return conflict("Parent contact or delivery channel unavailable.");
  let subject: string, text: string, pdf;
  if (a.kind === "message") {
    subject = a.subject;
    text = a.text;
  } else if (a.kind === "reminder") {
    const due = p.entries.find((e) => e.id === a.id && ["Due", "Pending"].includes(e.status));
    if (!due?.preview || due.preview !== a.preview)
      return conflict("Payment details changed. Refresh before sending.");
    subject = "Thinkova payment reminder";
    text = due.preview;
  } else {
    pdf = await learnerDocument(p, a.kind, a.id);
    subject = pdf.subject;
    text =
      "Please find the " +
      (a.kind === "receipt" ? "payment receipt" : "certificate") +
      " for " +
      p.name +
      " attached.";
  }
  const messages = db.collection("learner_messages");
  if (a.kind === "reminder") await claimPaymentReminder(db, parent.id);
  const sent: string[] = [],
    failed: string[] = [];
  for (const channel of channels) {
    const now = new Date(),
      hash = createHash("sha256")
        .update(JSON.stringify([a.student, a.kind, a.id, channel, subject, text]))
        .digest("hex");
    await db
      .collection<{ _id: string; until: Date }>("learner_delivery_locks")
      .updateOne({ _id: hash }, { $setOnInsert: { until: new Date(0) } }, { upsert: true });
    const lock = await db
      .collection<{ _id: string; until: Date }>("learner_delivery_locks")
      .updateOne({ _id: hash, until: { $lte: now } }, { $set: { until: new Date(now.getTime() + 60000) } });
    if (!lock.modifiedCount) {
      failed.push(channel + " (recently requested)");
      continue;
    }
    const save = a.kind === "message" && a.save;
    const record = await messages.insertOne({
      actor,
      student: a.student,
      kind: a.kind,
      id: a.id,
      channel,
      save,
      ...(save ? { text: subject + "\n" + text } : {}),
      createdAt: now,
      status: "sending",
    });
    let ok = false;
    try {
      if (channel === "Email") {
        const html =
          "<p>" +
          text
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
            .replaceAll("\n", "<br>") +
          "</p>";
        const result = await notificationDispatcher.sendEmail({ to: parent.email, subject, text, html, pdf });
        ok = result.status === "SENT" && result.metadata?.deliveredLive === true;
      } else if (channel === "WhatsApp") {
        const result = await notificationDispatcher.sendWhatsApp({
          to: parent.phone,
          templateName: "learner_update",
          fallbackText: subject + "\n" + text,
        });
        ok = result.status === "SENT" && result.metadata?.deliveredLive === true;
      } else {
        const response = await fetch(process.env.LEARNER_SMS_URL!, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(10000),
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + process.env.LEARNER_SMS_TOKEN,
          },
          body: JSON.stringify({ to: parent.phone, text }),
        });
        ok = response.ok && (await response.json()).accepted === true;
      }
    } catch {
      ok = false;
    }
    await messages.updateOne(
      { _id: record.insertedId },
      { $set: ok ? { status: "sent", sentAt: new Date() } : { status: "failed" } },
    );
    if (ok) sent.push(channel);
    else failed.push(channel);
  }
  if (!sent.length) throw new DashboardError(409, "Delivery not confirmed for " + failed.join(", ") + ".");
  if (a.kind === "reminder" && a.id.startsWith("due-"))
    await db
      .collection("enrollments")
      .updateOne(
        { id: a.id.slice(4), studentId: a.student },
        { $set: { installmentReminderSentAt: new Date() } },
      );
  return {
    message:
      "Sent via " +
      sent.join(", ") +
      ". " +
      (failed.length ? "Not confirmed for " + failed.join(", ") + "." : ""),
  };
}
