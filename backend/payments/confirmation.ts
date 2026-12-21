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
