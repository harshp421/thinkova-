export const adminLocales = ["en-IN", "en-GB", "en-US"] as const;
export const adminTimeZones = ["Asia/Kolkata", "UTC", "Europe/London", "America/New_York", "America/Los_Angeles", "Asia/Singapore", "Asia/Dubai", "Australia/Sydney"] as const;

import type { AlertKey } from "./admin-settings";
import { notificationDefaults } from "./admin-settings";

export type AdminPreferences = {
  displayName: string;
  locale: (typeof adminLocales)[number];
  timeZone: (typeof adminTimeZones)[number];
  clock: "12" | "24";
  alerts: Pick<Record<AlertKey, boolean>, "ordersDue" | "refundsDue" | "batchesDue"> & Partial<Record<AlertKey, boolean>>;
  details: { roleTitle: string; phone: string; areas: string[]; note: string; photo: string };
};

export const defaultAdminPreferences: AdminPreferences = {
  displayName: "",
  locale: "en-IN",
  timeZone: "Asia/Kolkata",
  clock: "12",
  alerts: notificationDefaults,
  details: { roleTitle: "", phone: "", areas: [], note: "", photo: "" },
};
