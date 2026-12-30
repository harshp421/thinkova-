"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState, useRef } from "react";
import {
  Award,
  Banknote,
  BookOpen,
  Building2,
  CalendarDays,
  CircleHelp,
  CirclePlay,
  House,
  Menu,
  MessageSquare,
  MessageSquareText,
  RotateCcw,
  Search,
  Settings,
  UserRound,
  Users,
  Video,
  X,
} from "lucide-react";
import css from "./dashboard.module.css";
import Learners from "./learners/Learners";
import { useAdminFormat, useAdminPreferences } from "./AdminPreferences";
import { QuickRecordingUpload } from "./QuickRecordingUpload";
import type { AdminSupportOverview } from "@shared/lib/support";

type Home = {
  name: string;
  revenue: number | null;
  paymentSummaryAsOf?: string | null;
  active: number;
  recent: number;
  todayCount: number;
  live: number;
  upcoming: number;
  completed: number;
  alerts: { ordersDue: number; refundsDue: number; batchesDue: number; lowFeedback?: number; recordings?: number };
  support?: AdminSupportOverview;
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
const emptySupport: AdminSupportOverview = {
  student: { open: 0, needReply: 0, latest: null },
  tutor: { open: 0, needReply: 0, latest: null },
};
const emptyHome: Home = {
  name: "Admin", revenue: 0, active: 0, recent: 0, todayCount: 0, live: 0, upcoming: 0, completed: 0,
  alerts: { ordersDue: 0, refundsDue: 0, batchesDue: 0 }, support: emptySupport, enrollments: [], classes: [],
};
const nav = [
  [House, "Dashboard", "/admin"],
  [UserRound, "Learners", "/admin/learners"],
  [Building2, "School approvals", "/admin/schools"],
  [CalendarDays, "Batches and schedule", "/admin/batches"],
  [Users, "Tutors", "/admin/tutors"],
  [BookOpen, "Course Builder", "/admin/course-reviews"],
  [CirclePlay, "Class recordings", "/admin/recordings"],
  [MessageSquare, "Feedback", "/admin/feedback"],
  [Banknote, "Payments", "/admin/payments"],
  [Award, "Certification", "/admin/certification"],
] as const;

async function get(path: string, signal: AbortSignal) {
  const r = await fetch("/api/admin/" + path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), cache: "no-store",
  });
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
  const { date: time, money } = useAdminFormat();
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
  return (
    <dialog ref={dialog} onClose={close} className={css.dialog}>
      <header>
        <h2>{panel.title}</h2>
        <button aria-label="Close" onClick={close}>
          <X />
        </button>
      </header>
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
  const { preferences, profile, sidebar, syncSidebar } = useAdminPreferences();
  const isSubView = Boolean(module || learners);
  const settingsPage = activePath === "/admin/settings";
  const { date: time, money } = useAdminFormat();
  const clock = (value: string) => time(value, { hour: "numeric", minute: "2-digit" });
  const [overview, update] = useState<Home>();
  const [error, fail] = useState(false);
  const [panel, open] = useState<Panel>();
  const [query, search] = useState("");
  const [results, show] = useState<SearchItem[]>();
  const [searchError, setSearchError] = useState(false);
  const [all, expand] = useState(false);
  const [mobileMenu, setMobileMenu] = useState(false);
  const lastFetched = useRef(0);
  useEffect(() => {
    if (!mobileMenu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMobileMenu(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mobileMenu]);
  useEffect(() => {
    if (isSubView) return;
    const abort = new AbortController();
    function refresh(force = false) {
      if (document.hidden) return;
      if (!force && Date.now() - lastFetched.current < 15000) return;
      lastFetched.current = Date.now();
      get("home", abort.signal)
        .then((data) => {
          update(data);
          fail(false);
          syncSidebar({
            name: data.name || "Admin",
            todayCount: data.todayCount ?? 0,
            live: data.live ?? 0,
            upcoming: data.upcoming ?? 0,
            completed: data.completed ?? 0,
            refundsDue: data.alerts?.refundsDue ?? 0,
          });
        })
        .catch(() => {
          if (!abort.signal.aborted) fail(true);
        });
    }
    refresh(true);
    const onVisible = () => refresh(false);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      abort.abort();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [isSubView, syncSidebar]);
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
  if (!isSubView && (error || !overview))
    return (
      <main className={css.wait}>
        {error ? (
          <button onClick={() => location.reload()}>Dashboard unavailable. Retry</button>
        ) : (
          "Loading dashboard…"
        )}
      </main>
    );
  const home = overview ?? (sidebar ? {
    ...emptyHome,
    name: sidebar.name,
    todayCount: sidebar.todayCount,
    live: sidebar.live,
    upcoming: sidebar.upcoming,
    completed: sidebar.completed,
    alerts: { ...emptyHome.alerts, refundsDue: sidebar.refundsDue },
  } : emptyHome);
  const support = home.support ?? emptySupport;
  const hasTodaySummary = Boolean(overview || sidebar);
  const ordersDue = preferences.alerts.ordersDue ? home.alerts.ordersDue : 0;
  const refundsDue = preferences.alerts.refundsDue ? home.alerts.refundsDue : 0;
  const batchesDue = preferences.alerts.batchesDue ? home.alerts.batchesDue : 0;
  const name = preferences.displayName || profile?.fullName || overview?.name || sidebar?.name || emptyHome.name;
  const now = new Date().toISOString();
  const hour = Number(time(now, { hour: "2-digit", hourCycle: "h23" }));
  const quiet = preferences.alerts.quietHours && (hour >= 21 || hour < 7);
  const alerts = [
    {
      count: ordersDue,
      label: "Failed payments",
      description: "Includes failed attempts and expired orders",
      resource: "orders",
      action: "Review",
      icon: "₹",
    },
    {
      count: quiet ? 0 : batchesDue,
      label: "Batches without tutors",
      description: "Upcoming and running batches",
      resource: "batches",
      action: "Assign",
      icon: "B",
    },
    {
      count: quiet ? 0 : refundsDue,
      label: "Refunds to approve",
      description: "Requests awaiting approval",
      resource: "refunds",
      action: "Review",
      icon: "R",
    },
    {
      count: !quiet && preferences.alerts.lowFeedback ? home.alerts.lowFeedback : 0,
      label: "Low feedback ratings",
      description: "Unreviewed class feedback of 3 stars or less",
      resource: "feedback",
      action: "Review",
      icon: "F",
    },
    {
      count: !quiet && preferences.alerts.recordings ? home.alerts.recordings : 0,
      label: "Recordings to review",
      description: "Class recordings awaiting approval",
      resource: "recordings",
      action: "Review",
      icon: "V",
    },
  ].filter((a) => a.count);
  const total = alerts.reduce((sum, alert) => sum + (alert.count ?? 0), 0);
  const metrics = [
    [
      Award,
      home.revenue === null ? "Awaiting summary" : money(home.revenue),
      home.paymentSummaryAsOf ? `Revenue this month · Updated ${clock(home.paymentSummaryAsOf)}` : "Revenue this month",
    ],
    [Users, home.active, "Active learners"],
    [BookOpen, home.recent, "New enrolments · 30 days"],
    [Video, home.todayCount, "Live classes today (IST)"],
  ] as const;
  return (
    <div className={css.shell + (settingsPage ? " " + css.settingsShell : "")} data-menu-open={mobileMenu}>
      <div className={css.mobileBar}>
        <button
          type="button"
          className={css.mobileMenuBtn}
          aria-label={mobileMenu ? "Close admin menu" : "Open admin menu"}
          aria-expanded={mobileMenu}
          onClick={() => setMobileMenu((v) => !v)}
        >
          {mobileMenu ? <X size={20} /> : <Menu size={20} />}
          <span>Admin</span>
        </button>
        <Link className={css.mobileLogo} href="/admin" onClick={() => setMobileMenu(false)}>
          <Image src="/images/tutor/27da8b4254d51627.svg" width={22} height={21} alt="" />
          <Image src="/images/tutor/71fa3dd5240bb025.svg" width={60} height={12} alt="Thinkova" />
        </Link>
      </div>
      {mobileMenu && <div className={css.mobileBackdrop} onClick={() => setMobileMenu(false)} />}
      <aside data-open={mobileMenu}>
        <div className={css.mobileAsideHead}>
          <Link className={css.logo} href="/admin" onClick={() => setMobileMenu(false)}>
            <Image src="/images/tutor/27da8b4254d51627.svg" width={25} height={24} alt="" />
            <Image src="/images/tutor/71fa3dd5240bb025.svg" width={67} height={13} alt="Thinkova" />
          </Link>
          <button type="button" className={css.mobileCloseBtn} aria-label="Close admin menu" onClick={() => setMobileMenu(false)}>
            <X size={18} />
          </button>
        </div>
        <nav>
          {nav.map(([Icon, title, target]) =>
            target.startsWith("/") ? (
              <Link key={title} href={target} onClick={() => setMobileMenu(false)} aria-current={(target === activePath || target === "/admin/batches" && activePath === "/admin/calendar" || !activePath && target === (learners ? "/admin/learners" : "/admin")) ? "page" : undefined}>
                <Icon />
                {title}
                {target === "/admin/payments" && refundsDue > 0 && <b>{refundsDue}</b>}
              </Link>
            ) : (
              <button key={title} onClick={() => { setMobileMenu(false); open({ title, resource: target }); }}>
                <Icon />
                {title}
              </button>
            ),
          )}
        </nav>
        <footer>
          <Link href="/admin/settings" onClick={() => setMobileMenu(false)} aria-current={activePath === "/admin/settings" ? "page" : undefined}>
            <Settings />
            Settings and access
          </Link>
          <Link href="/admin/support" onClick={() => setMobileMenu(false)} aria-current={activePath === "/admin/support" ? "page" : undefined}>
            <CircleHelp />
            Help &amp; Support
            {(support.student.needReply + support.tutor.needReply) > 0 && (
              <b>{support.student.needReply + support.tutor.needReply}</b>
            )}
          </Link>
          {hasTodaySummary && <Link className={css.today} href="/admin/calendar" onClick={() => setMobileMenu(false)}>
            <small>{settingsPage ? "TODAY" : "TODAY · IST"}</small>
            <strong>{home.todayCount} classes today</strong>
            {home.live} live now · {home.upcoming} upcoming{!settingsPage && " · " + home.completed + " completed"}
          </Link>}
          <Link href="/admin/settings" onClick={() => setMobileMenu(false)} className={css.account}>
            <i>{preferences.details?.photo ? <Image src={preferences.details.photo} alt="" width={36} height={36} unoptimized /> : name[0]}</i>
            <span>
              {name}
              <small>{preferences.details?.roleTitle || profile?.adminRole || "Administrator"}</small>
            </span>
          </Link>
        </footer>
      </aside>
      {module ?? (learners ? <Learners/> : <main id="main">
        <header>
          <div>
            <h1>
              Good {hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening"}, {name.split(" ")[0]}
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
        <QuickRecordingUpload />
        <div className={css.issues}>
          <section className={css.issueCard}>
            <div className={css.issueHead}>
              <i className={css.issueIcon}>
                <RotateCcw size={18} />
              </i>
              <div>
                <h2>Tutor issues</h2>
                <small>Escalations &amp; schedule requests</small>
              </div>
              <span className={css.issueBadge}>
                {support.tutor.open} open · {support.tutor.needReply} need reply
              </span>
            </div>
            <p className={css.issueBody}>
              Review and resolve access requests, audio issues, and batch reschedules raised by tutors.
            </p>
            <div className={css.issueFoot}>
              <span>
                {support.tutor.latest
                  ? `Latest: ${support.tutor.latest.name} · ${support.tutor.latest.subject}`
                  : "No open tutor issues"}
              </span>
              <Link href="/admin/support?audience=tutor">Resolve issues →</Link>
            </div>
          </section>
          <section className={css.issueCard}>
            <div className={css.issueHead}>
              <i className={css.issueIcon}>
                <MessageSquareText size={18} />
              </i>
              <div>
                <h2>Student issues</h2>
                <small>Learner access &amp; billing help</small>
              </div>
              <span className={css.issueBadge}>
                {support.student.open} open · {support.student.needReply} need reply
              </span>
            </div>
            <p className={css.issueBody}>
              Handle learner tickets for course materials, video replays, batch switches, and fee receipts.
            </p>
            <div className={css.issueFoot}>
              <span>
                {support.student.latest
                  ? `Latest: ${support.student.latest.name} · ${support.student.latest.subject}`
                  : "No open student issues"}
              </span>
              <Link href="/admin/support?audience=student">Resolve issues →</Link>
            </div>
          </section>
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
            {!home.classes.length && <div className={css.emptyCard}>
              <CalendarDays size={22} aria-hidden="true" />
              <strong>No live classes scheduled this week</strong>
              <p>Open the calendar to schedule a class or see later dates.</p>
              <Link href="/admin/calendar?view=host">Schedule a class →</Link>
            </div>}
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
              {!!alerts.length && <button onClick={() => expand(!all)}>{all ? "Summary" : "View all →"}</button>}
            </header>
            {!alerts.length && <div className={css.emptyCard}>
              <CircleHelp size={22} aria-hidden="true" />
              <strong>No alerts to review</strong>
              <p>Items that need attention appear here based on your notification preferences.</p>
              <Link href="/admin/settings?view=notifications">Notification preferences →</Link>
            </div>}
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
                  if(a.resource==="feedback") return location.assign("/admin/feedback");
                  if(a.resource==="recordings") return location.assign("/admin/recordings");
                  open({ title: a.label, resource: a.resource });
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
