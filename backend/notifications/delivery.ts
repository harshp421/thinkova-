import { dbRouter } from "../database/router/db-router";
import { createHash } from "node:crypto";

type Dispatch = { id?: string; status: string; metadata?: Record<string, unknown> };
type Delivery = { status: "QUEUED" | "SENT" | "FAILED" | "PENDING" | "REVIEW"; attempts?: number; retryAt?: Date };

export function retryAfterMs(value: string | null | undefined, now = Date.now()) {
  if (!value?.trim()) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}

export function graphRejection(error: unknown) {
  const failure = (error ?? {}) as { code?: string; statusCode?: number; headers?: Headers };
  return {
    retryable: failure.statusCode === 429 || failure.code === "MailboxNotEnabledForRESTAPI",
    retryAfterMs: retryAfterMs(failure.headers?.get("Retry-After")),
  };
}

// A stranded PENDING claim may already have sent. Automatic recovery is only safe
// when the provider definitively rejected the attempt or delivery was simulated.
export async function deliverOnce(collection: string, id: string, send: (idempotencyKey: string) => Promise<Dispatch>, eligible?: () => Promise<boolean>) {
  let claim;
  try {
    claim = await dbRouter.commerceTransaction(async () => {
      if (eligible && !await eligible()) return null;
      const previous = await dbRouter.get<Delivery>(collection, id, "commerce");
      // Only this pre-dispatch state is safe to reclaim without a rejection.
      const queued = collection === "class_reminder_deliveries" && previous?.status === "QUEUED" && previous.attempts === 0;
      if (previous && !queued && (previous.status !== "FAILED" || !previous.retryAt ||
          +new Date(previous.retryAt) > Date.now() || (previous.attempts ?? 0) >= 4)) return previous;
      const attempts = (previous?.attempts ?? 0) + 1;
      await dbRouter.upsert(collection, { id, status: "PENDING", attempts, startedAt: new Date() }, "commerce");
      return { status: "CLAIMED" as const, attempts };
    });
  } catch (error) {
    if ((error as { code?: number })?.code !== 11000 || !await dbRouter.get(collection, id, "commerce")) throw error;
    return "SKIPPED";
  }

  if (claim?.status === "SENT") return "ALREADY_SENT";
  if (claim?.status !== "CLAIMED") return "SKIPPED";
  let result;
  try {
    const key = createHash("sha256").update(JSON.stringify([collection, id])).digest("hex");
    result = await send(key);
  } catch {
    await dbRouter.update(collection, id, { status: "REVIEW" }, "commerce");
    return "FAILED";
  }
  if (result.status === "SENT" && result.metadata?.deliveredLive === true) {
    await dbRouter.update(collection, id, { status: "SENT", notificationId: result.id, acceptedAt: new Date() }, "commerce");
    return "SENT";
  }
  const simulated = result.status === "SENT" && result.metadata?.deliveredLive === false;
  const retryable = simulated || result.metadata?.retryable === true;
  const delay = Math.max(60_000 * 2 ** (claim.attempts - 1), Number(result.metadata?.retryAfterMs) || 0);
  await dbRouter.update(collection, id, {
    status: retryable ? "FAILED" : "REVIEW",
    retryAt: retryable ? new Date(Date.now() + delay) : null,
    ...(simulated && { attempts: claim.attempts - 1 }),
  }, "commerce");
  return "FAILED";
}

export function completedDelivery(result: Awaited<ReturnType<typeof deliverOnce>>) {
  return result === "SENT" || result === "ALREADY_SENT";
}
