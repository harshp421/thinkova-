import type { JobDefinition } from "../cron/types";
import type { ClassReminderRecord } from "../aggregators/types";
import { preAggregators } from "../aggregators";
import { whatsappTemplates } from "../templates/whatsapp-templates";
import { defaultDispatcher } from "../notifications/dispatcher";
import { openwaClient } from "../notifications/openwa";
import { dbRouter } from "../database/router/db-router";
import { deliverOnce } from "../notifications/delivery";
import { indiaDay } from "@shared/lib/admin-learners";

export function getSentRemindersCount() {
  return dbRouter.count("class_reminder_deliveries", { status: "SENT" }, "commerce");
}

function reminderId(record: ClassReminderRecord) {
  return JSON.stringify([record.studentId, record.sessionId, record.deliveryDate ?? indiaDay()]);
}

export function deliverClassReminder(record: ClassReminderRecord, metadata: Record<string, unknown>) {
  const id = reminderId(record);
  const message = whatsappTemplates.classReminder(record);
  return deliverOnce("class_reminder_deliveries", id, idempotencyKey => defaultDispatcher.sendWhatsApp({
    idempotencyKey,
    to: record.parentPhone,
    templateName: message.templateName,
    fallbackText: message.fallbackText,
    components: message.components,
    metadata: {
      ...metadata, studentId: record.studentId, sessionId: record.sessionId, classDate: record.classDate,
    },
  }));
}

export const classReminderJob: JobDefinition<ClassReminderRecord> = {
  id: "job.class_reminder_daily",
  name: "Daily Class Reminder via OpenWA",
  description:
    "Dispatches daily WhatsApp reminders to parents for classes scheduled on the specific day using OpenWA, with quiet logging and duplicate prevention.",
  trigger: {
    type: "cron",
    expression: "0 9 * * *", // Daily at 09:00 AM IST (Indian Standard Time)
    timezone: "Asia/Kolkata",
  },
  enabled: true,
  preventOverlap: true,
  retryLimit: 2,
  retryDelayMs: 3000,
  preAggregator: () => preAggregators.classReminders(),
  handler: async (records, context) => {
    let sentCount = 0;
    let skippedCount = 0;
    let failedCount = 0;

    for (const record of records) {
      try {
        const outcome = await deliverClassReminder(record, { jobId: context.jobId });
        if (outcome === "SENT") sentCount++;
        else if (outcome === "FAILED") failedCount++;
        else skippedCount++;
      } catch {
        failedCount++;
      }
    }

    // Consolidated single summary log line to prevent over-logging events & analysis noise
    if (sentCount > 0 || failedCount > 0) {
      console.info(
        `[OpenWA ClassReminder] Run complete for ${context.jobId}: ${sentCount} sent, ${skippedCount} skipped (already notified), ${failedCount} failed.`
      );
    }

    return {
      recordsProcessed: sentCount,
      details: {
        sent: sentCount,
        skipped: skippedCount,
        failed: failedCount,
      },
    };
  },
};

export const classReminderRetryJob: JobDefinition<ClassReminderRecord> = {
  ...classReminderJob,
  id: "job.class_reminder_retry",
  name: "Retry rejected class reminders",
  description: "Retries due reminders for today's still-eligible classes.",
  trigger: { type: "interval", intervalMs: 300_000 },
  preAggregator: async () => {
    if (!openwaClient.isConfigured() && !(process.env.WATI_API_ENDPOINT && process.env.WATI_BEARER_TOKEN)) {
      return { count: 0, data: [] };
    }
    const today = indiaDay();
    const rows = await dbRouter.find<{ id: string }>("class_reminder_deliveries", {
      status: "FAILED", attempts: { $lt: 4 },
      retryAt: { $gte: new Date(`${today}T00:00:00+05:30`), $lte: new Date() },
    }, undefined, "commerce");
    const due = new Set(rows.map(row => row.id).filter(id => id.endsWith(`,"${today}"]`)));
    if (!due.size) return { count: 0, data: [] };
    const eligible = await preAggregators.classReminders();
    const data = eligible.data.filter(record => due.has(reminderId(record)));
    return { ...eligible, data, count: data.length };
  },
};
