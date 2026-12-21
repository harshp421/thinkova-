import type { JobDefinition } from "../cron/types";
import { resumeDue } from "../admin/learner-seats";
export const learnerResume: JobDefinition = {
  id: "job.learner_resume",
  name: "Resume paused courses",
  description: "Recheck seats and schedules for due enrolments",
  trigger: { type: "interval", intervalMs: 15 * 60000 },
  enabled: true,
  preventOverlap: true,
  retryLimit: 2,
  retryDelayMs: 5000,
  handler: async () => ({ recordsProcessed: await resumeDue() }),
};
