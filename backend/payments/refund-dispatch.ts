import { dbManager, dbRouter } from "@backend/database/client";
import type { RefundEntity } from "@backend/database/types";
import { cashfreeClient, type CashfreeCreateRefundInput, type CashfreeRefundResult } from "./cashfree";

export async function applyCashfreeRefund(refund: Pick<RefundEntity, "id" | "amountInPaise">, orderId: string, result: CashfreeRefundResult) {
  if (result.orderId !== orderId || result.refundId !== refund.id || result.refundCurrency !== "INR" ||
      Math.round(result.refundAmount * 100) !== refund.amountInPaise) {
    throw Error("Cashfree refund does not match the approved transaction.");
  }
  const status = result.refundStatus === "SUCCESS" ? "COMPLETED"
    : ["FAILED", "CANCELLED"].includes(result.refundStatus) ? "FAILED" : "INITIATED";
  const updated = await dbRouter.commerceTransaction(() => dbManager.commerce.applyRefundLifecycleStatus({
    refundId: refund.id, status, gatewayRefundId: result.cfRefundId,
  }));
  return updated?.status || status;
}

export async function submitCashfreeRefund(refund: Pick<RefundEntity, "id" | "amountInPaise" | "reason">, orderId: string,
  options?: Pick<CashfreeCreateRefundInput, "refundNote" | "refundSpeed">) {
  const result = await cashfreeClient.createRefund({
    orderId, refundId: refund.id, refundAmount: refund.amountInPaise / 100,
    refundNote: options?.refundNote ?? refund.reason, refundSpeed: options?.refundSpeed ?? "STANDARD",
  });
  return applyCashfreeRefund(refund, orderId, result);
}
