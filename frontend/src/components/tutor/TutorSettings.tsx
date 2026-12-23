"use client";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowRight, Pencil, Plus, Search, Trash2, Upload, X } from "lucide-react";
import s from "./TutorSettings.module.css";

const endpoint = "/api/tutor/settings";
const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const focusChoices = ["AI & machine learning", "Robotics & electronics", "Game design", "Product design"];
const preferences = [
  ["portfolio", "Portfolio submissions", "New and resubmitted work"],
  ["doubts", "Doubt clarification", "Learner questions and replies"],
  ["classes", "Calendar changes", "Class reminders and schedule updates"],
] as const;
type Pref = (typeof preferences)[number][0];
type Window = { day: number; start: string; end: string };
type Profile = {
  id: string;
  fullName: string;
  roleTitle: string;
  email: string;
  phone: string;
  bio: string;
  focus: string[];
  photo: string;
  subject: string;
  legacyAvailability: string;
  windows: Window[];
  preferences: Record<Pref, boolean>;
  read: string[];
  sessions: { current: boolean; label: string; expiresAt: string }[];
};
export type Activity = {
  id: string;
  kind: Pref | "update";
  title: string;
  detail: string;
  date: string;
  href: string;
};
export type Upcoming = { id: string; title: string; startsAt: string; batchCode?: string };
function subscribe(fn: () => void) {
  window.addEventListener("hashchange", fn);
  return () => window.removeEventListener("hashchange", fn);
}
const time = (value: string) =>
  new Date("2000-01-01T" + value + ":00").toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
const stamp = (value: string) =>
  new Date(value).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  });
