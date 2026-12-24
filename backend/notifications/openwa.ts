import { retryAfterMs } from "./delivery";

/**
 * OpenWA (Open-Source WhatsApp API Gateway) Client Singleton
 * Connects LvlUp to self-hosted OpenWA instance for free automated WhatsApp messaging.
 */

export interface OpenWASendResult {
  messageId: string;
  status: "SENT" | "PENDING" | "FAILED";
  recipientJid: string;
  isSimulation: boolean;
  error?: string;
  retryable?: boolean;
  retryAfterMs?: number;
}

export interface OpenWASessionStatus {
  sessionId: string;
  status: "CONNECTED" | "WORKING" | "QR_READY" | "SCAN_QR_CODE" | "DISCONNECTED" | "STARTING" | "STOPPED" | "SIMULATION";
  phone?: string;
  isSimulation: boolean;
  error?: "UNAUTHORIZED" | "SESSION_NOT_FOUND" | "UNKNOWN_SESSION_STATUS" | "GATEWAY_UNAVAILABLE";
}

/**
 * Safely resolves environment variables with fallback.
 */
function getEnvFresh(key: string, defaultValue: string = ""): string {
  const envVal = process.env[key]?.trim();
  return envVal || defaultValue;
}

export class OpenWAClient {
  private baseUrl: string;
  private apiKey: string;
  private sessionId: string;
  private resolvedSessionId?: string;
  private resolvedSessionKey?: string;
  private readonly baseUrlOverride?: string;

  constructor(apiKey?: string, baseUrl?: string, sessionId?: string) {
    this.baseUrlOverride = baseUrl;
    this.apiKey = apiKey !== undefined ? apiKey : getEnvFresh("OPENWA_API_KEY", "");
    this.baseUrl = this.normalizeUrl(baseUrl || getEnvFresh("OPENWA_API_URL", "http://localhost:2785/api"));
    this.sessionId = sessionId || getEnvFresh("OPENWA_SESSION_ID", "thinkova-notifications");
  }

  private normalizeUrl(url: string): string {
    let clean = (url || "").trim().replace(/\/$/, "");
    if (!clean.endsWith("/api")) {
      clean = `${clean}/api`;
    }
    return clean;
  }

  private getBaseUrl(): string {
    return this.normalizeUrl(this.baseUrlOverride || getEnvFresh("OPENWA_API_URL", this.baseUrl));
  }

  private getApiKey(): string {
    if (this.apiKey !== undefined && this.apiKey !== "") return this.apiKey.trim();
    if (this.apiKey === "") return "";
    return getEnvFresh("OPENWA_API_KEY", "").trim();
  }

  private getSessionId(): string {
    if (this.sessionId !== undefined && this.sessionId !== "") return this.sessionId.trim();
    return getEnvFresh("OPENWA_SESSION_ID", "thinkova-notifications").trim();
  }

  private getCandidateBaseUrls(): string[] {
    return [this.getBaseUrl()];
  }

  /**
   * Automatically resolves session identifier from friendly name (e.g. "thinkova-notifications")
   */
  public async getActiveSessionId(): Promise<string> {
    const apiKey = this.getApiKey();
    const configuredSessionId = this.getSessionId();
    const sessionKey = JSON.stringify([this.getBaseUrl(), configuredSessionId]);
    if (this.resolvedSessionId && this.resolvedSessionKey === sessionKey) return this.resolvedSessionId;
    const candidates = this.getCandidateBaseUrls();

    for (const baseUrl of candidates) {
      try {
        const headers: Record<string, string> = {};
        if (apiKey) headers["X-API-Key"] = apiKey;
        const res = await fetch(`${baseUrl}/sessions`, {
          headers,
          signal: AbortSignal.timeout(3000),
          redirect: "error",
        });
        if (res.ok) {
          const raw: any = await res.json().catch(() => null);
          const list: any[] = Array.isArray(raw) ? raw : (raw && typeof raw === "object" ? [raw] : []);
          const found = list.find((s) => s.id === configuredSessionId || s.name === configuredSessionId);
          if (found) {
            // OpenWA session routes strictly require the session UUID id, NOT the name
            this.resolvedSessionId = found.id || found.name;
            this.resolvedSessionKey = sessionKey;
            this.baseUrl = baseUrl;
            return this.resolvedSessionId as string;
          }
        }
      } catch {
        // Try next candidate base URL
      }
    }

    return configuredSessionId;
  }

  /**
   * Returns true when real OpenWA API credentials are configured.
   */
  public isConfigured(): boolean {
    const key = this.getApiKey();
    return Boolean(key && key.length > 0);
  }

  /**
   * Formats Indian mobile numbers to WhatsApp JID format:
   * E.g. "+91 98201 43210" or "9820143210" -> "919820143210@c.us"
   */
  public formatChatId(phone: string): string {
    let digits = phone.replace(/\D/g, "");
    if (digits.length === 11 && digits.startsWith("0")) {
      digits = digits.slice(1);
    }
    if (digits.length === 10) {
      digits = `91${digits}`;
    }
    return `${digits}@c.us`;
  }

