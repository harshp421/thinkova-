import { dbManager, dbRouter } from "@backend/database/client";
import type { OrderEntity } from "@backend/database/types";
import { cashfreeClient } from "./cashfree";
import { recordCashfreeAttempt } from "./attempts";
import { createHash } from "node:crypto";

export async function confirmCashfreePayment(input: {
  orderId: string;
  paymentId: string;
  amountInPaise: number;
  gatewayOrderId?: string;
  paymentMethod?: string;
}) {
  await dbRouter.commerceTransaction(async () => {
    const current = await dbManager.commerce.getOrderById(input.orderId);
    if (!current || current.amountInPaise !== input.amountInPaise)
      throw Error("Payment does not match order.");
    const lock = createHash("sha256").update("CASHFREE:"+input.paymentId).digest("hex");
    await dbRouter.upsert("payment_reference_locks",{id:lock,revision:crypto.randomUUID()},"commerce");
    const duplicates = await dbRouter.find<{orderId:string}>("payments", {
      gateway: "CASHFREE", gatewayPaymentId: input.paymentId,
    }, undefined, "commerce");
    if (duplicates.some(payment => payment.orderId !== input.orderId))
      throw Error("Cashfree payment reference belongs to another order.");
    if (current.status !== "PAID") await dbManager.commerce.confirmOrderAndEnrollment(input);
  });
}

const pendingChecks = new Map<string, Promise<OrderEntity["status"]>>();

export async function releaseExpiredReservations(orders: OrderEntity[]) {
  let released = false;
  for (const order of orders) {
    if (order.status !== "AWAITING_PAYMENT" || !(+new Date(order.expiresAt) <= Date.now())) continue;
    const gateway = await cashfreeClient.getOrder(order.id).catch(() => null);
    if (!gateway || gateway.orderId !== order.id || gateway.orderCurrency !== "INR" ||
        Math.round(gateway.orderAmount * 100) !== order.amountInPaise ||
        !["EXPIRED", "TERMINATED"].includes(gateway.orderStatus)) continue;
    const attempts = await cashfreeClient.getPayments(order.id).catch(() => null);
    if (!attempts?.every(a => a.order_id === order.id &&
      ["FAILED", "USER_DROPPED", "CANCELLED", "VOID", "NOT_ATTEMPTED"].includes(a.payment_status))) continue;

    const changed = await dbRouter.commerceTransaction(async () => {
      const current = await dbManager.commerce.getOrderById(order.id);
      if (current?.status !== "AWAITING_PAYMENT" || current.enrollmentId !== order.enrollmentId ||
          current.amountInPaise !== order.amountInPaise || +new Date(current.expiresAt) !== +new Date(order.expiresAt))
        return false;
      if (await dbRouter.count("payments", { orderId: order.id }, "commerce")) return false;
      const term = await dbManager.commerce.getEnrollmentById(order.enrollmentId);
      await dbManager.commerce.updateOrderStatus(order.id, "EXPIRED");
      if (term?.status === "PENDING_PAYMENT" && order.orderType !== "INSTALLMENT_2" &&
          (!order.subscriptionStudentId || term.studentId === order.subscriptionStudentId) &&
          !await dbRouter.count("orders", {
            enrollmentId: term.id, status: { $in: ["AWAITING_PAYMENT", "PAID"] },
          }, "commerce")) {
        await dbManager.commerce.updateEnrollmentStatus(term.id, "DROPPED");
        return term.cohortBatchId;
      }
      return true;
    });
    if (!changed) continue;
    released = true;
    if (typeof changed === "string") {
      // Separate domains may be hosted on different clusters. Only refresh the cache after commit.
      try {
        if (dbRouter.getDriverForDomain("commerce").dialect === "mongodb") {
          const { database } = await import("@backend/admin/access");
          const { reconcileSeats } = await import("@backend/lib/seat-reconciliation");
          await database("schools").withDatabase(schools =>
            database("commerce").withDatabase(commerce => reconcileSeats(schools, commerce, changed)));
        } else {
          const { paused } = await import("@backend/lib/enrolment-access");
          const terms = await dbManager.commerce.getEnrollmentsByBatchId(changed);
          const confirmedStudentsCount = terms.filter(e =>
            ["ENROLLED", "PENDING_PAYMENT"].includes(e.status) && !paused(e)).length;
          await dbRouter.update("batches", changed, { confirmedStudentsCount }, "schools");
        }
      } catch {
        console.warn("Reservation expired; batch occupancy cache refresh failed");
      }
    }
  }
  return released;
}

export async function reconcileCashfreeOrder(order: OrderEntity) {
  if (order.status === "PAID" || !cashfreeClient.isConfigured()) return order.status;
  const existing = pendingChecks.get(order.id);
  if (existing) return existing;
  const pending = checkGatewayPayments(order);
  pendingChecks.set(order.id, pending);
  try {
    return await pending;
  } finally {
    pendingChecks.delete(order.id);
  }
}

async function checkGatewayPayments(order: OrderEntity): Promise<OrderEntity["status"]> {
  const payments = await cashfreeClient.getPayments(order.id);
  for (const attempt of payments) await recordCashfreeAttempt(order, attempt);
  const payment = payments.find(
    (item) =>
      item.order_id === order.id &&
      item.payment_status === "SUCCESS" &&
      item.payment_currency === "INR" &&
      Math.round(item.payment_amount * 100) === order.amountInPaise &&
      item.cf_payment_id,
  );
  if (payment) {
    await confirmCashfreePayment({
      orderId: order.id,
      paymentId: String(payment.cf_payment_id),
      amountInPaise: order.amountInPaise,
      paymentMethod: payment.payment_group,
    });
    return "PAID";
  }
  return order.status;
}
