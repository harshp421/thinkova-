import type { JobDefinition } from "../cron/types";
import { dbRouter } from "../database/client";
import { database } from "../admin/access";
import { reconcileSeats } from "../lib/seat-reconciliation";

export const seatReconciliation: JobDefinition = {
  id: "job.seat_reconciliation",
  name: "Reconcile batch seat counts",
  description: "Refresh cached school occupancy from active commerce reservations.",
  trigger: { type: "interval", intervalMs: 5 * 60_000 },
  enabled: true, preventOverlap: true, retryLimit: 1, retryDelayMs: 5000, timeoutMs: 180000,
  handler: async () => {
    if (dbRouter.getDriverForDomain("commerce").dialect !== "mongodb") return { recordsProcessed: 0 };
    const result = await database("schools").withDatabase(schools =>
      database("commerce").withDatabase(commerce => reconcileSeats(schools, commerce)));
    if (result.conflicts) console.warn("Concurrent seat changes deferred to next reconciliation", result.conflicts);
    return { recordsProcessed: result.repaired };
  },
};
