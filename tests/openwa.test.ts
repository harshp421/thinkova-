import { afterEach, describe, it, expect, vi } from "vitest";
import { OpenWAClient } from "../backend/notifications/openwa";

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

