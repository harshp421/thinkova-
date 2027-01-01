import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenWAClient } from "../backend/notifications/openwa";
import {
  MicrosoftGraphMailer,
  sendEmail,
  validateEmailAddress,
  normalizeRecipients,
  buildGraphMailPayload,
} from "../backend/notifications/graph-mailer";
import { NotificationDispatcher } from "../backend/notifications/dispatcher";

describe("OpenWA WhatsApp Gateway Client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps loopback requests local and does not resend after an ambiguous timeout", async () => {
    const client = new OpenWAClient("fixture-key", "http://127.0.0.1:2785", "fixture");
    const fetchMock = vi.fn(async (url: string, options?: RequestInit) => {
      expect(new URL(url).origin).toBe("http://127.0.0.1:2785");
      if (options?.method === "POST") throw new DOMException("Timed out", "TimeoutError");
      return Response.json([{ id: "uuid", name: "fixture" }]);
    });
    vi.stubGlobal("fetch", fetchMock);
    expect(await client.sendText("9820143210", "Fixture")).toMatchObject({ status: "FAILED", retryable: false });
    expect(fetchMock.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
  });

  it("returns retry timing for throttling and treats a missing acknowledgement as uncertain", async () => {
    const client = new OpenWAClient("fixture-key", "https://openwa.example.test", "fixture");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json([{ id: "fixture" }]))
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "Retry-After": "90" } }))
      .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal("fetch", fetchMock);
    expect(await client.sendText("9820143210", "Fixture")).toMatchObject({ status: "FAILED", retryable: true, retryAfterMs: 90000 });
    expect(await client.sendText("9820143210", "Fixture")).toMatchObject({ status: "FAILED", messageId: "" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("reports unknown and unauthorized sessions as disconnected", async () => {
    const client = new OpenWAClient("fixture-key", "https://openwa.example.test", "fixture");
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json([{ id: "fixture" }]))
      .mockResolvedValueOnce(Response.json({ status: "pairing" }))
      .mockResolvedValueOnce(new Response("", { status: 403 })));
    expect(await client.getSessionStatus()).toMatchObject({ status: "DISCONNECTED", error: "UNKNOWN_SESSION_STATUS" });
    expect(await client.getSessionStatus()).toMatchObject({ status: "DISCONNECTED", error: "UNAUTHORIZED" });
  });

  it("formats Indian phone numbers into valid WhatsApp JIDs", () => {
    const client = new OpenWAClient();
    expect(client.formatChatId("9820143210")).toBe("919820143210@c.us");
    expect(client.formatChatId("+91 98201 43210")).toBe("919820143210@c.us");
    expect(client.formatChatId("919820143210")).toBe("919820143210@c.us");
    expect(client.formatChatId("98765-43210")).toBe("919876543210@c.us");
  });

  it("operates in simulation mode when no live API key is configured", async () => {
    const client = new OpenWAClient("");
    expect(client.isConfigured()).toBe(false);

    const result = await client.sendText("9820143210", "Hello parent! ThinkOva orientation starts this Saturday.");
    expect(result.status).toBe("SENT");
    expect(result.isSimulation).toBe(true);
    expect(result.recipientJid).toBe("919820143210@c.us");
    expect(result.messageId).toContain("sim_wa_");
  });

  it("reports simulation status when queried without API credentials", async () => {
    const client = new OpenWAClient("");
    const status = await client.getSessionStatus();
    expect(status.status).toBe("SIMULATION");
    expect(status.isSimulation).toBe(true);
    expect(status.sessionId).toBeDefined();
  });
});

