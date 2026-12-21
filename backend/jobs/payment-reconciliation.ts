import type { JobDefinition } from "../cron/types";
import { runScheduledPaymentReminders, syncPayments } from "../admin/payments";
import { cashfreeClient } from "../payments/cashfree";
import { dbRouter } from "../database/client";
export const paymentReconciliation: JobDefinition = {
  id: "job.payment_reconciliation",
  name: "Payment reconciliation and scheduled reminders",
  description: "Reconcile Cashfree orders and refunds and deliver due admin reminders",
  trigger: { type: "interval", intervalMs: 5 * 60000 },
  enabled: true,
  preventOverlap: true,
  retryLimit: 0,
  retryDelayMs: 1000,
  timeoutMs: 180000,
  handler: async () => {
    if (dbRouter.getDriverForDomain("commerce").dialect !== "mongodb") return { recordsProcessed: 0 };
    const reminders = await runScheduledPaymentReminders();
    if (!cashfreeClient.isConfigured()) return { recordsProcessed: reminders };
    const result = await syncPayments("system");
    return { recordsProcessed: reminders + result.checked };
  },
};
