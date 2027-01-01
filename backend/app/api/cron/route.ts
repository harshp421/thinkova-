import crypto from "crypto";
import { NextResponse } from "next/server";
import { schedulerForJob } from "@backend/cron/catalog";

async function allJobsScheduler() {
  return (await import("@backend/cron/scheduler")).getScheduler();
}

export const runtime = "nodejs";

function safeTokenEquals(provided: string | undefined, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Verifies caller authorization for cron execution and unmasked diagnostics.
 * Fails closed (503) if neither CRON_SECRET nor INTERNAL_API_KEY is configured.
 */
function verifyCronAuthorization(request: Request): NextResponse | null {
  const cronSecret = process.env.CRON_SECRET?.trim();
  const internalKey = process.env.INTERNAL_API_KEY?.trim();

  if (!cronSecret && !internalKey) {
    return NextResponse.json(
      {
        error: "Cron execution unavailable: CRON_SECRET is not configured on the server.",
        code: "ERR_CRON_SECRET_UNSET",
      },
      { status: 503 }
    );
  }

  const authHeader = request.headers.get("authorization")?.trim();
  const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : undefined;
  const internalSecret =
    request.headers.get("x-internal-secret")?.trim() ||
    request.headers.get("x-api-key")?.trim();

  const isAuthorized =
    safeTokenEquals(bearerToken, cronSecret) ||
    safeTokenEquals(bearerToken, internalKey) ||
    safeTokenEquals(internalSecret, cronSecret) ||
    safeTokenEquals(internalSecret, internalKey);

  if (!isAuthorized) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return null;
}

/**
 * GET /api/cron
 * - With ?run=true&jobId=...: runs one authorized job.
 * - When called without parameters: returns engine health, registered jobs, and recent outbox.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const shouldRun = searchParams.get("run") === "true" || searchParams.get("action") === "run";

  if (shouldRun) {
    const authError = verifyCronAuthorization(request);
    if (authError) {
      return authError;
    }

    return runSelected(searchParams.get("jobId"));
  }

  const scheduler = await allJobsScheduler();
  const { defaultDispatcher } = await import("@backend/notifications/dispatcher");
  const health = scheduler.getHealth();
  const jobs = scheduler.getAllJobs().map((j) => ({
    id: j.id,
    name: j.name,
    description: j.description,
    trigger: j.trigger,
    status: scheduler.getJobStatus(j.id),
  }));

  // Fetch persistent notifications from MongoDB Atlas (with in-memory ledger fallback)
  // Never expose outbox or job details in unauthenticated health responses.
  const isAuthorized = verifyCronAuthorization(request) === null;

  if (!isAuthorized) {
    return NextResponse.json({ status: health.status, timestamp: new Date().toISOString() },
      { headers: { "Cache-Control": "private, no-store" } });
  }
  const accepted = (row: { status: string; metadata?: { deliveredLive?: boolean } }) =>
    row.status === "SENT" && row.metadata?.deliveredLive === true;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recentNotifications: any[] = await defaultDispatcher.getPersistentNotifications({ limit: 20 });
  const emailOutbox = recentNotifications.filter((n: any) => n.channel === "EMAIL");
  const whatsAppOutbox = recentNotifications.filter((n: any) => n.channel === "WHATSAPP");

  return NextResponse.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    health,
    jobs,
    recentNotifications: {
      storageSource: "MONGODB_ATLAS",
      totalEmailsSent: emailOutbox.filter(accepted).length,
      totalWhatsAppSent: whatsAppOutbox.filter(accepted).length,
      emails: emailOutbox.map((e: any) => ({
        id: e.id,
        to: e.recipient || e.to,
        subject: e.subject,
        status: e.status,
        transport: e.transport,
        sentAt: e.sentAt,
      })),
      whatsApp: whatsAppOutbox.map((w: any) => ({
        id: w.id,
        to: w.recipient || w.to,
        template: w.templateName,
        status: w.status,
        transport: w.transport,
        sentAt: w.sentAt,
      })),
    },
  }, { headers: { "Cache-Control": "private, no-store" } });
}

/**
 * POST /api/cron
 * Allows manual or webhook-triggered execution of a specific cron job.
 * Body: { "jobId": "job.abandoned_cart_recovery" }
 */
export async function POST(request: Request) {
  const authError = verifyCronAuthorization(request);
  if (authError) {
    return authError;
  }

  let body: { jobId?: string; runAll?: boolean };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!body || typeof body !== "object" || (body.runAll !== undefined && typeof body.runAll !== "boolean")
    || (body.runAll && body.jobId !== undefined)) {
    return NextResponse.json({ error: "Select either jobId or runAll." }, { status: 400 });
  }
  if (body.runAll === true) {
    return NextResponse.json({ error: "Schedule each job separately using jobId." }, { status: 422 });
  }

  return runSelected(body.jobId);
}

async function runSelected(jobId: unknown) {
  if (typeof jobId !== "string" || !jobId) {
    return NextResponse.json({ error: "Select one 'jobId'." }, { status: 422 });
  }

  const scheduler = await schedulerForJob(jobId);
  if (!scheduler) {
    return NextResponse.json({ error: `Job with id '${jobId}' not found` }, { status: 404 });
  }

  try {
    const log = await scheduler.runJobNow(jobId);
    if (log.status === "FAILED") {
      return NextResponse.json({ status: "error", jobId, runId: log.id, error: "Scheduled job failed" }, { status: 500 });
    }
    return NextResponse.json({
      status: log.failedDeliveries ? "partial" : log.id.startsWith("skip-") ? "skipped" : "success",
      jobId,
      executionLog: log,
    });
  } catch (err: unknown) {
    console.error("[Cron] Execution failed", jobId, err instanceof Error ? err.name : "Unknown");
    return NextResponse.json({ status: "error", jobId, error: "Scheduled job failed" }, { status: 500 });
  }
}
