import { adminPaymentSummary } from "./admin-payment-summary";
import { seatReconciliation } from "./seat-reconciliation";
import {learnerResume} from './learner-resume';
import { classCompletion } from "./class-completion";
import {paymentReconciliation} from "./payment-reconciliation";
import type { CronEngine } from "../cron/engine";
import type { JobDefinition } from "../cron/types";
import { abandonedCartJob } from "./abandoned-cart-job";
import { installmentDueJob } from "./installment-due-job";
import { enrollmentSuccessJob } from "./enrollment-success-job";
import { paymentFailureJob } from "./payment-failure-job";
import { refundStatusJob } from "./refund-status-job";
import { weeklyEvaluationJob } from "./weekly-evaluation-job";
import { recordingDeliveryJob } from "./recording-delivery";
import { classReminderJob, classReminderRetryJob } from "./class-reminder-job";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const allJobs: JobDefinition<any>[] = [
  adminPaymentSummary,
  seatReconciliation,
  learnerResume,
  classCompletion,
  paymentReconciliation,
  abandonedCartJob,
  installmentDueJob,
  enrollmentSuccessJob,
  paymentFailureJob,
  refundStatusJob,
  weeklyEvaluationJob,
  classReminderJob,
  classReminderRetryJob,
  recordingDeliveryJob,
];

export function registerAllJobs(engine: CronEngine): void {
  for (const job of allJobs) {
    if (!engine.getJob(job.id)) engine.registerJob(job);
  }
}

export {
  abandonedCartJob,
  installmentDueJob,
  enrollmentSuccessJob,
  paymentFailureJob,
  refundStatusJob,
  weeklyEvaluationJob,
  classReminderJob,
  recordingDeliveryJob,
};
