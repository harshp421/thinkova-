import { randomUUID } from "node:crypto";
import type { Db } from "mongodb";
import { database } from "@backend/admin/access";
import { graphMailer } from "./graph-mailer";

// Atomically claim one rejected delivery. Never replay uncertain sends after
// process death or an acknowledgement timeout. Those need manual review.
export async function retrySignupEmail(db: Db, now = new Date()) {
  if (!graphMailer.isConfigured()) return;
  const rows = db.collection("notifications");
  const token = randomUUID();
  const row = await rows.findOneAndUpdate({
    channel: "EMAIL", status: "FAILED", transport: "MICROSOFT_GRAPH",
    "metadata.event": { $in: ["TUTOR_APPLICATION", "PARENT_SIGNUP"] },
    "metadata.retryable": true, retryAt: { $lte: now }, retryAttempts: { $lt: 3 },
    retryToken: { $exists: false },
  }, { $set: { retryToken: token, retryStartedAt: now }, $inc: { retryAttempts: 1 } },
  { sort: { retryAt: 1 }, returnDocument: "after" });
  if (!row) return;
  const claim = { _id: row._id, retryToken: token };
  const user = await db.collection("users").findOne({
    id: row.metadata.userId, email: row.recipient,
    role: row.metadata.event === "TUTOR_APPLICATION" ? "TUTOR" : "PARENT",
  }, { projection: { id: 1 } }).catch(async error => {
    await rows.updateOne(claim, { $unset: { retryToken: "" }, $inc: { retryAttempts: -1 } });
    throw error;
  });
  const unset = { retryToken: "", retryAt: "", retryHtml: "" } as const;
  if (!user) {
    await rows.updateOne(claim, { $set: { retryOutcome: "ACCOUNT_CHANGED" }, $unset: unset });
    return;
  }
  let result;
  try {
    result = await graphMailer.sendEmail({
      to: row.recipient, subject: row.subject, text: row.content, html: row.retryHtml,
    });
  } catch (err) {
    const failure = (err ?? {}) as { code?: string; statusCode?: number };
    const rejected = failure.code === "MailboxNotEnabledForRESTAPI" || failure.statusCode === 429;
    if (rejected && row.retryAttempts < 3) {
      await rows.updateOne(claim, {
        $set: { retryAt: new Date(now.getTime() + 300_000 * 4 ** row.retryAttempts) },
        $unset: { retryToken: "" },
      });
    } else {
      await rows.updateOne(claim, { $set: { retryOutcome: rejected ? "EXHAUSTED" : "REVIEW" }, $unset: unset });
    }
    return;
  }
  await rows.updateOne(claim, {
    $set: { status: "SENT", sentAt: result.sentAt, messageId: result.messageId,
      "metadata.deliveredLive": true, "metadata.retryable": false, retryOutcome: "ACCEPTED" },
    $unset: { ...unset, error: "", "metadata.error": "" },
  });
}

export async function startSignupRetries() {
  const key = Symbol.for("thinkova.signup-retry");
  const timers = globalThis as typeof globalThis & { [key]?: NodeJS.Timeout };
  if (timers[key]) return;
  let busy = false;
  let indexed = false;
  timers[key] = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await database("commerce").withDatabase(async db => {
        if (!indexed) {
          await db.collection("notifications").createIndex({ retryAt: 1 }, { sparse: true });
          indexed = true;
        }
        await retrySignupEmail(db);
      });
    } catch { console.warn("Signup email retry worker unavailable."); }
    finally { busy = false; }
  }, 30_000);
  timers[key].unref();
}
