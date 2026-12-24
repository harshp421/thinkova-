"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { defaultAdminPreferences, type AdminPreferences } from "@shared/lib/admin-preferences";

export type AdminProfile = { id: string; fullName?: string; username: string; email: string; createdAt?: string; adminRole?: string };
export type AdminSidebarSummary = {
  name: string;
  todayCount: number;
  live: number;
  upcoming: number;
  completed: number;
  refundsDue: number;
};
type AdminPreferencesPatch = Partial<Omit<AdminPreferences, "alerts">> & { alerts?: Partial<AdminPreferences["alerts"]> };

const endpoint = "/api/admin/settings";
const Context = createContext<{
  preferences: AdminPreferences;
  profile: AdminProfile | null;
  sidebar: AdminSidebarSummary | null;
  syncSidebar: (summary: AdminSidebarSummary) => void;
  ready: boolean;
  error: string;
  save: (changes: AdminPreferencesPatch) => Promise<void>;
}>({
  preferences: defaultAdminPreferences, profile: null, sidebar: null, syncSidebar: () => {}, ready: false, error: "",
  save: async () => {},
});

export function AdminPreferencesProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState(defaultAdminPreferences);
  const [profile, setProfile] = useState<AdminProfile | null>(null);
  const [sidebar, setSidebar] = useState<AdminSidebarSummary | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const syncSidebar = useCallback((summary: AdminSidebarSummary) => setSidebar(summary), []);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(endpoint, { signal: controller.signal, cache: "no-store" }).then(async response => {
      if (!response.ok) throw Error("Admin settings could not be loaded.");
      const data = await response.json();
      if (!controller.signal.aborted) {
        setPreferences(data.preferences);
        setProfile(data.profile);
        setReady(true);
      }
    }).catch(() => { if (!controller.signal.aborted) setError("Admin settings could not be loaded."); });
    void fetch("/api/admin/home?sidebar=1", { signal: controller.signal, cache: "no-store" }).then(async response => {
      if (!response.ok) return;
      const data = await response.json();
      if (!controller.signal.aborted && typeof data.todayCount === "number") {
        setSidebar({
          name: data.name || "Admin",
          todayCount: data.todayCount,
          live: data.live ?? 0,
          upcoming: data.upcoming ?? 0,
          completed: data.completed ?? 0,
          refundsDue: data.alerts?.refundsDue ?? 0,
        });
      }
    }).catch(() => {});
    return () => controller.abort();
  }, []);

  async function save(changes: AdminPreferencesPatch) {
    const response = await fetch(endpoint, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(changes) });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || "Settings could not be saved.");
    const saved: AdminPreferences = data.preferences;
    setPreferences(current => ({
      ...current,
      ...Object.fromEntries(Object.keys(changes).filter(key => key !== "alerts")
        .map(key => [key, saved[key as keyof AdminPreferences]])),
      alerts: { ...current.alerts, ...Object.fromEntries(Object.keys(changes.alerts ?? {})
        .map(key => [key, saved.alerts[key as keyof AdminPreferences["alerts"]]])) },
    }));
  }

  return <Context.Provider value={{ preferences, profile, sidebar, syncSidebar, ready, error, save }}>{children}</Context.Provider>;
}

export const useAdminPreferences = () => useContext(Context);

export function useAdminFormat() {
  const { preferences } = useAdminPreferences();
  const { locale, timeZone, clock } = preferences;
  return {
    date: (value: string | Date, options: Intl.DateTimeFormatOptions) => {
      const instant = new Date(value);
      if (!Number.isFinite(+instant)) return "—";
      const dateOnly = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
      return new Intl.DateTimeFormat(locale, {
        timeZone: dateOnly ? "UTC" : timeZone,
        ...(options.hour || options.timeStyle ? { hourCycle: clock === "12" ? "h12" : "h23" } : {}), ...options,
      }).format(instant);
    },
    money: (paise: number) => new Intl.NumberFormat(locale, {
      style: "currency", currency: "INR", minimumFractionDigits: paise % 100 ? 2 : 0,
    }).format(paise / 100),
  };
}

export function useAdminRecordFormat() {
  const { date, money } = useAdminFormat();
  return { money, date: (value?: string, full = false) => value ? date(value, {
    day: "numeric", month: "short", ...(full ? { year: "numeric" } : {}),
  }) : "—" };
}

