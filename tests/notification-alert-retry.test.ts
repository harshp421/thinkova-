import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { dbRouter } from "../backend/database/router/db-router";
import { MongoDatabaseDriver } from "../backend/database/drivers/mongo-driver";
import { deliverOnce } from "../backend/notifications/delivery";

const mocks = vi.hoisted(() => ({ send: vi.fn(), mark: vi.fn() }));
vi.mock("@backend/database/client", () => ({ dbManager: { commerce: { markAlertSent: mocks.mark } } }));
vi.mock("../backend/notifications/dispatcher", () => ({ defaultDispatcher: { sendEmail: mocks.send } }));
vi.mock("../backend/aggregators", () => ({ preAggregators: {} }));
import { abandonedCartJob } from "../backend/jobs/abandoned-cart-job";
import { paymentFailureJob } from "../backend/jobs/payment-failure-job";

beforeEach(() => { mocks.send.mockReset(); mocks.mark.mockReset(); });
afterEach(() => vi.useRealTimers());

it.each([abandonedCartJob, paymentFailureJob])("keeps failed and simulated alerts retryable: $id", async job => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const record = { orderId: randomUUID(), parentName: "Test parent", parentEmail: "test@example.test", parentPhone: "", studentName: "Learner", schoolName: "Test school", seatsRemaining: 2, checkoutUrl: "https://example.test", holdExpiresAt: "10:00", createdAt: new Date(), amount: "349", failureReason: "Test", retryUrl: "https://example.test" };
  const context = { jobId: job.id, runId: "test", attempt: 1 } as Parameters<typeof job.handler>[1];
  mocks.send.mockResolvedValueOnce({ status: "FAILED", metadata: { retryable: true, retryAfterMs: 120_000 } });
  expect((await job.handler([record], context)).recordsProcessed).toBe(0);
  expect((await job.handler([record], context)).recordsProcessed).toBe(0);
  expect(mocks.send).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + 120_000);
  mocks.send.mockResolvedValueOnce({ status: "SENT", metadata: { deliveredLive: false } });
  expect((await job.handler([record], context)).recordsProcessed).toBe(0);
  expect(mocks.mark).not.toHaveBeenCalled();
  vi.setSystemTime(Date.now() + 120_000);
  mocks.send.mockResolvedValueOnce({ status: "SENT", metadata: { deliveredLive: true } });
  expect((await job.handler([record], context)).recordsProcessed).toBe(1);
  expect(mocks.mark).toHaveBeenCalledTimes(1);
});

const mongoUri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
it.skipIf(!mongoUri)("claims concurrent delivery once and replays only a definitively rejected channel in isolated MongoDB", async () => {
  if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/.test(mongoUri!))
    throw new Error("Use the disposable loopback MongoDB fixture.");
  const driver = new MongoDatabaseDriver(mongoUri!.replace("thinkova_class_test", "thinkova_notify_" + randomUUID().replaceAll("-", "")));
  dbRouter.registerDriver("notify-fixture", driver);
  dbRouter.setDomainRoute("commerce", "notify-fixture");
  try {
    const accepted = vi.fn(async () => ({ status: "SENT", metadata: { deliveredLive: true } }));
    const rejected = vi.fn(async () => ({ status: "FAILED", metadata: { retryable: true } }));
    await Promise.all(Array.from({ length: 8 }, () => deliverOnce("deliveries", "email", accepted)));
    expect(accepted).toHaveBeenCalledTimes(1);
    await deliverOnce("deliveries", "wa", rejected);
    await deliverOnce("deliveries", "wa", accepted);
    expect(accepted).toHaveBeenCalledTimes(1);
    await dbRouter.update("deliveries", "wa", { retryAt: new Date(0) }, "commerce");
    const [sent, alreadySent] = await Promise.all([
      deliverOnce("deliveries", "wa", accepted), deliverOnce("deliveries", "email", accepted),
    ]);
    expect([sent, alreadySent]).toEqual(["SENT", "ALREADY_SENT"]);
    const timeout = vi.fn(async () => ({ status: "FAILED" }));
    await deliverOnce("deliveries", "uncertain", timeout);
    await deliverOnce("deliveries", "uncertain", accepted);
    expect(await dbRouter.get("deliveries", "uncertain", "commerce")).toMatchObject({ status: "REVIEW" });
    expect(accepted).toHaveBeenCalledTimes(2);
  } finally {
    dbRouter.setDomainRoute("commerce", "memory");
    await driver.withDatabase(db => db.dropDatabase());
    await driver.disconnect();
  }
});
