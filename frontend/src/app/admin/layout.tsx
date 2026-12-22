import type { ReactNode } from "react";
import { AdminPreferencesProvider } from "./AdminPreferences";

export default function AdminLayout({ children }: { children: ReactNode }) {
  return <AdminPreferencesProvider>{children}</AdminPreferencesProvider>;
}
