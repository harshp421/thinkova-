import { createHash } from "node:crypto";
import { dbRouter } from "@backend/database/client";
import type { OrderEntity } from "@backend/database/types";

export type GatewayAttempt = {
  order_id?: string;
  cf_payment_id?: string | number;
  payment_amount?: number;
  payment_currency?: string;
  payment_status?: string;
  payment_group?: string;
  payment_time?: string;
  payment_message?: string;
  error_details?: { error_code?: string; error_description?: string };
};

export const failedAttemptStatuses = ["FAILED", "USER_DROPPED", "CANCELLED", "VOID", "NOT_ATTEMPTED"];

export async function recordCashfreeAttempt(order: OrderEntity, attempt: GatewayAttempt) {
  const reference = String(attempt.cf_payment_id || "");
  const status = String(attempt.payment_status || "").toUpperCase();
  if (
    !reference ||
    (attempt.order_id && attempt.order_id !== order.id) ||
    attempt.payment_currency !== "INR" ||
    Math.round(Number(attempt.payment_amount) * 100) !== order.amountInPaise ||
    !["SUCCESS", "PENDING", ...failedAttemptStatuses].includes(status)
  )
    return;
  const id = "cfa_" + createHash("sha256").update(reference).digest("hex");
  await dbRouter.commerceTransaction(async () => {
    const current = await dbRouter.get<{ orderId: string; status: string; date: Date }>(
      "payment_attempts",
      id,
      "commerce",
    );
    if (current && (current.orderId !== order.id || current.status === "SUCCESS")) return;
    const date =
      attempt.payment_time && Number.isFinite(Date.parse(attempt.payment_time))
        ? new Date(attempt.payment_time)
        : current?.date || new Date();
    if (current && new Date(current.date) > date) return;
    await dbRouter.upsert(
      "payment_attempts",
      {
        id,
        orderId: order.id,
        enrollmentId: order.enrollmentId,
        parentUserId: order.userId,
        gateway: "CASHFREE",
        reference,
        amount: order.amountInPaise,
        status,
        date,
        method: String(attempt.payment_group || "UNKNOWN").slice(0, 40),
        reason: String(attempt.error_details?.error_description || attempt.payment_message || "").slice(
          0,
          250,
        ),
        code: String(attempt.error_details?.error_code || "").slice(0, 50),
      },
      "commerce",
    );
  });
}
