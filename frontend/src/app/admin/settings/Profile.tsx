"use client";

import Link from "next/link";
import Image from "next/image";
import { ArrowRight, Pencil, Upload } from "lucide-react";
import { useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import { adminLocales, adminTimeZones, type AdminPreferences } from "@shared/lib/admin-preferences";
import { adminAreas, alertOptions, type AlertKey } from "@shared/lib/admin-settings";
import { useAdminPreferences } from "../AdminPreferences";
import s from "./settings.module.css";

export const endpoint = "/api/admin/settings";

export async function request<T>(url: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store", signal,
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "Settings are unavailable.");
  return data;
}

export function Card({ title, description, action, children, className = "" }: {
  title: string; description?: string; action?: ReactNode; children?: ReactNode; className?: string;
}) {
  return <section className={s.card + " " + className}>
    <div className={s.cardHeading}><div><h2>{title}</h2>{description && <p>{description}</p>}</div>{action}</div>
    {children}
  </section>;
}

export function Switch({ label, help, checked, disabled, onChange }: {
  label: string; help?: string; checked: boolean; disabled?: boolean; onChange?: (value: boolean) => void;
}) {
  return <label className={s.row}><span><strong>{label}</strong>{help && <small>{help}</small>}</span>
    <input className={s.switch} type="checkbox" role="switch" checked={checked} disabled={disabled}
      onChange={event => onChange?.(event.target.checked)} />
  </label>;
}

export function Status({ notice, error }: { notice?: string; error?: string }) {
  if (error) return <p className={s.error} role="alert">{error}</p>;
  if (notice) return <p className={s.notice} role="status">{notice}</p>;
  return null;
}

export function Avatar({ name, photo, large }: { name: string; photo?: string; large?: boolean }) {
  return <span className={s.avatar + (large ? " " + s.large : "")} aria-hidden="true">
    {photo ? <Image src={photo} alt="" width={large ? 72 : 34} height={large ? 72 : 34} unoptimized />
      : name.trim().slice(0, 1).toUpperCase() || "A"}
  </span>;
}

export function maskPhone(value: string) {
  return value.replace(/(\d)(?=(?:\D*\d){3,}$)/g, (digit, _match, offset) => offset < (value.startsWith("+") ? 6 : 2) ? digit : "•");
}

export function useAlerts() {
  const { preferences, save } = useAdminPreferences();
  const [pending, setPending] = useState<AlertKey>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function update(key: AlertKey, checked: boolean) {
    setPending(key); setError(""); setNotice("");
    try { await save({ alerts: { [key]: checked } }); setNotice("Preference saved."); }
    catch (problem) { setError((problem as Error).message); }
    finally { setPending(undefined); }
  }
  const render = ([key, label, help]: (typeof alertOptions)[number], description: string = help) =>
    <Switch key={key} label={label} help={description} checked={!!preferences.alerts[key]} disabled={!!pending}
      onChange={value => void update(key, value)} />;
  return { render, report: <Status notice={notice} error={error} /> };
}

export function Profile({ edit, security }: { edit: () => void; security: () => void }) {
  const { preferences, profile } = useAdminPreferences();
  const { render, report } = useAlerts();
  const [error, setError] = useState("");
  const name = preferences.displayName || profile?.fullName || profile?.username || "Administrator";
  const { areas, phone } = preferences.details;
  async function signOut() {
    try { await request("/api/auth/logout", {}); location.assign("/login-admin"); }
    catch { setError("Sign out failed. Please try again."); }
  }

  return <>
    <div className={s.columns}>
      <div className={s.stack}>
        <Card title="Admin profile" description="The details tutors and the operations team see about you"
          action={<button className={s.pill} onClick={edit}><Pencil size={15} /> Edit</button>}>
          <h3 className={s.profileName}>{name}</h3>
          <dl className={s.profileFields}><div><dt>Work email</dt><dd>{profile?.email || "—"}</dd></div>
            <div><dt>Phone number</dt><dd>{phone ? maskPhone(phone) : "—"}</dd></div></dl>
        </Card>
        <Card title="Access and role" description={profile?.adminRole ? "Your assigned admin role" : "What your administrator role lets you manage"}>
          <div className={s.row}><span><small className={s.upper}>Learners</small><strong>Create, edit and pause</strong></span><span className={s.badge}>Full access</span></div>
          <div className={s.row}><span><small className={s.upper}>Payments</small><strong>Review and approve</strong></span><span className={s.badge}>Access assigned</span></div>
          <p className={s.cardFoot}>Role changes are managed by the account owner in Team and roles.</p>
        </Card>
        <Card title="Admin details" description="Areas you handle day to day">
          {areas.length > 0 && <div className={s.chips}>{areas.map(area => <span key={area}>{area}</span>)}</div>}
          <p className={s.adminId}>Admin ID · {profile?.id || "—"}</p>
        </Card>
      </div>
      <div className={s.stack}>
        <Card title="Account and security" description="Keep your admin account protected">
          <dl className={s.securityEmail}><dt>Work email</dt><dd>{profile?.email || "—"}</dd></dl>
          <Switch label="Two-step verification" help="Extra sign-in protection" checked disabled />
          <button className={s.textButton + " " + s.cardFoot} onClick={security}>Change password <ArrowRight size={15} /></button>
        </Card>
        <Card title="Admin notifications" description="Choose the updates that reach you">
          {render(alertOptions[0], "Reschedules and other needs from tutors")}
          {render(alertOptions[1])}{render(alertOptions[2])}
          {preferences.alerts.dailySummary && <p className={s.cardFoot}>Daily summary · 8:00 AM</p>}
          {report}
        </Card>
        <Card title="Account actions" description="Manage your session">
          <div className={s.accountActions}><button className={s.textButton + " " + s.underlined} onClick={() => void signOut()}>Sign out of this device</button>
            <Link href="mailto:support@thinkova.in">Help and support <ArrowRight size={15} /></Link></div>
          <Status error={error} />
        </Card>
      </div>
    </div>
  </>;
}

