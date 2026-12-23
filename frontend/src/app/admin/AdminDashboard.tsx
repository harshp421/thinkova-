"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState, useRef } from "react";
import {
  Award,
  Banknote,
  BookOpen,
  CalendarDays,
  CircleHelp,
  CirclePlay,
  House,
  MessageSquare,
  Search,
  Settings,
  UserRound,
  Users,
  Video,
  X,
} from "lucide-react";
import css from "./dashboard.module.css";
import Learners from "./learners/Learners";

type Home = {
  name: string;
  revenue: number;
  active: number;
  recent: number;
  todayCount: number;
  live: number;
  upcoming: number;
  alerts: { ordersDue: number; refundsDue: number; batchesDue: number };
  enrollments: {
    studentId: string;
    id: string;
    name?: string;
    course: string;
    batch?: string;
    enrolledAt: string;
    amount?: number;
    status: string;
    installmentBalanceInPaise?: number;
    installment2Paid?: boolean;
  }[];
  classes: {
    id: string;
    title: string;
    course: string;
    tutor?: string;
    students?: number;
    startsAt: string;
    endsAt: string;
  }[];
};
type SearchItem = { label: string; module: string; id: string };
type Panel = { title: string; resource?: string; params?: string };
const time = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Date(date).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", ...options });
const clock = (date: string) =>
  time(date, { hour: "numeric", minute: "2-digit", hour12: true }).toUpperCase();
const money = (paise: number) => "₹" + (paise / 100).toLocaleString("en-IN");
const nav = [
  [House, "Dashboard", "/admin"],
  [UserRound, "Learners", "/admin/learners"],
  [CalendarDays, "Batches and schedule", "/admin/batches"],
  [Users, "Tutors", "/admin/tutors"],
  [BookOpen, "Course Builder", "/admin/course-reviews"],
  [CirclePlay, "Class recordings", "/admin/recordings"],
  [MessageSquare, "Feedback", "assessments"],
  [Banknote, "Payments", "/admin/payments"],
  [Award, "Certification", "progress"],
] as const;

async function get(path: string, signal: AbortSignal) {
  const r = await fetch("/api/admin/" + path, { signal, cache: "no-store" });
  if (r.status === 401) location.assign("/login-admin");
  if (!r.ok) throw new Error("Unable to load records. Please retry.");
  return r.json();
}

function Records({ panel, close }: { panel: Panel; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [records, setRecords] = useState<Record<string, unknown>[]>([]);
  const [cursor, next] = useState("");
  const [more, setMore] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    if (!panel.resource) return;
    const abort = new AbortController();
    const query = new URLSearchParams(panel.params);
    if (cursor) query.set("cursor", cursor);
    get(panel.resource + "?" + query, abort.signal)
      .then((data) => {
        setRecords((prev) => (cursor ? [...prev, ...data.items] : data.items));
        setMore(data.nextCursor);
        setNotice(data.items.length ? "" : "No records yet.");
      })
      .catch(() => {
        if (!abort.signal.aborted) setNotice("Records unavailable.");
      });
    return () => abort.abort();
  }, [panel, cursor]);
  async function invite(email: string) {
    setBusy(true);
    setNotice("");
    try {
      const r = await fetch("/api/admin/admin-invites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await r.json();
      setNotice(r.ok ? "Invitation sent to " + email : data.error || "Unable to invite this administrator.");
    } catch {
      setNotice("Unable to send the invitation.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog ref={dialog} onClose={close} className={css.dialog}>
      <header>
        <h2>{panel.title}</h2>
        <button aria-label="Close" onClick={close}>
          <X />
        </button>
      </header>
      {!panel.resource && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void invite(String(new FormData(e.currentTarget).get("email")));
          }}
        >
          <p>Invite a full administrator. They will receive a private setup link valid for 24 hours.</p>
          <label>
            Work email
            <input name="email" type="email" required />
          </label>
          <button disabled={busy} className={css.orange}>
            Send admin invite
          </button>
          <Link href="/admin/schools">Manage schools →</Link>
          <button
            type="button"
            onClick={async () => {
              if ((await fetch("/api/auth/logout", { method: "POST" })).ok) location.assign("/login-admin");
              else setNotice("Sign out failed.");
            }}
          >
            Sign out
          </button>
        </form>
      )}
      {panel.resource === "batches" && <Link href="/admin/calendar">Open class calendar →</Link>}
      {panel.resource === "progress" && <p>Review course completion for certificate eligibility.</p>}
      {records.map((row, i) => (
        <dl key={i}>
          {Object.entries(row)
            .filter(([, v]) => v != null)
            .map(([k, v]) => (
              <div key={k}>
                <dt>{k.replace(/([A-Z])/g, " $1")}</dt>
                <dd>
                  {k.endsWith("InPaise")
                    ? money(Number(v))
                    : k.endsWith("At")
                      ? time(String(v), { dateStyle: "medium" })
                      : String(v)}
                </dd>
              </div>
            ))}
        </dl>
      ))}
      {more && <button onClick={() => next(more)}>Load more</button>}
      <p role="status">{notice}</p>
    </dialog>
  );
}

