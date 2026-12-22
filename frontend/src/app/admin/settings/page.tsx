"use client";

import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import type { RuleSection } from "@shared/lib/admin-settings";
import { AdminDashboard } from "../AdminDashboard";
import { useAdminPreferences } from "../AdminPreferences";
import { EditProfile, Notifications, Profile, Status } from "./Profile";
import Security from "./Security";
import Team from "./Team";
import Rules from "./Rules";
import s from "./settings.module.css";

const pages = {
  profile: ["Profile settings", "Manage your admin profile, access and account preferences."],
  edit: ["Edit profile", "Update what tutors and the operations team see about you."],
  security: ["Password and 2-step", "Keep your admin account protected."],
  notifications: ["Notification preferences", "Choose which admin alerts reach you and how they are delivered."],
  team: ["Team and roles", "Control who can sign in to the admin portal and what each role can do."],
  rules: ["Platform rules", "Set the defaults that operations and tutors follow across every batch."],
};
const tabs = [["profile", "Profile"], ["notifications", "Notifications"], ["team", "Team and roles"], ["rules", "Platform rules"]] as const;
type View = keyof typeof pages;
function selection() {
  const params = new URLSearchParams(window.location.search);
  const view = params.get("view") || "";
  return { view: (Object.hasOwn(pages, view) ? view : "profile") as View,
    section: (params.get("section") === "commerce" ? "commerce" : "classes") as RuleSection };
}

export default function AdminSettings() {
  const [{ view, section }, setSelection] = useState<{ view: View; section: RuleSection }>({ view: "profile", section: "classes" });
  const [invite, setInvite] = useState(false);
  const [notice, setNotice] = useState("");
  const { ready, error, profile } = useAdminPreferences();
  useEffect(() => {
    function sync() { setSelection(selection()); setInvite(false); setNotice(""); }
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  function open(next: View, group: RuleSection = "classes") {
    const query = new URLSearchParams();
    if (next !== "profile") query.set("view", next);
    if (next === "rules" && group === "commerce") query.set("section", group);
    history.pushState(null, "", "/admin/settings" + (query.size ? "?" + query : ""));
    setSelection({ view: next, section: group }); setInvite(false); setNotice("");
  }
  const detail = view === "edit" || view === "security";
  const [title, subtitle] = pages[view];

  return <AdminDashboard activePath="/admin/settings" module={<main id="main" className={s.page}>
    <header className={s.header}>
      <div>{(detail || view === "team" || view === "rules") && <div className={s.breadcrumb}>
        <button onClick={() => open("profile")}>Settings and access</button><span aria-hidden="true">/</span>
        {detail && <><button onClick={() => open("profile")}>Profile settings</button><span aria-hidden="true">/</span></>}
        <strong>{title}</strong>
      </div>}
        <h1>{title}</h1><p>{subtitle}</p>
      </div>
      {view === "team" && <button className={s.primary} disabled={!profile || !!profile.adminRole}
        onClick={() => setInvite(true)}><Plus size={17} /> Invite admin</button>}
    </header>
    {!detail && <nav className={s.tabs} aria-label="Settings sections">{tabs.map(([key, label]) =>
      <button key={key} aria-current={view === key ? "page" : undefined} onClick={() => open(key)}>{label}</button>)}</nav>}
    <Status error={error} notice={notice} />
    {!ready && !error && <p role="status">Loading settings…</p>}
    {ready && <>
      {view === "profile" && <Profile edit={() => open("edit")} security={() => open("security")} />}
      {view === "edit" && <EditProfile close={() => open("profile")} done={() => { open("profile"); setNotice("Profile saved."); }} />}
      {view === "security" && <Security close={() => open("profile")} />}
      {view === "notifications" && <Notifications />}
      {view === "team" && <Team invite={invite} close={() => setInvite(false)} ownProfile={() => open("edit")} />}
      {view === "rules" && <Rules key={section} section={section} open={group => open("rules", group)} team={() => open("team")} />}
    </>}
  </main>} />;
}
