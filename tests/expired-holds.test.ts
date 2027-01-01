import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dbManager, dbRouter } from "@backend/database/client";
import { releaseExpiredReservations } from "@backend/payments/confirmation";
import { cashfreeClient } from "@backend/payments/cashfree";
import { seedDynamicTestData } from "./fixtures";

const order = {
  id: "checkout", enrollmentId: "hold", userId: "usr_parent_01", orderType: "FULL_PAYMENT",
  status: "AWAITING_PAYMENT", amountInPaise: 34900, expiresAt: new Date(0),
  createdAt: new Date(0), checkoutUrl: "https://example.test",
} as const;
beforeEach(async () => {
  await seedDynamicTestData();
  const term = (await dbManager.commerce.getEnrollmentById("enr_01"))!;
  await dbManager.commerce.upsertEnrollment({ ...term, id: "hold", status: "PENDING_PAYMENT" });
  await dbManager.commerce.upsertOrder(order);
  vi.spyOn(cashfreeClient, "getOrder").mockResolvedValue({
    orderId: order.id, cfOrderId: "test", orderCurrency: "INR", orderAmount: 349,
    orderStatus: "EXPIRED", raw: {},
  });
  vi.spyOn(cashfreeClient, "getPayments").mockResolvedValue([]);
});
afterEach(() => { vi.restoreAllMocks(); });

it("blocks deletion of learners linked to enrolments or progress", async () => {
  await expect(dbManager.commerce.deleteStudent("stu_01")).rejects.toThrow(/linked enrolment/);
  expect(await dbManager.commerce.getStudentById("stu_01")).toBeTruthy();
  await dbRouter.upsert("course_progress", { id: "history", studentId: "archived" }, "commerce");
  await expect(dbManager.commerce.deleteStudent("archived")).rejects.toThrow(/learning records/);
});

it("releases a verified expiry once and preserves enrolled seats", async () => {
  expect(await releaseExpiredReservations([order])).toBe(true);
  expect(await releaseExpiredReservations([order])).toBe(false);
  expect((await dbManager.commerce.getEnrollmentById("hold"))?.status).toBe("DROPPED");
  expect((await dbManager.commerce.getOrderById(order.id))?.status).toBe("EXPIRED");
  expect((await dbManager.schools.getBatch("batch_dps_01"))?.confirmedStudentsCount).toBe(1);
});
it.each(["SUCCESS", "PENDING", "UNKNOWN"])("keeps a reservation with a %s attempt", async payment_status => {
  vi.mocked(cashfreeClient.getPayments).mockResolvedValue([
    { order_id: order.id, payment_status, payment_currency: "INR", payment_amount: 349 },
  ]);
  expect(await releaseExpiredReservations([order])).toBe(false);
  expect((await dbManager.commerce.getEnrollmentById("hold"))?.status).toBe("PENDING_PAYMENT");
});
it("preserves a replacement checkout on the same enrolment", async () => {
  await dbManager.commerce.upsertOrder({ ...order, id: "replacement", expiresAt: new Date(Date.now() + 60000) });
  await releaseExpiredReservations([order]);
  expect((await dbManager.commerce.getEnrollmentById("hold"))?.status).toBe("PENDING_PAYMENT");
});
it("does not release on gateway failure or a concurrent payment", async () => {
  vi.mocked(cashfreeClient.getOrder).mockRejectedValueOnce(Error("offline"));
  expect(await releaseExpiredReservations([order])).toBe(false);
  await dbRouter.update("orders", order.id, { status: "PAID" }, "commerce");
  expect(await releaseExpiredReservations([order])).toBe(false);
});