export function AdminDashboard({ learners = false, module, activePath }: { learners?: boolean; module?: import("react").ReactNode; activePath?: string }) {
  const [home, update] = useState<Home>();
  const [error, fail] = useState(false);
  const [panel, open] = useState<Panel>();
  const [query, search] = useState("");
  const [results, show] = useState<SearchItem[]>();
  const [searchError, setSearchError] = useState(false);
  const [all, expand] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    function refresh() {
      if (!document.hidden)
        get("home", abort.signal)
          .then((data) => {
            update(data);
            fail(false);
          })
          .catch(() => {
            if (!abort.signal.aborted) fail(true);
          });
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      abort.abort();
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  useEffect(() => {
    if (!query.trim()) return;
    const abort = new AbortController();
    const timer = setTimeout(
      () =>
        get("home?q=" + encodeURIComponent(query.trim()), abort.signal)
          .then((data) => show(data.results))
          .catch(() => {
            if (!abort.signal.aborted) setSearchError(true);
          }),
      250,
    );
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [query]);
  if (error || !home)
    return (
      <main className={css.wait}>
        {error ? (
          <button onClick={() => location.reload()}>Dashboard unavailable. Retry</button>
        ) : (
          "Loading dashboard…"
        )}
      </main>
    );
  const { ordersDue, refundsDue, batchesDue } = home.alerts;
  const alerts = [
    {
      count: ordersDue,
      label: "Failed orders",
      description: "In the last 7 days",
      resource: "orders",
      params: "status=FAILED",
      action: "Review",
      icon: "₹",
    },
    {
      count: batchesDue,
      label: "Batches without tutors",
      description: "Upcoming and running batches",
      resource: "batches",
      action: "Assign",
      icon: "B",
    },
    {
      count: refundsDue,
      label: "Open refunds",
      description: "Initiated or processing",
      resource: "refunds",
      action: "Review",
      icon: "R",
    },
  ].filter((a) => a.count);
  const now = new Date().toISOString();
  const hour = Number(time(now, { hour: "2-digit", hourCycle: "h23" }));
  const total = ordersDue + refundsDue + batchesDue;
  const metrics = [
    [
      Award,
      home.revenue >= 10000000
        ? "₹" + Number((home.revenue / 10000000).toFixed(1)) + "L"
        : money(home.revenue),
      "Revenue this month",
    ],
    [Users, home.active, "Active learners"],
    [BookOpen, home.recent, "New enrolments · 30 days"],
    [Video, home.todayCount, "Live classes today"],
  ] as const;
  const settings = () => open({ title: "Settings and access" });
  return (
    <div className={css.shell}>
      <aside>
        <Link className={css.logo} href="/admin">
          <Image src="/images/tutor/27da8b4254d51627.svg" width={25} height={24} alt="" />
          <Image src="/images/tutor/71fa3dd5240bb025.svg" width={67} height={13} alt="Thinkova" />
        </Link>
        <nav>
          {nav.map(([Icon, title, target]) =>
            target.startsWith("/") ? (
              <Link key={title} href={target} aria-current={(target === activePath || target === "/admin/batches" && activePath === "/admin/calendar" || !activePath && target === (learners ? "/admin/learners" : "/admin")) ? "page" : undefined}>
                <Icon />
                {title}
                {target === "/admin/payments" && refundsDue > 0 && <b>{refundsDue}</b>}
              </Link>
            ) : (
              <button key={title} onClick={() => open({ title, resource: target })}>
                <Icon />
                {title}
              </button>
            ),
          )}
        </nav>
        <footer>
          <button onClick={settings}>
            <Settings />
            Settings and access
          </button>
          <a href="mailto:support@thinkova.in">
            <CircleHelp />
            Help &amp; Support
          </a>
          <Link className={css.today} href="/admin/calendar">
            <small>TODAY</small>
            <strong>{home.todayCount} classes today</strong>
            {home.live} live now · {home.upcoming} upcoming
          </Link>
          <button onClick={settings}>
            <i>{home.name[0]}</i>
            <span>
              {home.name}
              <small>Admin · Operations</small>
            </span>
          </button>
        </footer>
      </aside>
      {module ?? (learners ? <Learners/> : <main id="main">
        <header>
          <div>
            <h1>
              Good {hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening"}, {home.name.split(" ")[0]}
            </h1>
            <p>
              {total} alerts need attention. {home.todayCount} classes run today.
            </p>
          </div>
          <div className={css.search}>
            <Search size={18} />
            <input
              type="search"
              aria-label="Search dashboard"
              placeholder="Search learners, tutors, batches or orders"
              maxLength={64}
              value={query}
              onChange={(e) => {
                search(e.target.value);
                show(undefined);
                setSearchError(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") search("");
              }}
            />
            {query.trim() && (
              <div>
                {searchError
                  ? "Search unavailable"
                  : !results
                    ? "Searching…"
                    : !results.length
                      ? "No matches"
                      : results.map((r) => (
                          <button
                            key={r.module + r.id}
                            onClick={() => {
                              if (r.module === "students") return location.assign("/admin/learners?student="+encodeURIComponent(r.id));
                              if (r.module === "batches") return location.assign("/admin/batches?id="+encodeURIComponent(r.id));
                              open({
                                title: r.label,
                                resource: r.module,
                                params: "id=" + encodeURIComponent(r.id),
                              });
                              search("");
                            }}
                          >
                            {r.label} · {r.module}
                          </button>
                        ))}
              </div>
            )}
          </div>
        </header>
        <div className={css.metrics}>
          {metrics.map(([Icon, value, label]) => (
            <section key={label}>
              <i>
                <Icon size={16} />
              </i>
              <strong>{value}</strong>
              {label}
            </section>
          ))}
        </div>
        <section className={css.recent}>
          <header>
            <h2>Recent enrolments</h2>
            <button onClick={() => open({ title: "All orders", resource: "orders" })}>
              View all orders →
            </button>
          </header>
          {!home.enrollments.length && <p>No enrolments yet.</p>}
          {home.enrollments.map((r) => {
            const pending =
              r.status === "PENDING_PAYMENT" ||
              (!r.installment2Paid && Number(r.installmentBalanceInPaise) > 0);
            return (
              <article key={r.id}>
                <div className={css.avatar}>
                  <i>{r.name?.[0] || "–"}</i>
                </div>
                <div>
                  <strong>{r.name || "Learner"}</strong>
                  <p>{[r.course, r.batch].filter(Boolean).join(" · ")}</p>
                  <p>
                    Enrolled {time(r.enrolledAt, { day: "numeric", month: "short" })}
                    {r.amount != null && " · " + money(r.amount)}
                  </p>
                </div>
                <span className={pending ? css.warn : ""}>
                  {pending ? "Payment pending" : r.status === "ENROLLED" ? "Enrolled" : r.status}
                </span>
                <button
                  onClick={() =>
                    r.studentId ? location.assign("/admin/learners?tab=Enrolments&student="+encodeURIComponent(r.studentId)) : open({
                      title: r.name || "Enrolment",
                      resource: "enrollments",
                      params: "id=" + encodeURIComponent(r.id),
                    })
                  }
                >
                  View
                </button>
              </article>
            );
          })}
        </section>
        <div className={css.bottom}>
          <section>
            <header>
              <h2>Live classes this week</h2>
              <Link href="/admin/calendar">View calendar →</Link>
            </header>
            {!home.classes.length && <p>No upcoming classes in the next seven days.</p>}
            {home.classes.map((c) => {
              const today = time(c.startsAt, { dateStyle: "short" }) === time(now, { dateStyle: "short" });
              return (
                <article key={c.id}>
                  <div className={css.date} data-today={today}>
                    <small>{time(c.startsAt, { weekday: "short" })}</small>
                    {time(c.startsAt, { day: "numeric" })}
                  </div>
                  <div>
                    <strong>{c.title}</strong>{" "}
                    <span className={!c.tutor || today ? css.warn : ""}>
                      {!c.tutor ? "Needs tutor" : today ? "Today" : "Scheduled"}
                    </span>
                    <p>
                      {c.course} · {c.tutor || "Tutor not assigned"}
                    </p>
                    <p>
                      {clock(c.startsAt)} – {clock(c.endsAt)} ·{" "}
                      {Math.round((Date.parse(c.endsAt) - Date.parse(c.startsAt)) / 60000)} min
                      {c.students != null && " · " + c.students + " students"}
                    </p>
                  </div>
                  <button
                    onClick={() =>
                      open({ title: c.title, resource: "classes", params: "id=" + encodeURIComponent(c.id) })
                    }
                  >
                    View details
                  </button>
                  <Link
                    className={!c.tutor || today ? css.orange : ""}
                    href={c.tutor ? "/admin/calendar" : "/admin/tutors"}
                  >
                    {!c.tutor ? "Assign tutor" : today ? "Observe" : "Reschedule"}
                  </Link>
                </article>
              );
            })}
          </section>
          <section className={css.alerts}>
            <header>
              <h2>Alerts</h2>
              <button onClick={() => expand(!all)}>{all ? "Summary" : "View all →"}</button>
            </header>
            {!alerts.length && <p>No outstanding alerts.</p>}
            {alerts.map((a) => (
              <article key={a.label}>
                <i>{a.icon}</i>
                <div>
                  <strong>
                    {a.label} · {a.count}
                  </strong>
                  <p>{a.description}</p>
                  {all && (
                    <p>
                      {a.resource === "batches"
                        ? "Check tutor assignments in the batch list."
                        : "Open the records to review individual transactions."}
                    </p>
                  )}
                </div>
                <button onClick={() => {
                  if(a.resource==="refunds") return location.assign("/admin/payments?view=refunds");
                  if(a.resource==="orders") return location.assign("/admin/payments?status=Failed");
                  open({ title: a.label, resource: a.resource, params: a.params });
                }}>
                  {a.action} →
                </button>
              </article>
            ))}
          </section>
        </div>
      </main>)}
      {panel && <Records panel={panel} close={() => open(undefined)} />}
    </div>
  );
}