async function json(url: string, init?: RequestInit) {
  const response = await fetch(url, { cache: "no-store", ...init });
  const body = await response.json();
  if (!response.ok) throw Error(body.error || "Unable to complete the request.");
  return body;
}
function Heading({ title, detail, trail }: { title: string; detail: string; trail?: ReactNode }) {
  return (
    <header>
      {trail && <p className={s.trail}>Tutor Portal / {trail}</p>}
      <h1>{title}</h1>
      <p>{detail}</p>
    </header>
  );
}
function Card({
  title,
  detail,
  action,
  children,
}: {
  title: string;
  detail?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className={s.card}>
      <div className={s.line}>
        <div>
          <h2>{title}</h2>
          {detail && <p>{detail}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}
function Dialog({ children, close }: { children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className={s.dialog}
      aria-labelledby="availability-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      {children}
    </dialog>
  );
}
function Preferences({
  profile,
  save,
  busy,
}: {
  profile: Profile;
  save: (key: Pref, value: boolean) => void;
  busy: boolean;
}) {
  return (
    <>
      {preferences.map(([key, label, description]) => (
        <label className={s.row} key={key}>
          <span>
            {label}
            <small>{description}</small>
          </span>
          <input
            className={s.switch}
            type="checkbox"
            role="switch"
            disabled={busy}
            checked={profile.preferences[key]}
            onChange={(e) => save(key, e.currentTarget.checked)}
          />
        </label>
      ))}
      <small>In-app notifications</small>
    </>
  );
}
function Availability({
  profile,
  close,
  save,
  busy,
  error,
}: {
  profile: Profile;
  close: () => void;
  save: (windows: Window[]) => void;
  busy: boolean;
  error: string;
}) {
  const [windows, set] = useState(profile.windows);
  const newWindow = (day: number) => ({ day, start: "09:00", end: "10:00" });
  return (
    <Dialog close={close}>
      <div className={s.line}>
        <h2 id="availability-title">Edit teaching availability</h2>
        <button type="button" className={s.link} aria-label="Close" onClick={close}>
          <X size={20} />
        </button>
      </div>
      <p>Update your recurring weekly teaching windows (IST).</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save(windows);
        }}
      >
        <b>Active teaching days</b>
        <div className={s.chips}>
          {days.map((day, index) => (
            <button
              key={day}
              type="button"
              aria-pressed={windows.some((w) => w.day === index)}
              onClick={() =>
                set((old) =>
                  old.some((w) => w.day === index)
                    ? old.filter((w) => w.day !== index)
                    : [...old, newWindow(index)],
                )
              }
            >
              {day.slice(0, 3)}
            </button>
          ))}
        </div>
        {windows.map((w, index) => (
          <fieldset key={index} className={s.window}>
            <div className={s.line}>
              <h3>{days[w.day]}</h3>
              <button
                type="button"
                className={s.link}
                aria-label={"Remove " + days[w.day] + " window"}
                onClick={() => set((old) => old.filter((_, i) => i !== index))}
              >
                <Trash2 size={18} />
              </button>
            </div>
            <div className={s.pair}>
              {(["start", "end"] as const).map((key) => (
                <label key={key}>
                  {key === "start" ? "Start time" : "End time"}
                  <input
                    type="time"
                    required
                    value={w[key]}
                    onChange={(e) => {
                      const value = e.currentTarget.value;
                      set((old) => old.map((entry, i) => (i === index ? { ...entry, [key]: value } : entry)));
                    }}
                  />
                </label>
              ))}
            </div>
          </fieldset>
        ))}
        <button
          type="button"
          disabled={windows.length >= 28}
          onClick={() => set((old) => [...old, newWindow(old.at(-1)?.day ?? 0)])}
        >
          <Plus size={18} />
          Add another time window
        </button>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className={s.primary} disabled={busy}>
            Save availability
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
const faqs = [
  [
    "How do I reschedule a class?",
    "Open Calendar, choose the class and select Edit timing to request a change.",
  ],
  [
    "Why is my recording still pending?",
    "Operations reviews recordings before publishing them. Check Class Recordings for published videos or contact operations for an update.",
  ],
  [
    "How do I review a resubmitted portfolio?",
    "Open Review Portfolio, select the submission and open Version history to see the latest work and previous feedback.",
  ],
  [
    "Can I change my teaching availability?",
    "Open Profile Settings and select Edit under Teaching availability. Times are saved in IST.",
  ],
  [
    "How do I reset my password?",
    "Open Password and 2-step to change your password. If you cannot sign in, use Forgot password on the sign-in page.",
  ],
];
export function TutorHelp() {
  const [search, setSearch] = useState("");
  const articles = faqs.filter((entry) =>
    entry.join(" ").toLowerCase().includes(search.trim().toLowerCase()),
  );
  const email = "support@thinkova.in";
  return (
    <div className={s.root}>
      <Heading
        title="Help and support"
        detail="Find quick answers or reach the operations team."
        trail="Help & Support"
      />
      <div className={s.columns}>
        <Card title="Common questions" detail="Short answers to what tutors ask most.">
          <label className={s.search}>
            <Search size={20} />
            <input
              type="search"
              aria-label="Search help articles"
              placeholder="Search help articles"
              value={search}
              onChange={(e) => setSearch(e.currentTarget.value)}
            />
          </label>
          {articles.map(([question, answer], i) => (
            <details key={question} open={search.trim() ? undefined : i === 0}>
              <summary>
                {question}
                <Plus size={20} />
              </summary>
              <p>{answer}</p>
            </details>
          ))}
          {!articles.length && <p>No matching help articles.</p>}
        </Card>
        <div className={s.stack}>
          <Card title="Contact operations">
            <div className={s.row}>
              <span>Email</span>
              <a href={"mailto:" + email}>{email}</a>
            </div>
            <div className={s.row}>
              <span>Hours</span>
              <b>Mon–Sat, 9:00 AM – 7:00 PM IST</b>
            </div>
            <a className={s.primary} href={"mailto:" + email}>
              Send a message <ArrowRight size={18} />
            </a>
            <a className={s.button} href={"mailto:" + email + "?subject=Tutor%20portal%20problem"}>
              Report a problem
            </a>
          </Card>
          <Card title="Quick links">
            {[
              ["profile", "Profile Settings"],
              ["profile/password", "Password and 2-step"],
              ["notifications", "Notifications"],
            ].map(([path, label]) => (
              <a key={path} className={s.quick} href={"#" + path}>
                {label} <ArrowRight size={18} />
              </a>
            ))}
          </Card>
        </div>
      </div>
    </div>
  );
}

export function TutorSettings({
  section,
  signOut,
  onProfile,
  activity = [],
  classes = [],
  feedError = "",
}: {
  section: "profile" | "notifications";
  signOut: () => void;
  onProfile: (profile: Profile) => void;
  activity?: Activity[];
  classes?: Upcoming[];
  feedError?: string;
}) {
  const path = useSyncExternalStore(
    subscribe,
    () => location.hash,
    () => "",
  );
  const [profile, setProfile] = useState<Profile>();
  const [draft, setDraft] = useState<Profile>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [available, showAvailability] = useState(false);
  const [password, setPassword] = useState("");
  const [extra, setExtra] = useState<Activity[]>([]);
  const [extraError, setExtraError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const photo = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    json(endpoint, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) {
          setProfile(value);
          onProfile(value);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("Unable to load tutor settings.");
      });
    return () => controller.abort();
  }, [refresh, onProfile]);
  useEffect(() => {
    setError("");
    setPassword("");
    window.scrollTo(0, 0);
  }, [path]);
  useEffect(() => {
    if (section !== "notifications") return;
    const controller = new AbortController();
    const sources = [
      json("/api/tutor/recordings", { signal: controller.signal }).then(({ recordings }) =>
        (recordings as { id: string; title: string; date: string; publishedAt?: string }[]).map((r) => ({
          id: "video-" + r.id,
          title: "Recording published",
          detail: r.title,
          date: r.publishedAt ?? r.date,
          href: "#recordings/" + encodeURIComponent(r.id),
          kind: "update" as const,
        })),
      ),
      json("/api/tutor/requests?kind=COURSE", { signal: controller.signal }).then((result) => {
        const rows = (Array.isArray(result) ? result : (result.items ?? [])) as {
          id: string;
          status: string;
          reviewedAt?: string;
          decisionNote?: string;
          course?: { title?: string };
        }[];
        return rows
          .filter((r) => r.reviewedAt)
          .map((r) => ({
            id: "request-" + r.id,
            title: r.status === "APPROVED" ? "Review approved" : "Changes requested",
            detail: [r.course?.title, r.decisionNote].filter(Boolean).join(" · "),
            date: r.reviewedAt!,
            href: "#course-builder/review",
            kind: "update" as const,
          }));
      }),
    ];
    void Promise.allSettled(sources).then((results) => {
      if (controller.signal.aborted) return;
      setExtra(results.flatMap((r) => (r.status === "fulfilled" ? r.value : [])));
      setExtraError(results.some((r) => r.status === "rejected"));
    });
    return () => controller.abort();
  }, [section, refresh]);
  async function save(body: object, after?: () => void) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await json(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (after) after();
      if (!("action" in body) || body.action !== "password") setRefresh((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to save.");
    } finally {
      setBusy(false);
    }
  }
  const pref = (key: Pref, value: boolean) =>
    void save({ action: "preferences", preferences: { [key]: value } });
  if (!profile)
    return (
      <div className={s.root}>
        <h1>{section === "profile" ? "Profile Settings" : "Notifications"}</h1>
        <p role="status">{error || "Loading…"}</p>
        {error && (
          <button
            onClick={() => {
              setError("");
              setRefresh((n) => n + 1);
            }}
          >
            Retry
          </button>
        )}
      </div>
    );
  const profileTrail = <a href="#profile">Profile Settings</a>;
  const messages = error && (
    <p role="alert" className={s.error}>
      {error}
    </p>
  );
  if (section === "notifications") {
    const entries = [...activity, ...extra]
      .filter((entry) => entry.kind === "update" || profile.preferences[entry.kind])
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
      .slice(0, 100);
    const unread = entries.filter((entry) => !profile.read.includes(entry.id));
    return (
      <div className={s.root}>
        <Heading
          title="Notifications"
          detail="Important updates about your classes, learners and portfolio reviews."
        />
        {messages}
        {(feedError || extraError) && <p role="status">Some activity sources are temporarily unavailable.</p>}
        <div className={s.columns}>
          <Card
            title="Recent activity"
            action={
              <button
                className={s.link}
                disabled={!unread.length || busy}
                onClick={() => void save({ action: "read", ids: unread.map((entry) => entry.id) })}
              >
                Mark all as read
              </button>
            }
          >
            {entries.map((entry) => (
              <a key={entry.id} href={entry.href} className={s.event}>
                <i>{entry.kind === "update" ? "U" : entry.kind[0]?.toUpperCase()}</i>
                <span>
                  <b>{entry.title}</b>
                  <small>{entry.detail}</small>
                </span>
                <span>
                  <small>{stamp(entry.date)}</small>
                  {!profile.read.includes(entry.id) && <em>Unread</em>}
                </span>
              </a>
            ))}
            {!entries.length && <p>No recent activity.</p>}
          </Card>
          <div className={s.stack}>
            <Card title="Delivery preferences" detail="Choose which updates you receive">
              <Preferences profile={profile} busy={busy} save={pref} />
            </Card>
            <Card title="Today" detail="Your upcoming teaching schedule">
              {classes.slice(0, 5).map((event) => (
                <a className={s.row} key={event.id} href={"#calendar/" + encodeURIComponent(event.id)}>
                  <span>
                    <b>{event.title}</b>
                    <small>
                      {stamp(event.startsAt)} {event.batchCode}
                    </small>
                  </span>
                </a>
              ))}
              {!classes.length && <p>No upcoming classes.</p>}
            </Card>
          </div>
        </div>
      </div>
    );
  }
  if (path === "#profile/edit") {
    const editable = draft ?? profile;
    function change(values: Partial<Profile>) {
      setDraft({ ...editable, ...values });
    }
    return (
      <div className={s.root}>
        <Heading
          title="Edit profile"
          detail="Update what learners and coordinators see about you."
          trail={
            <>
              {profileTrail} / <b>Edit profile</b>
            </>
          }
        />
        {messages}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const { fullName, roleTitle, phone, bio, focus, photo } = editable;
            void save({ action: "profile", fullName, roleTitle, phone, bio, focus, photo }, () => {
              onProfile(editable);
              setDraft(undefined);
              location.hash = "profile";
            });
          }}
        >
          <Card title="Profile details">
            <div className={s.photo}>
              <span
                className={s.avatar}
                style={editable.photo ? { backgroundImage: "url(" + editable.photo + ")" } : undefined}
              >
                {editable.photo ? "" : editable.fullName[0]}
              </span>
              <div>
                <b>Profile photo</b>
                <div className={s.chips}>
                  <button type="button" onClick={() => photo.current?.click()}>
                    Upload photo <Upload size={18} />
                  </button>
                  <button
                    type="button"
                    className={s.link}
                    disabled={!editable.photo}
                    onClick={() => change({ photo: "" })}
                  >
                    Remove
                  </button>
                </div>
                <small>JPG or PNG, up to 2 MB.</small>
              </div>
              <input
                hidden
                ref={photo}
                type="file"
                accept="image/png,image/jpeg"
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = "";
                  if (!file) return;
                  if (!["image/png", "image/jpeg"].includes(file.type) || file.size > 2 * 1024 * 1024) {
                    setError("Choose a JPG or PNG up to 2 MB.");
                    return;
                  }
                  const reader = new FileReader();
                  reader.onload = () => {
                    const value = String(reader.result);
                    setDraft((old) => ({ ...(old ?? editable), photo: value }));
                    setError("");
                  };
                  reader.readAsDataURL(file);
                }}
              />
            </div>
            <div className={s.pair}>
              <label>
                Full name
                <input
                  required
                  maxLength={100}
                  value={editable.fullName}
                  onChange={(e) => change({ fullName: e.currentTarget.value })}
                />
              </label>
              <label>
                Role title
                <input
                  maxLength={80}
                  value={editable.roleTitle}
                  onChange={(e) => change({ roleTitle: e.currentTarget.value })}
                />
              </label>
              <label>
                Work email
                <input readOnly value={editable.email} />
                <small>Managed by the operations team.</small>
              </label>
              <label>
                Phone number
                <input
                  type="tel"
                  maxLength={24}
                  value={editable.phone}
                  onChange={(e) => change({ phone: e.currentTarget.value })}
                />
              </label>
            </div>
            <b>Teaching focus</b>
            <div className={s.chips}>
              {focusChoices.map((choice) => (
                <button
                  type="button"
                  key={choice}
                  aria-pressed={editable.focus.includes(choice)}
                  onClick={() =>
                    change({
                      focus: editable.focus.includes(choice)
                        ? editable.focus.filter((x) => x !== choice)
                        : [...editable.focus, choice],
                    })
                  }
                >
                  {choice}
                </button>
              ))}
            </div>
            <label>
              Short bio
              <textarea
                maxLength={240}
                value={editable.bio}
                onChange={(e) => change({ bio: e.currentTarget.value })}
              />
              <small>240 characters max.</small>
            </label>
            <label>
              Tutor ID
              <input readOnly value={editable.id} />
            </label>
          </Card>
          <footer>
            <a className={s.button} href="#profile" onClick={() => setDraft(undefined)}>
              Cancel
            </a>
            <button className={s.primary} disabled={busy}>
              Save changes
            </button>
          </footer>
        </form>
      </div>
    );
  }
  if (path === "#profile/password") {
    const longEnough = password.length >= 10 && password === password.trim();
    const hasNumberAndSymbol = /\d/.test(password) && /[^\p{L}\p{N}\s]/u.test(password);
    return (
      <div className={s.root}>
        <Heading
          title="Password and 2-step"
          detail="Keep your tutor account protected."
          trail={
            <>
              {profileTrail} / <b>Password and 2-step</b>
            </>
          }
        />
        {messages}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const fields = new FormData(e.currentTarget);
            if (fields.get("confirm") !== password) {
              setError("The new passwords do not match.");
              return;
            }
            void save({ action: "password", current: fields.get("current"), next: password }, () =>
              location.assign("/login-tutor"),
            );
          }}
        >
          <div className={s.columns}>
            <Card title="Change password" detail="Use a password you do not use anywhere else.">
              <label>
                Current password
                <input
                  name="current"
                  type="password"
                  autoComplete="current-password"
                  required
                  maxLength={256}
                />
              </label>
              <label>
                New password
                <input
                  name="next"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={10}
                  maxLength={128}
                  value={password}
                  onChange={(e) => setPassword(e.currentTarget.value)}
                />
              </label>
              <progress
                aria-label="Password requirements met"
                max={2}
                value={Number(longEnough) + Number(hasNumberAndSymbol)}
              />
              <ul className={s.requirements}>
                <li>At least 10 characters with no spaces at either end {longEnough && "✓"}</li>
                <li>A number and a symbol {hasNumberAndSymbol && "✓"}</li>
                <li>Different from your last three passwords</li>
              </ul>
              <label>
                Confirm new password
                <input name="confirm" type="password" autoComplete="new-password" required maxLength={128} />
              </label>
            </Card>
            <div className={s.stack}>
              <Card title="Two-step verification">
                <p>Authenticator app and text message verification are unavailable for this portal.</p>
              </Card>
              <Card title="Signed-in devices">
                {profile.sessions.map((session, i) => (
                  <div className={s.row} key={i}>
                    <span>{session.label}</span>
                    {session.current && <em>This device</em>}
                  </div>
                ))}
                <button
                  type="button"
                  className={s.link}
                  disabled={busy || !profile.sessions.some((session) => !session.current)}
                  onClick={() => void save({ action: "sessions" })}
                >
                  Sign out of other devices <ArrowRight size={18} />
                </button>
              </Card>
            </div>
          </div>
          <footer>
            <a className={s.button} href="#profile">
              Cancel
            </a>
            <button className={s.primary} disabled={busy || !longEnough || !hasNumberAndSymbol}>
              Update password
            </button>
          </footer>
        </form>
      </div>
    );
  }
  return (
    <div className={s.root}>
      <Heading
        title="Profile Settings"
        detail="Manage your teaching profile, availability and account preferences."
      />
      {!available && messages}
      <div className={s.columns}>
        <div className={s.stack}>
          <Card
            title="Teaching profile"
            detail="The details learners and coordinators see about you"
            action={
              <a className={s.button} href="#profile/edit" onClick={() => setDraft(undefined)}>
                <Pencil size={16} /> Edit
              </a>
            }
          >
            <h3 className={s.name}>{profile.fullName}</h3>
            <div className={s.pair}>
              <div>
                <small>Work email</small>
                <p>{profile.email}</p>
              </div>
              <div>
                <small>Phone number</small>
                <p>{profile.phone ? profile.phone.replace(/\d(?=(?:\D*\d){3})/g, "•") : "Not added"}</p>
              </div>
            </div>
          </Card>
          <Card
            title="Teaching availability"
            detail="Your recurring weekly teaching windows (IST)"
            action={
              <button
                onClick={() => {
                  setError("");
                  showAvailability(true);
                }}
              >
                <Pencil size={16} /> Edit
              </button>
            }
          >
            {profile.windows.map((w, i) => (
              <div className={s.row} key={i}>
                <span>
                  <small>{days[w.day]}</small>
                  <b>
                    {time(w.start)} – {time(w.end)}
                  </b>
                </span>
                <em>Available</em>
              </div>
            ))}
            {!profile.windows.length && <p>{profile.legacyAvailability || "No teaching windows set."}</p>}
            <small>Operations can see changes to your availability.</small>
          </Card>
          <Card title="Professional details" detail="Your teaching focus">
            <div className={s.chips}>
              {(profile.focus.length ? profile.focus : profile.subject ? [profile.subject] : []).map((x) => (
                <em key={x}>{x}</em>
              ))}
            </div>
            <small>Tutor ID · {profile.id}</small>
          </Card>
        </div>
        <div className={s.stack}>
          <Card title="Account and security" detail="Keep your tutor account protected">
            <div className={s.row}>
              <span>
                <small>Work email</small>
                {profile.email}
              </span>
            </div>
            <div className={s.row}>
              <span>
                Two-step verification<small>Unavailable</small>
              </span>
            </div>
            <a className={s.quick} href="#profile/password">
              Change password <ArrowRight size={18} />
            </a>
          </Card>
          <Card title="Tutor notifications" detail="Choose the updates that reach you">
            <Preferences profile={profile} busy={busy} save={pref} />
          </Card>
          <Card title="Account actions" detail="Manage your session">
            <button className={s.link} onClick={signOut}>
              Sign out of this device
            </button>
            <a className={s.quick} href="#help">
              Contact operations support <ArrowRight size={18} />
            </a>
          </Card>
        </div>
      </div>
      {available && (
        <Availability
          profile={profile}
          busy={busy}
          error={error}
          close={() => showAvailability(false)}
          save={(windows) => void save({ action: "availability", windows }, () => showAvailability(false))}
        />
      )}
    </div>
  );
}