export function EditProfile({ close, done }: { close: () => void; done: () => void }) {
  const { preferences, profile, save } = useAdminPreferences();
  const name = preferences.displayName || profile?.fullName || profile?.username || "";
  const [photo, setPhoto] = useState(preferences.details.photo);
  const [areas, setAreas] = useState(preferences.details.areas);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const field = (key: string) => String(data.get(key) ?? "");
    setBusy(true); setError("");
    try {
      await save({ displayName: field("name"), locale: field("locale") as AdminPreferences["locale"],
        timeZone: field("zone") as AdminPreferences["timeZone"], clock: field("clock") as AdminPreferences["clock"],
        details: { roleTitle: field("role"), phone: field("phone"), note: field("note"), areas, photo } });
      done();
    } catch (problem) { setError((problem as Error).message); }
    finally { setBusy(false); }
  }
  function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError("");
    if (!["image/png", "image/jpeg"].includes(file.type) || file.size > 2 * 1024 * 1024) {
      setError("Choose a JPG or PNG no larger than 2 MB."); return;
    }
    setReading(true);
    const reader = new FileReader();
    reader.onload = () => setPhoto(String(reader.result));
    reader.onerror = () => setError("The selected image could not be read.");
    reader.onloadend = () => setReading(false);
    reader.readAsDataURL(file);
  }

  return <form onSubmit={submit}>
    <Card className={s.detailCard} title="Profile details" description="Changes appear across the admin portal after you save.">
      <div className={s.photoRow}><Avatar name={name} photo={photo} large />
        <div><strong>Profile photo</strong><div className={s.inline}>
          <label className={s.pill}>Upload photo <Upload size={16} />
            <input className={s.visuallyHidden} type="file" aria-label="Upload photo" accept="image/png,image/jpeg" disabled={reading || busy} onChange={upload} />
          </label>
          <button type="button" className={s.textButton + " " + s.underlined} disabled={reading || busy || !photo} onClick={() => setPhoto("")}>Remove</button>
        </div><small>JPG or PNG, up to 2 MB.</small></div>
      </div>
      <div className={s.formGrid}>
        <label>Full name<input name="name" required minLength={2} maxLength={100} defaultValue={name} /></label>
        <label>Role title<input name="role" maxLength={80} defaultValue={preferences.details.roleTitle || profile?.adminRole || "Administrator"} /></label>
        <label>Work email<input value={profile?.email || ""} readOnly /><small>Managed by the account owner.</small></label>
        <label>Phone number<input name="phone" type="tel" maxLength={24} defaultValue={preferences.details.phone} /></label>
      </div>
      <fieldset className={s.areas}><legend>Areas you manage</legend><div className={s.inline}>{adminAreas.map(area =>
        <button type="button" key={area} className={s.pill} aria-pressed={areas.includes(area)} onClick={() => setAreas(current =>
          current.includes(area) ? current.filter(value => value !== area) : [...current, area])}>{area}</button>)}</div></fieldset>
      <label className={s.field}>Note for tutors<textarea name="note" maxLength={240} defaultValue={preferences.details.note} />
        <small>Shown to tutors in Admin messages. 240 characters max.</small></label>
      <label className={s.field}>Admin ID<input readOnly value={profile?.id || ""} /></label>
      <details className={s.regional}><summary>Regional format</summary><div className={s.formGrid}>
        <label>Locale<select name="locale" defaultValue={preferences.locale}>{adminLocales.map(value => <option key={value}>{value}</option>)}</select></label>
        <label>Time zone<select name="zone" defaultValue={preferences.timeZone}>{adminTimeZones.map(value => <option key={value}>{value}</option>)}</select></label>
        <label>Clock format<select name="clock" defaultValue={preferences.clock}><option value="12">12-hour</option><option value="24">24-hour</option></select></label>
      </div></details>
    </Card>
    <Status error={error} /><div className={s.actions}>
      <button type="button" className={s.pill} disabled={busy} onClick={close}>Cancel</button>
      <button className={s.primary} disabled={busy || reading}>{busy ? "Saving…" : "Save changes"}</button>
    </div>
  </form>;
}

export function Notifications() {
  const { render, report } = useAlerts();
  return <div className={s.columns}>
    <Card title="Alert preferences" description="Turn alerts on or off for this admin account">{alertOptions.slice(0, 6).map(item => render(item))}{report}</Card>
    <div className={s.stack}>
      <Card title="Email delivery" description="How alerts reach your inbox">{render(alertOptions[6])}{render(alertOptions[7])}
        <p className={s.cardFoot}>Sent at 8:00 AM · Mon–Sat</p></Card>
      <Card title="Quiet hours" description="Hold non-urgent alerts overnight">{render(alertOptions[8])}
        <p className={s.cardFoot}>Urgent payment failures still reach you.</p></Card>
    </div>
  </div>;
}

