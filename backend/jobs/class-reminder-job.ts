import { database } from "../admin/access";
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

// Store only the existing deterministic delivery key. A retry must rebuild
// its contact details and eligibility from current enrolments and schedules.
async function queueDaily(records: ClassReminderRecord[], signal?: AbortSignal) {
  if (!records.length || dbRouter.getDriverForDomain("commerce").dialect !== "mongodb") return;
  const ids = [...new Set(records.map(reminderId))];
  const queuedAt = new Date();
  const retryAt = new Date(+queuedAt + 240_000);
  await database("commerce").withDatabase(async db => {
    const ledger = db.collection<{ _id: string; id: string }>("class_reminder_deliveries");
    for (let i = 0; i < ids.length; i += 250) {
      signal?.throwIfAborted();
      await ledger.bulkWrite(ids.slice(i, i + 250).map(id => ({
        updateOne: {
          filter: { id },
          update: { $setOnInsert: { _id: id, id, status: "QUEUED", attempts: 0, queuedAt, retryAt } },
          upsert: true,
        },
      })), { ordered: false });
    }
  });
}

function reminderConcurrency() {
  const configured = Number(process.env.CLASS_REMINDER_CONCURRENCY ?? 3);
  return Number.isInteger(configured) && configured >= 1 && configured <= 10 ? configured : 3;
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
  timeoutMs: 240_000,
  retryLimit: 2,
  retryDelayMs: 3000,
  preAggregator: () => preAggregators.classReminders(),
  handler: async (records, context) => {
    let sentCount = 0;
    let skippedCount = 0;
    let failedCount = 0;

    // Limit provider pressure, and stop taking work when a run times out.
    if (context.jobId === classReminderJob.id) await queueDaily(records, context.signal);
    const queue = records.values();
    const consume = async () => {
      for (const record of queue) {
        context.signal?.throwIfAborted();
        try {
          const outcome = await deliverClassReminder(record, { jobId: context.jobId });
          if (outcome === "SENT") sentCount++;
          else if (outcome === "FAILED") failedCount++;
          else skippedCount++;
        } catch {
          failedCount++;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(reminderConcurrency(), records.length) }, consume));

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
  name: "Recover queued and retry rejected class reminders",
  description: "Retries due reminders for today's still-eligible classes.",
  trigger: { type: "interval", intervalMs: 300_000 },
  preAggregator: async () => {
    if (!openwaClient.isConfigured() && !(process.env.WATI_API_ENDPOINT && process.env.WATI_BEARER_TOKEN)) {
      return { count: 0, data: [] };
    }
    const today = indiaDay();
    const rows = await dbRouter.find<{ id: string }>("class_reminder_deliveries", {
      status: { $in: ["FAILED", "QUEUED"] }, attempts: { $lt: 4 },
      retryAt: { $gte: new Date(`${today}T00:00:00+05:30`), $lte: new Date() },
    }, { sort: { retryAt: "asc" } }, "commerce");
    const due = new Set(rows.map(row => row.id).filter(id => id.endsWith(`,"${today}"]`)));
    if (!due.size) return { count: 0, data: [] };
    const eligible = await preAggregators.classReminders();
    const data = eligible.data.filter(record => due.has(reminderId(record)));
    return { ...eligible, data, count: data.length };
  },
};