  /**
   * Dispatches text message via OpenWA REST API or Dynamic Simulation.
   */
  public async sendText(phone: string, text: string, idempotencyKey?: string): Promise<OpenWASendResult> {
    const chatId = this.formatChatId(phone);

    if (!this.isConfigured()) {
      // Dynamic Simulation Mode (for testing without Docker container running)
      console.info(`[OpenWA] [SIMULATION] Message dispatched to ${chatId}: "${text.slice(0, 50)}…"`);
      return {
        messageId: `sim_wa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        status: "SENT",
        recipientJid: chatId,
        isSimulation: true,
      };
    }

    const apiKey = this.getApiKey();
    const targetSessionId = await this.getActiveSessionId();
    const url = `${this.getBaseUrl()}/sessions/${encodeURIComponent(targetSessionId)}/messages/send-text`;
    const failure = { messageId: "", status: "FAILED" as const, recipientJid: chatId, isSimulation: false };
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (apiKey) headers["X-API-Key"] = apiKey;
      if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ chatId, text }),
        signal: AbortSignal.timeout(10000),
        redirect: "error",
      });

      if (!res.ok) {
        return { ...failure, error: `OpenWA HTTP ${res.status}`,
          retryable: res.status === 429, retryAfterMs: retryAfterMs(res.headers.get("Retry-After")) };
      }

      const data = await res.json().catch(() => null);
      const messageId = data?.id || data?.messageId || data?.data?.id || data?.data?.messageId;
      if (typeof messageId !== "string" || !messageId.trim())
        return { ...failure, error: "OpenWA acknowledgement did not contain a message ID." };
      return { messageId, status: "SENT", recipientJid: chatId, isSimulation: false };
    } catch (err: unknown) {
      const cause = (err as { cause?: { code?: string } })?.cause?.code;
      return { ...failure, error: "OpenWA request failed.", retryable: cause === "ECONNREFUSED" };
    }
  }

  /**
   * Dispatches media or document attachment (e.g. PDF curriculum or student milestone report).
   */
  public async sendMedia(
    phone: string,
    mediaUrl: string,
    filename: string,
    caption?: string
  ): Promise<OpenWASendResult> {
    const chatId = this.formatChatId(phone);

    if (!this.isConfigured()) {
      console.info(`[OpenWA] [SIMULATION] Document dispatched (${filename}) to ${chatId}`);
      return {
        messageId: `sim_media_${Date.now()}`,
        status: "SENT",
        recipientJid: chatId,
        isSimulation: true,
      };
    }

    const apiKey = this.getApiKey();
    const targetSessionId = await this.getActiveSessionId();
    const candidates = this.getCandidateBaseUrls();
    let lastError = "";

    for (const baseUrl of candidates) {
      const url = `${baseUrl}/sessions/${encodeURIComponent(targetSessionId)}/messages/send-media`;
      try {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (apiKey) headers["X-API-Key"] = apiKey;
        const res = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify({
            chatId,
            mediaUrl,
            filename,
            caption: caption || filename,
          }),
          signal: AbortSignal.timeout(15000),
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          throw new Error(`OpenWA HTTP ${res.status}: ${errText}`);
        }

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const data: any = await res.json().catch(() => ({}));
        this.baseUrl = baseUrl;
        return {
          messageId: data?.id || `wa_media_${Date.now()}`,
          status: "SENT",
          recipientJid: chatId,
          isSimulation: false,
        };
      } catch (err: unknown) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    return {
      messageId: "",
      status: "FAILED",
      recipientJid: chatId,
      isSimulation: false,
      error: lastError,
    };
  }

  /**
   * Retrieves active WhatsApp session health and connection status.
   */
  public async getSessionStatus(): Promise<OpenWASessionStatus> {
    const apiKey = this.getApiKey();
    const sessionId = this.getSessionId();

    if (!this.isConfigured()) {
      return {
        sessionId,
        status: "SIMULATION",
        isSimulation: true,
      };
    }

    const targetSessionId = await this.getActiveSessionId();
    const candidates = this.getCandidateBaseUrls();

    for (const baseUrl of candidates) {
      const url = `${baseUrl}/sessions/${encodeURIComponent(targetSessionId)}`;
      try {
        const headers: Record<string, string> = {};
        if (apiKey) headers["X-API-Key"] = apiKey;
        const res = await fetch(url, {
          headers,
          signal: AbortSignal.timeout(3000),
          redirect: "error",
        });
        if (res.status === 401 || res.status === 403) {
          return { sessionId: targetSessionId, status: "DISCONNECTED", isSimulation: false, error: "UNAUTHORIZED" };
        }
        if (res.status === 404) {
          this.resolvedSessionId = undefined;
          return { sessionId: targetSessionId, status: "DISCONNECTED", isSimulation: false, error: "SESSION_NOT_FOUND" };
        }
        if (res.ok) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const data: any = await res.json();
          this.baseUrl = baseUrl;
          const rawStatus = String(data?.status ?? "").toUpperCase();
          let mappedStatus: OpenWASessionStatus["status"] = "DISCONNECTED";
          if (rawStatus === "READY" || rawStatus === "WORKING" || rawStatus === "CONNECTED") {
            mappedStatus = "WORKING";
          } else if (rawStatus === "QR_READY" || rawStatus === "SCAN_QR_CODE") {
            mappedStatus = "QR_READY";
          } else if (rawStatus === "STARTING") {
            mappedStatus = "STARTING";
          } else if (rawStatus === "STOPPED") {
            mappedStatus = "STOPPED";
          } else if (!["DISCONNECTED", "FAILED", "AUTH_FAILURE"].includes(rawStatus)) {
            return { sessionId: targetSessionId, status: "DISCONNECTED", isSimulation: false, error: "UNKNOWN_SESSION_STATUS" };
          }

          return {
            sessionId: targetSessionId,
            status: mappedStatus,
            phone: data?.phone || data?.me?.id,
            isSimulation: false,
          };
        }
      } catch {
        // Try next candidate
      }
    }

    return { sessionId: targetSessionId, status: "DISCONNECTED", isSimulation: false, error: "GATEWAY_UNAVAILABLE" };
  }
}

export const openwaClient = new OpenWAClient();

