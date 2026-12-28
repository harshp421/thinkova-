import { refreshPaymentHomeTotals } from "../admin/payments";
import type { JobDefinition } from "../cron/types";

export const adminPaymentSummary: JobDefinition = {
  id: "job.admin_payment_summary",
  name: "Refresh administrator payment totals",
  description: "Publish one reconciled snapshot for the admin home without calling any payment providers.",
  trigger: { type: "interval", intervalMs: 5 * 60_000 },
  enabled: true,
  preventOverlap: true,
  retryLimit: 1,
  retryDelayMs: 5_000,
  handler: async () => {
    await refreshPaymentHomeTotals();
    return { recordsProcessed: 1 };
  },
};
