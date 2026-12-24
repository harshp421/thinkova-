import { dbRouter } from "../database/router/db-router";
import type { JobDefinition } from "../cron/types";
import type { RefundRecord } from "../aggregators/types";
import { preAggregators } from "../aggregators";
import { dbManager } from "../database/client";
import { emailTemplates } from "../templates/email-templates";
import { defaultDispatcher } from "../notifications/dispatcher";
import { completedDelivery, deliverOnce } from "../notifications/delivery";

// Atomically claim each refund delivery channel before contacting external providers,
// ONLY after re-verifying inside the transaction that the refund was initiated at the gateway
// and is backed by a registered enrollment and completed payment.
async function deliverRefund(
  refundId: string,
  channel: "email" | "whatsapp",
  send: Parameters<typeof deliverOnce>[2],
) {
  const id = `${refundId}:${channel}`;
  const state = await deliverOnce("refund_deliveries", id, send, async () => {
    const refund = await dbManager.commerce.getRefundById(refundId);
    if (
      !refund ||
      !["INITIATED", "PROCESSING", "COMPLETED"].includes(refund.status) ||
      refund.refundAlertSentAt ||
      !refund.gatewayRefundId?.trim()
    ) {
      return false;
    }
    const [enrollment, payment] = await Promise.all([
      dbManager.commerce.getEnrollmentById(refund.enrollmentId),
      dbRouter.get<{ orderId: string; status: string }>("payments", refund.paymentId, "commerce"),
    ]);
    if (!enrollment || (enrollment.status !== "ENROLLED" && enrollment.status !== "REFUNDED")) {
      return false;
    }
    if (!payment || (payment.status !== "SUCCESS" && payment.status !== "REFUNDED")) {
      return false;
    }
    const order = await dbManager.commerce.getOrderById(payment.orderId);
    return order?.status === "PAID";
  });
  return completedDelivery(state);
}

export const refundStatusJob: JobDefinition<RefundRecord> = {
  id: "job.refund_status_notification",
  name: "Refund Status & Bank Timeline Notification",
  description: "Notifies parents when a refund is initiated by client or management (Demo Day guarantee).",
  trigger: {
    type: "interval",
    intervalMs: 600000, // Runs every 10 minutes
  },
  enabled: true,
  preventOverlap: true,
  retryLimit: 3,
  retryDelayMs: 4000,
  preAggregator: () => preAggregators.pendingRefunds(),
  handler: async (records, context) => {
    let count = 0;

    for (const record of records) {
      const email = emailTemplates.refundNotification(record);

      const [emailSent, whatsAppSent] = await Promise.all([
        deliverRefund(record.refundId, "email", () =>
          defaultDispatcher.sendEmail({
            to: record.parentEmail,
            subject: email.subject,
            html: email.html,
            text: email.text,
            metadata: {
              jobId: context.jobId,
              refundId: record.refundId,
              refundReference: record.refundReference,
            },
          })
        ),
        !record.parentPhone?.trim()
          ? Promise.resolve(true)
          : deliverRefund(record.refundId, "whatsapp", idempotencyKey =>
              defaultDispatcher.sendWhatsApp({
                idempotencyKey,
                to: record.parentPhone,
                templateName: "thinkova_de_enrollment_v1",
                fallbackText: `Hi ${record.parentName}, a refund of ${record.refundAmount} has been ${record.completed ? "processed" : "initiated"} for ${record.studentName} (Ref: ${record.refundReference}). Bank credit expected within ${record.estimatedCreditDays}.`,
                metadata: {
                  refundReference: record.refundReference,
                },
              })
            ),
      ]);

      if (!emailSent || !whatsAppSent) continue;

      await dbManager.commerce.markAlertSent("REFUND", record.refundId);
      count++;
    }
    return { recordsProcessed: count };
  },
};
