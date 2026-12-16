import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { dbManager } from "../backend/database/client";
import { POST as login } from "../backend/app/api/auth/login/route";
import { graphMailer } from "../backend/notifications/graph-mailer";
import { smtpMailer } from "../backend/notifications/smtp";
import { defaultDispatcher } from "../backend/notifications/dispatcher";
import { isStorageInterruption } from "../backend/recordings/source-worker";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it("keeps internal connection errors out of the login response", async () => {
  vi.spyOn(dbManager.commerce, "getUserByEmail").mockRejectedValue(new Error("private database hostname"));
  const result = await login(new NextRequest("https://example.test/api/auth/login", {
    method: "POST", body: JSON.stringify({ email: "test@example.test" }),
  }));
  expect(result.status).toBe(503);
  expect(await result.text()).not.toContain("private database hostname");
});

it("checks the mailbox after authentication", async () => {
  vi.spyOn(graphMailer, "getConfig").mockReturnValue({ sender: "test@example.test" } as never);
  const get = vi.fn().mockRejectedValue({ code: "MailboxNotEnabledForRESTAPI" });
  vi.spyOn(graphMailer, "getClient").mockReturnValue({ api: () => ({ get }) } as never);
  expect(await graphMailer.verifyConnection()).toMatchObject({ success: false, message: expect.stringContaining("Exchange Online") });
  expect(get).toHaveBeenCalledOnce();
});

it("uses a configured backup only after explicit rejection", async () => {
  vi.stubEnv("ENABLE_EMAIL_FAILOVER", "true");
  vi.spyOn(graphMailer, "isConfigured").mockReturnValue(true);
  vi.spyOn(graphMailer, "sendEmail").mockRejectedValueOnce({ code: "MailboxNotEnabledForRESTAPI" })
    .mockRejectedValue(new Error("timeout"));
  vi.spyOn(smtpMailer, "isConfigured").mockReturnValue(true);
  const backup = vi.spyOn(smtpMailer, "sendMail").mockResolvedValue({ messageId: "mock" } as never);
  const payload = { to: "test@example.test", subject: "Welcome", html: "Hello", text: "Hello" };
  expect(await defaultDispatcher.sendEmail(payload)).toMatchObject({ status: "SENT", metadata: { transport: "SMTP" } });
  expect((await defaultDispatcher.sendEmail(payload)).status).toBe("FAILED");
  expect(backup).toHaveBeenCalledOnce();
});

it("distinguishes database interruptions from corrupt media", () => {
  expect(isStorageInterruption(Object.assign(new Error(), { name: "MongoNetworkError" }))).toBe(true);
  expect(isStorageInterruption(new Error("Invalid MP4"))).toBe(false);
});