describe("Microsoft Graph Mailer & Dispatcher Automation", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.restoreAllMocks();
  });

  it("1. Reports not configured when Azure environment variables are missing", () => {
    delete process.env.AZURE_TENANT_ID;
    delete process.env.AZURE_CLIENT_ID;
    delete process.env.AZURE_CLIENT_SECRET;

    const mailer = new MicrosoftGraphMailer();
    expect(mailer.isConfigured()).toBe(false);
    expect(mailer.getConfig()).toBeNull();

    const summary = mailer.getConfigSummary();
    expect(summary.configured).toBe(false);
    expect(summary.provider).toBe("Microsoft Graph API");
  });

  it("2. Parses Azure OAuth2 config correctly and masks secrets in summary", () => {
    process.env.AZURE_TENANT_ID = "00000000-1111-2222-3333-444444444444";
    process.env.AZURE_CLIENT_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    process.env.AZURE_CLIENT_SECRET = "super_secret_azure_client_secret_value";
    process.env.MAIL_SENDER = "info@thinkova.ai";

    const mailer = new MicrosoftGraphMailer();
    expect(mailer.isConfigured()).toBe(true);

    const cfg = mailer.getConfig();
    expect(cfg?.tenantId).toBe("00000000-1111-2222-3333-444444444444");
    expect(cfg?.clientId).toBe("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    expect(cfg?.sender).toBe("info@thinkova.ai");

    const summary = mailer.getConfigSummary();
    expect(summary.configured).toBe(true);
    expect(summary.tenantIdPrefix).toBe("00000000...");
    expect(summary.clientIdPrefix).toBe("aaaaaaaa...");
    expect(summary.sender).toBe("info@thinkova.ai");
    expect(JSON.stringify(summary)).not.toContain("super_secret_azure_client_secret_value");
  });

  it("verifies connection handling when unconfigured or invalid", async () => {
    delete process.env.AZURE_TENANT_ID;
    const mailer = new MicrosoftGraphMailer();
    const result = await mailer.verifyConnection();

    expect(result.success).toBe(false);
    expect(result.message).toContain("Microsoft Graph API credentials not configured");
  });

  describe("Pre-checking Acceptors & Normalizers", () => {
    it("validates RFC email addresses correctly", () => {
      expect(validateEmailAddress("principal@school.edu")).toBe(true);
      expect(validateEmailAddress("parent.kumar+test@gmail.com")).toBe(true);
      expect(validateEmailAddress("invalid-email-without-at")).toBe(false);
      expect(validateEmailAddress("")).toBe(false);
      expect(validateEmailAddress("missing-domain@.com")).toBe(false);
    });

    it("normalizes single string, comma-separated strings, and arrays into Graph format", () => {
      expect(normalizeRecipients("principal@dps.edu")).toEqual([
        { emailAddress: { address: "principal@dps.edu" } },
      ]);

      expect(normalizeRecipients("a@thinkova.ai, b@thinkova.ai, invalid-email")).toEqual([
        { emailAddress: { address: "a@thinkova.ai" } },
        { emailAddress: { address: "b@thinkova.ai" } },
      ]);

      expect(
        normalizeRecipients([
          "c@thinkova.ai",
          { emailAddress: { address: "d@thinkova.ai", name: "Coordinator" } },
        ]),
      ).toEqual([
        { emailAddress: { address: "c@thinkova.ai" } },
        { emailAddress: { address: "d@thinkova.ai", name: "Coordinator" } },
      ]);
    });

    it("throws clear validation error when recipients are missing or invalid", () => {
      expect(() =>
        buildGraphMailPayload({
          to: "invalid-email-address",
          subject: "Test",
          html: "<p>Hello</p>",
        }),
      ).toThrow("Invalid or empty recipient email address(es)");
    });
  });

  describe("Re-framers & Payload Builder", () => {
    it("builds compliant Microsoft Graph sendMail payload", () => {
      const payload = buildGraphMailPayload({
        to: "principal@dps-pune.edu",
        subject: "Innovation & Capstone Program\n\r",
        html: "<h1>Welcome</h1><p>Eight-week program</p>",
        text: "Welcome: Eight-week program",
        cc: "coordinator@dps-pune.edu",
        replyTo: "partnerships@thinkova.ai",
        saveToSentItems: true,
      });

      expect(payload.saveToSentItems).toBe(true);
      expect(payload.message.subject).toBe("Innovation & Capstone Program");
      expect(payload.message.body.contentType).toBe("HTML");
      expect(payload.message.body.content).toContain("Eight-week program");
      expect(payload.message.toRecipients).toEqual([
        { emailAddress: { address: "principal@dps-pune.edu" } },
      ]);
      expect(payload.message.ccRecipients).toEqual([
        { emailAddress: { address: "coordinator@dps-pune.edu" } },
      ]);
      expect(payload.message.replyTo).toEqual([
        { emailAddress: { address: "partnerships@thinkova.ai" } },
      ]);
    });
  });

  it("3. Sends email via Microsoft Graph API client post endpoint", async () => {
    process.env.AZURE_TENANT_ID = "tenant-123";
    process.env.AZURE_CLIENT_ID = "client-456";
    process.env.AZURE_CLIENT_SECRET = "secret-789";
    process.env.MAIL_SENDER = "info@thinkova.ai";

    const mailer = new MicrosoftGraphMailer();
    const mockPost = vi.fn().mockResolvedValue({});
    const options = vi.fn().mockReturnValue({ post: mockPost });
    const mockApi = vi.fn().mockReturnValue({ middlewareOptions: options });

    vi.spyOn(mailer, "getClient").mockReturnValue({
      api: mockApi,
    } as unknown as ReturnType<typeof mailer.getClient>);

    const result = await mailer.sendEmail({
      to: "principal@bishop-school.edu",
      subject: "Pilot Cohort Exploration",
      htmlContent: "<p>Let's plan demo day</p>",
    });

    expect(result.success).toBe(true);
    expect(result.transport).toBe("MICROSOFT_GRAPH");
    expect(result.sender).toBe("info@thinkova.ai");
    expect(result.messageId).toContain("@thinkova.ai");
    expect(mockApi).toHaveBeenCalledWith("/users/info%40thinkova.ai/sendMail");
    expect(options).toHaveBeenCalledWith([expect.objectContaining({ maxRetries: 0 })]);
    expect(mockPost).toHaveBeenCalled();
  });

  it("4. sendEmail helper function dispatches correctly", async () => {
    process.env.AZURE_TENANT_ID = "tenant-123";
    process.env.AZURE_CLIENT_ID = "client-456";
    process.env.AZURE_CLIENT_SECRET = "secret-789";
    process.env.MAIL_SENDER = "info@thinkova.ai";

    const { graphMailer } = await import("../backend/notifications/graph-mailer");
    const mockSend = vi.fn().mockResolvedValue({
      success: true,
      messageId: "<graph-test-123@thinkova.ai>",
      sender: "info@thinkova.ai",
      sentAt: new Date(),
      recipientCount: 1,
      transport: "MICROSOFT_GRAPH" as const,
    });
    vi.spyOn(graphMailer, "sendEmail").mockImplementation(mockSend);

    const res = await sendEmail({
      to: "test-recipient@example.com",
      subject: "Test automated email from Thinkova",
      htmlContent: "<h3>Hello!</h3><p>Graph API email delivery is working.</p>",
    });

    expect(res.success).toBe(true);
    expect(res.messageId).toBe("<graph-test-123@thinkova.ai>");
  });

  it("5. NotificationDispatcher automatically routes emails via Microsoft Graph API", async () => {
    process.env.AZURE_TENANT_ID = "tenant-123";
    process.env.AZURE_CLIENT_ID = "client-456";
    process.env.AZURE_CLIENT_SECRET = "secret-789";
    process.env.MAIL_SENDER = "info@thinkova.ai";

    const { graphMailer } = await import("../backend/notifications/graph-mailer");
    vi.spyOn(graphMailer, "sendEmail").mockResolvedValue({
      success: true,
      messageId: "<graph-dispatched-777@thinkova.ai>",
      sender: "info@thinkova.ai",
      sentAt: new Date(),
      recipientCount: 1,
      transport: "MICROSOFT_GRAPH",
    });

    const dispatcher = new NotificationDispatcher();
    const emailRecord = await dispatcher.sendEmail({
      to: "sandeep@example.com",
      subject: "Milestone 4 Complete",
      html: "<p>Milestone 4 Verified</p>",
      text: "Milestone 4 Verified",
    });

    expect(emailRecord.status).toBe("SENT");
    expect(emailRecord.metadata?.transport).toBe("MICROSOFT_GRAPH");
    expect(emailRecord.metadata?.messageId).toBe("<graph-dispatched-777@thinkova.ai>");
    expect(emailRecord.metadata?.sender).toBe("info@thinkova.ai");
    expect(dispatcher.getEmailOutbox().length).toBe(1);
  });

  it("6. Generates dynamic Principal Outreach email template from school registry data", async () => {
    const { emailTemplates, formatPrincipalSalutation } = await import("../backend/templates/email-templates");

    expect(formatPrincipalSalutation("Priya Sharma", "Principal")).toBe("Dear Principal Sharma,");
    expect(formatPrincipalSalutation("Dr. Anita Desai", "Principal")).toBe("Dear Principal Dr. Anita Desai,");
    expect(formatPrincipalSalutation("Sunil Mehta", "Vice Principal")).toBe("Dear Vice Principal Mehta,");
    expect(formatPrincipalSalutation("Principal Priya Sharma")).toBe("Dear Principal Priya Sharma,");
    expect(formatPrincipalSalutation("", "Principal")).toBe("Dear Principal,");

    const email = emailTemplates.principalOutreach({
      principalName: "Priya Sharma",
      schoolName: "Delhi Public School, Pune",
      city: "Pune",
      role: "Principal",
      siteUrl: "https://www.thinkova.ai",
    });

    expect(email.subject).toContain("Delhi Public School, Pune");
    expect(email.html).toContain("Dear Principal Sharma,");
    expect(email.html).toContain("Delhi Public School, Pune");
    expect(email.html).toContain("https://www.thinkova.ai/images/email/principal-hero-student.png");
    expect(email.html).toContain("https://www.thinkova.ai/images/email/principal-case-study.jpg");
    expect(email.html).toContain("https://www.thinkova.ai/images/email/principal-generative-ai-girl.png");
    expect(email.html).toContain("Traditional thinking &rarr; Innovation thinking");
    expect(email.html).toContain("PILOT BATCHES THIS TERM");
    expect(email.html).toContain("Sumit Sharma");
    expect(email.html).toContain("+91 96066 26152");

    expect(email.text).toContain("Dear Principal Sharma,");
    expect(email.text).toContain("Delhi Public School, Pune");
    expect(email.text).toContain("Junior Innovators (Grades 5–8)");
  });
});
