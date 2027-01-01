import { globalCronEngine } from "./engine";

// Reading the catalog does not register timers or import dispatch providers.
export const jobCatalog = [
  { id: "job.seat_reconciliation", name: "Reconcile batch seat counts", register: async () => {
    const { seatReconciliation } = await import("../jobs/seat-reconciliation");
    if (!globalCronEngine.getJob(seatReconciliation.id)) globalCronEngine.registerJob(seatReconciliation);
  } },
  { id: "job.admin_payment_summary", name: "Refresh administrator payment totals", register: async () => {
    const { adminPaymentSummary } = await import("../jobs/admin-payment-summary");
    if (!globalCronEngine.getJob(adminPaymentSummary.id)) globalCronEngine.registerJob(adminPaymentSummary);
  } },
  { id: "job.class_completion", name: "Complete ended live classes", register: async () => {
    const { classCompletion } = await import("../jobs/class-completion");
    if (!globalCronEngine.getJob(classCompletion.id)) globalCronEngine.registerJob(classCompletion);
  } },
  {id:"job.payment_reconciliation",name:"Payment reconciliation and scheduled reminders",register:async()=>{const {paymentReconciliation:job}=await import("../jobs/payment-reconciliation");if(!globalCronEngine.getJob(job.id))globalCronEngine.registerJob(job)}},
  {id:"job.learner_resume",name:"Resume paused courses",register:async()=>{const {learnerResume:job}=await import("../jobs/learner-resume");if(!globalCronEngine.getJob(job.id))globalCronEngine.registerJob(job)}},
  { id: "job.abandoned_cart_recovery", name: "Abandoned Cart Recovery (> 1 Hour)",
    register: async () => {
      const job = (await import("../jobs/abandoned-cart-job")).abandonedCartJob;
      if (!globalCronEngine.getJob(job.id)) globalCronEngine.registerJob(job);
    } },
  { id: "job.class_reminder_daily", name: "Daily Class Reminder via OpenWA",
    register: async () => {
      const job = (await import("../jobs/class-reminder-job")).classReminderJob;
      if (!globalCronEngine.getJob(job.id)) globalCronEngine.registerJob(job);
    } },
  { id: "job.class_reminder_retry", name: "Retry rejected class reminder deliveries", register: async () => {
    const { classReminderRetryJob } = await import("../jobs/class-reminder-job");
    if (!globalCronEngine.getJob(classReminderRetryJob.id)) globalCronEngine.registerJob(classReminderRetryJob);
  } },
  { id: "job.enrollment_success_dispatch", name: "Enrolment Success & School Roster Addition",
    register: async () => {
      const job = (await import("../jobs/enrollment-success-job")).enrollmentSuccessJob;
      if (!globalCronEngine.getJob(job.id)) globalCronEngine.registerJob(job);
    } },
  { id: "job.installment_due_reminder", name: "Installment 2 Reminder",
    register: async () => {
      const job = (await import("../jobs/installment-due-job")).installmentDueJob;
      if (!globalCronEngine.getJob(job.id)) globalCronEngine.registerJob(job);
    } },
  { id: "job.payment_failure_alert", name: "Payment Failure Immediate Alert",
    register: async () => {
      const job = (await import("../jobs/payment-failure-job")).paymentFailureJob;
      if (!globalCronEngine.getJob(job.id)) globalCronEngine.registerJob(job);
    } },
  { id: "job.recording_delivery", name: "Recording webhook delivery",
    register: async () => {
      const job = (await import("../jobs/recording-delivery")).recordingDeliveryJob;
      if (!globalCronEngine.getJob(job.id)) globalCronEngine.registerJob(job);
    } },
  { id: "job.refund_status_notification", name: "Refund Status & Bank Timeline Notification",
    register: async () => {
      const job = (await import("../jobs/refund-status-job")).refundStatusJob;
      if (!globalCronEngine.getJob(job.id)) globalCronEngine.registerJob(job);
    } },
  { id: "job.weekly_evaluation_dispatch", name: "Weekly Student Evaluation & Milestone Dispatch",
    register: async () => {
      const job = (await import("../jobs/weekly-evaluation-job")).weeklyEvaluationJob;
      if (!globalCronEngine.getJob(job.id)) globalCronEngine.registerJob(job);
    } },
];
const byId = new Map(jobCatalog.map(job => [job.id, job]));

export async function schedulerForJob(id: string) {
  const entry = byId.get(id);
  if (!entry) return undefined;
  if (!globalCronEngine.getJob(id)) await entry.register();
  return globalCronEngine;
}
