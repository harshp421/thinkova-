import type { JobDefinition } from "../cron/types";
import type { EnrolmentSuccessRecord } from "../aggregators/types";
import { preAggregators } from "../aggregators";
import { dbManager } from "../database/client";
import { emailTemplates } from "../templates/email-templates";
import { whatsappTemplates } from "../templates/whatsapp-templates";
import { defaultDispatcher } from "../notifications/dispatcher";
import { completedDelivery, deliverOnce } from "../notifications/delivery";

// Reserve each delivery before contacting the provider, ONLY after re-verifying inside
// the transaction that the order is PAID, payment is SUCCESS, and enrollment is ENROLLED.
async function deliverEnrollment(
  orderId: string,
  channel: "email" | "whatsapp",
  send: Parameters<typeof deliverOnce>[2],
) {
  const id = `${orderId}:${channel}`;
  const state = await deliverOnce("enrollment_deliveries", id, send, async () => {
    const order = await dbManager.commerce.getOrderById(orderId);
    if (!order || order.status !== "PAID" || order.enrolmentNotificationSentAt) {
      return false;
    }
    const [enrollment, payment] = await Promise.all([
      dbManager.commerce.getEnrollmentById(order.enrollmentId),
      dbManager.commerce.getPaymentByOrderId(orderId),
    ]);
    return enrollment?.status === "ENROLLED" && payment?.status === "SUCCESS";
  });
  return completedDelivery(state);
}

export const enrollmentSuccessJob: JobDefinition<EnrolmentSuccessRecord> = {
  id: "job.enrollment_success_dispatch",
  name: "Enrolment Success & School Roster Addition",
  description: "Synchronizes newly enrolled students to school management records and dispatches welcome packs.",
  trigger: {
    type: "interval",
    intervalMs: 120000, // Runs every 2 minutes
  },
  enabled: true,
  preventOverlap: true,
  retryLimit: 3,
  retryDelayMs: 3000,
  preAggregator: () => preAggregators.enrolmentSuccess(),
  handler: async (records, context) => {
    let processedCount = 0;

    for (const record of records) {
      const email = emailTemplates.enrolmentSuccess(record);
      const wa = whatsappTemplates.enrolmentConfirmed({
        parentPhone: record.parentPhone,
        parentName: record.parentName,
        studentName: record.studentName,
        schoolName: record.schoolName,
        startDate: record.batchSchedule,
      });

      // 1. Dispatch Email
      const emailSent = await deliverEnrollment(record.orderId, "email", () => defaultDispatcher.sendEmail({
        to: record.parentEmail,
        subject: email.subject,
        html: email.html,
        text: email.text,
        metadata: {
          orderId: record.orderId,
          schoolUid: record.schoolUid,
        },
      }));

      // 2. Dispatch WhatsApp Confirmation
      const whatsAppSent = !record.parentPhone?.trim() || await deliverEnrollment(record.orderId, "whatsapp", idempotencyKey => defaultDispatcher.sendWhatsApp({
        idempotencyKey,
        to: record.parentPhone,
        templateName: wa.templateName,
        fallbackText: wa.fallbackText,
        components: wa.components,
        metadata: {
          orderId: record.orderId,
        },
      }));
      if (!emailSent || !whatsAppSent) continue;

      // Mark order in dynamic database
      await dbManager.commerce.markAlertSent("ENROLMENT", record.orderId);
      processedCount++;
    }

    return {
      recordsProcessed: processedCount,
      details: { runId: context.runId },
    };
  },
};
