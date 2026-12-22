import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CashfreeClient, CashfreeRefundNotFound } from "../backend/payments/cashfree";
import { dbManager } from "../backend/database/client";
import { defaultDispatcher } from "../backend/notifications/dispatcher";
import { seedDynamicTestData } from "./fixtures";
import crypto from "crypto";

describe("Cashfree Payment Gateway Integration", () => {
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    process.env = { ...originalEnv };
    delete process.env.CASHFREE_APP_ID;
    delete process.env.CASHFREE_SECRET_KEY;
    await seedDynamicTestData();
    defaultDispatcher.clearOutbox();
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("reuses the same Cashfree refund idempotency key and distinguishes a missing refund from a gateway outage", async () => {
    process.env.CASHFREE_APP_ID = "fixture-app";
    process.env.CASHFREE_SECRET_KEY = "fixture-key";
    const fetcher = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("timed out"))
      .mockResolvedValueOnce(Response.json({ order_id: "order", refund_id: "refund", refund_amount: 12, refund_status: "PENDING" }))
      .mockResolvedValueOnce(new Response("{}", { status: 404 }))
      .mockResolvedValueOnce(new Response("{}", { status: 502 }));
    vi.stubGlobal("fetch", fetcher);
    const client = new CashfreeClient();
    const request = { orderId: "order", refundId: "refund", refundAmount: 12 };
    await expect(client.createRefund(request)).rejects.toThrow("timed out");
    await expect(client.createRefund(request)).resolves.toMatchObject({ refundId: "refund", refundStatus: "PENDING" });
    const first = new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("x-idempotency-key");
    expect(first).toMatch(/^[a-f0-9-]{36}$/);
    expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get("x-idempotency-key")).toBe(first);
    await expect(client.getRefund("order", "refund")).rejects.toBeInstanceOf(CashfreeRefundNotFound);
    await expect(client.getRefund("order", "refund")).rejects.not.toBeInstanceOf(CashfreeRefundNotFound);
  });

  it("1. Rejects order creation when credentials are not yet defined", async () => {
    const client = new CashfreeClient();
    expect(client.isConfigured()).toBe(false);

    const summary = client.getConfigSummary();
    expect(summary.configured).toBe(false);
    expect(summary.mode).toBe("UNCONFIGURED");

    await expect(
      client.createOrder({
        orderId: "ord_cf_test_1",
        orderAmount: 4999,
        customer: {
          customerId: "usr_parent_01",
          customerName: "Sandeep Verma",
          customerEmail: "sandeep@example.com",
          customerPhone: "9876543210",
        },
      })
    ).rejects.toThrow("credentials are not configured");
  });

  it("2. Rejects order lookup when credentials are not configured", async () => {
    const client = new CashfreeClient();
    await expect(client.getOrder("ord_cf_test_1")).rejects.toThrow(
      "credentials are not configured"
    );
  });

  it("3. Creates live Cashfree order when credentials are provided", async () => {
    process.env.CASHFREE_APP_ID = "CF_APP_TEST_123456";
    process.env.CASHFREE_SECRET_KEY = "cf_sec_key_abcdef123456";
    process.env.CASHFREE_ENV = "SANDBOX";
    process.env.CASHFREE_SITE_URL = "https://sandbox.example.test";

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        order_id: "ord_live_99",
        cf_order_id: 887766,
        order_status: "ACTIVE",
        order_amount: 4999.0,
        order_currency: "INR",
        payment_session_id: "session_live_real_xyz",
      }),
    });
    vi.stubGlobal("fetch", mockFetch);

    const client = new CashfreeClient();
    expect(client.isConfigured()).toBe(true);

    const summary = client.getConfigSummary();
    expect(summary.configured).toBe(true);
    expect(summary.mode).toBe("SANDBOX");
    expect(summary.baseUrl).toBe("https://sandbox.cashfree.com/pg");

    const order = await client.createOrder({
      orderId: "ord_live_99",
      orderAmount: 4999,
      customer: {
        customerId: "usr_parent_01",
        customerName: "Sandeep Verma",
        customerEmail: "sandeep@example.com",
        customerPhone: "+919876543210",
      },
    });

    expect(order.orderId).toBe("ord_live_99");
    expect(order.cfOrderId).toBe("887766");
    expect(order.paymentSessionId).toBe("session_live_real_xyz");
    expect(order.checkoutUrl).toBe("https://payments-test.cashfree.com/order/#session_live_real_xyz");

    expect(mockFetch).toHaveBeenCalledWith(
      "https://sandbox.cashfree.com/pg/orders",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "x-client-id": "CF_APP_TEST_123456",
          "x-client-secret": "cf_sec_key_abcdef123456",
        }),
      })
    );
  });

  it("4. Verifies HMAC-SHA256 signature accurately and rejects tampered data and replay attacks", () => {
    const secret = "test_cashfree_secret_key";
    process.env.CASHFREE_SECRET_KEY = secret;
    const client = new CashfreeClient();

    const timestamp = Math.floor(Date.now() / 1000).toString();
    const rawBody = JSON.stringify({ type: "PAYMENT_SUCCESS_WEBHOOK", data: { order_id: "ord_101" } });

    const validSignature = crypto
      .createHmac("sha256", secret)
      .update(`${timestamp}${rawBody}`)
      .digest("base64");

    expect(client.verifyWebhookSignature(validSignature, rawBody, timestamp)).toBe(true);

    // Tampered payload
    const tamperedBody = JSON.stringify({ type: "PAYMENT_SUCCESS_WEBHOOK", data: { order_id: "ord_HACKED" } });
    expect(client.verifyWebhookSignature(validSignature, tamperedBody, timestamp)).toBe(false);

    // Replay attack: expired timestamp (> 5 minutes old)
    const expiredTimestamp = (Math.floor(Date.now() / 1000) - 305).toString();
    const expiredSignature = crypto
      .createHmac("sha256", secret)
      .update(`${expiredTimestamp}${rawBody}`)
      .digest("base64");
    expect(client.verifyWebhookSignature(expiredSignature, rawBody, expiredTimestamp)).toBe(false);
  });

  it("5. Updates order, payment, and enrollment status in dynamic DB", async () => {
    // 1. Create order
    const orderId = "ord_flow_test_1";
    await dbManager.commerce.upsertOrder({
      id: orderId,
      enrollmentId: "enr_01",
      userId: "usr_parent_01",
      orderType: "FULL_PAYMENT",
      amountInPaise: 499900,
      status: "AWAITING_PAYMENT",
      checkoutUrl: `https://thinkova.ai/checkout?orderId=${orderId}`,
      expiresAt: new Date(Date.now() + 3600000),
      createdAt: new Date(),
    });

    // 2. Process verified payment success update
    await dbManager.commerce.updateOrderStatus(orderId, "PAID");
    await dbManager.commerce.updateEnrollmentStatus("enr_01", "ENROLLED");
    await dbManager.commerce.upsertPayment({
      id: "pay_test_01",
      orderId,
      gateway: "CASHFREE",
      gatewayOrderId: "cf_order_99",
      gatewayPaymentId: "cf_pay_888",
      paymentMethod: "UPI",
      amountInPaise: 499900,
      status: "SUCCESS",
      paidAt: new Date(),
    });

    // Verify DB state
    const order = await dbManager.commerce.getOrderById(orderId);
    expect(order?.status).toBe("PAID");

    const enrollment = await dbManager.commerce.getEnrollmentById("enr_01");
    expect(enrollment?.status).toBe("ENROLLED");
  });
});
