import { database } from "../admin/access";
import { closeEndedClasses } from "../lib/class-completion";
import type { JobDefinition } from "../cron/types";

export const classCompletion: JobDefinition = {
  id: "job.class_completion",
  name: "Complete ended live classes",
  description: "Finalize started class sessions after their scheduled end",
  trigger: { type: "interval", intervalMs: 60_000 },
  enabled: true,
  preventOverlap: true,
  retryLimit: 2,
  retryDelayMs: 5000,
  handler: async () => ({
    recordsProcessed: await database("schools").withDatabase(db => closeEndedClasses(db)),
  }),
};
