import { vi } from "vitest";
import { graphMailer } from "../backend/notifications/graph-mailer";
import { openwaClient } from "../backend/notifications/openwa";

// Exercise the real dispatcher and delivery ledger with offline provider acknowledgements.
export function mockNotificationProviders() {
  vi.spyOn(graphMailer, "isConfigured").mockReturnValue(true);
  vi.spyOn(graphMailer, "sendEmail").mockImplementation(async () => ({
    success: true, messageId: crypto.randomUUID(), sender: "sender@example.test",
    sentAt: new Date(), recipientCount: 1, transport: "MICROSOFT_GRAPH",
  }));
  vi.spyOn(openwaClient, "isConfigured").mockReturnValue(true);
  vi.spyOn(openwaClient, "sendText").mockImplementation(async phone => ({
    messageId: crypto.randomUUID(), recipientJid: openwaClient.formatChatId(phone),
    status: "SENT", isSimulation: false,
  }));
}
