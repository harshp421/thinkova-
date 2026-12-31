"use client";

import { TutorSettings, type Activity } from "./TutorSettings";
import { TutorHelpPanel } from "./TutorHelpPanel";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import {
  Bell,
  BookOpen,
  Calendar,
  Clipboard,
  FileText,
  House,
  LifeBuoy,
  Menu,
  MessageSquare,
  PlayCircle,
  Search,
  Users,
  X,
} from "lucide-react";
import type { ClassAssignment, TutorClassSession } from "@shared/lib/class-session-schema";
import { BatchExplorer, type BatchData } from "./BatchExplorer";
import { Portfolios } from "./Portfolios";
import { CourseBuilder } from "./CourseBuilder";
import { ClassFeedbackInbox } from "./ClassFeedbackInbox";
import css from "./TutorWorkspace.module.css";

const sections = [
  ["dashboard", "Dashboard", House],
  ["batches", "Batches", Users],
  ["doubts", "Doubt Clarification", MessageSquare],
  ["live-classes", "Calendar", Calendar],
  ["reviews", "Review Project", Clipboard],
  ["recordings", "Class Recordings", PlayCircle],
  ["builder", "Course Builder", BookOpen],
  ["feedback", "Class Feedback", MessageSquare],
  ["notifications", "Notifications", Bell],
] as const;
const subpanels = {
  batches: [
    ["batches", "Batches"],
    ["roster", "Roster & attendance"],
    ["schedule", "Lab schedule"],
  ],
  reviews: [
    ["reviews", "Review Project"],
    ["assessments", "Assessments"],

  ],
  recordings: [
    ["recordings", "Class Recordings"],

  ],
} as const;
export type TutorSection =
  | (typeof sections)[number][0]
  | (typeof subpanels)[keyof typeof subpanels][number][0]
  | "profile" | "help";
type Question = {
  id: string;
  studentName: string;
  questionText: string;
  messages?: {role:"student"|"tutor"; message:string; at:string}[];
  lessonTitle: string;
  status: string;
  createdAt: string;
};
type Review = {
  id: string;
  studentId: string;
  title: string;
  courseId: string;
  taskId: string;
  submittedAt?: string;
  note: string;
  files: { name: string; size: string }[];
};
type Summary = BatchData & {
  reviews: Review[];
  tutor?: { fullName: string; subject?: string };
};
type CalendarData = { assignments: ClassAssignment[]; classes: TutorClassSession[]; hasMore: boolean };
const format = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-IN", { ...options, timeZone: "Asia/Kolkata" }).format(new Date(date));
const time = (d: string) => format(d, { hour: "numeric", minute: "2-digit", hour12: true }).toUpperCase();
const day = (d: string) => format(d, { day: "numeric", month: "short" });
const statsIcons = ["8c752eb0cae280f1", "ec285efabcaa9719", "7cb4a69d523818a3", "ade06482964cbf58"];

function pendingAge(createdAt: string, now?: Date) {
  if (!now || !Number.isFinite(Date.parse(createdAt))) return "";
  const hours = Math.max(0, Math.floor((now.getTime() - Date.parse(createdAt)) / 3600000));
  if (!hours) return "Pending < 1 hr";
  if (hours < 24) return "Pending " + hours + (hours === 1 ? " hr" : " hrs");
  const days = Math.floor(hours / 24);
  return "Pending " + days + (days === 1 ? " day" : " days");
}

export function TutorWorkspace({
  section,
  select,
  name,
  initials,
  signOut,
  children,
  questions,
  doubtError,
  retryDoubts,
  openBatch,
}: {
  section: TutorSection;
  select: (id: TutorSection) => void;
  name: string;
  initials: string;
  signOut: () => void;
  children: ReactNode;
  questions: Question[];
  doubtError: string;
  retryDoubts: () => void;
  openBatch: (id: string) => void;
}) {
  const [menu, setMenu] = useState(false);
  const [summary, setSummary] = useState<Summary>();
  const [calendar, setCalendar] = useState<CalendarData>();
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");

  const [session, setSession] = useState<TutorClassSession>();
  const [now, setNow] = useState<Date>();
  const home = section === "dashboard";
  const pending = questions.filter((q) => q.status === "submitted");
  const reviews = summary?.reviews ?? [];
  const classes = calendar?.classes ?? [];
  const next = classes[0];
  const panels = Object.values(subpanels).find((items) => items.some(([id]) => id === section));
  const active = panels?.[0][0] ?? section;
  const [batchPath, setBatchPath] = useState("");
  useEffect(() => {
    function sync() {
      if (location.hash.startsWith("#batches")) {
        setBatchPath(location.hash.split("?")[1] || "");
        select("batches");
        setMenu(false);
        window.scrollTo(0, 0);
      } else if(/^#course-builder(?:\/|$)/.test(location.hash)){select("builder");
      } else if(/^#recordings(?:\/|$)/.test(location.hash)){
        select("recordings");
        setMenu(false);
      } else if(/^#review-project(?:[/?]|$)/.test(location.hash)) {
        select("reviews");
        setMenu(false);
        window.scrollTo(0,0);
      } else if(location.hash.startsWith("#calendar"))select("live-classes");
      else if(location.hash==="#doubts"||location.hash.startsWith("#question-")) select("doubts");
      else if (/^#profile(?:\/|$)/.test(location.hash)) select("profile");
      else if (location.hash === "#notifications") select("notifications");
      else if (location.hash === "#feedback") select("feedback");
      else if (/^#help(?:\/|\?|$)/.test(location.hash)) select("help");
      else if (!location.hash) select("dashboard");
    }
    if (location.hash) sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, [select]);
  const navigate = (id: TutorSection) => {
    if (id === "batches") {
      setBatchPath("");
      location.hash = "batches";
    } else if(id==="reviews")location.hash="review-project";
    else if(id==="builder")location.hash="course-builder";
    else if(id==="recordings")location.hash="recordings";
    else if(id==="live-classes")location.hash="calendar";
    else if(id==="profile"||id==="notifications"||id==="help"||id==="feedback") location.hash=id;
    else if(id==="doubts") location.hash="doubts";
    else if (location.hash.startsWith("#course-builder")||location.hash.startsWith("#recordings")||location.hash.startsWith("#review-project")||location.hash.startsWith("#calendar")||location.hash.startsWith("#batches")||location.hash.startsWith("#question-")||(location.hash==="#doubts"||location.hash.startsWith("#profile")||location.hash==="#notifications"||location.hash==="#help"||location.hash==="#feedback"))
      history.replaceState(history.state, "", location.pathname + location.search);

    select(id);
    setMenu(false);
    setSearch("");
    setSession(undefined);
    window.scrollTo(0, 0);
  };
  const lastOverviewFetch = useRef(0);
  const [overviewRefresh, setOverviewRefresh] = useState(0);
  const [overviewFailed, setOverviewFailed] = useState(false);
  useEffect(() => {
    setNow(new Date());
    setError("");
    if (!["dashboard", "batches", "notifications", "reviews", "recordings", "builder"].includes(section)) return;
    if (lastOverviewFetch.current && Date.now() - lastOverviewFetch.current < 30000) return;
    const controller = new AbortController();
    setOverviewFailed(false);
    async function load(url: string) {
      const res = await fetch(url, { cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw Error(data.error || "Dashboard unavailable.");
      return data;
    }
    const report = (section: string) => {
      if (!controller.signal.aborted) setError((previous) => `${previous}${previous ? " " : ""}${section} is temporarily unavailable.`);
    };
    const overviewReq = load("/api/tutor/batches?view=overview").then((data) => {
      if (!controller.signal.aborted) setSummary(data);
      return true;
    }).catch(() => {
      if (!controller.signal.aborted) setOverviewFailed(true);
      report("Tutor overview");
      return false;
    });
    const calendarReq = load("/api/tutor/class-sessions?view=upcoming").then((data) => {
      if (!controller.signal.aborted) setCalendar(data);
      return true;
    }).catch(() => {
      report("Calendar");
      return false;
    });
    void Promise.all([overviewReq, calendarReq]).then(([okOverview, okCalendar]) => {
      if (!controller.signal.aborted && okOverview && okCalendar) {
        lastOverviewFetch.current = Date.now();
      }
    });
    return () => controller.abort();
  }, [section, overviewRefresh]);
  const [profileCard,setProfileCard]=useState<{fullName:string;roleTitle:string;photo:string}>();
  const [supportAwaiting, setSupportAwaiting] = useState(0);
  const syncProfile=useCallback((profile:{fullName:string;roleTitle:string;photo:string})=>setProfileCard(profile),[]);
  const syncSupportCounts = useCallback(
    (counts: { open: number; awaitingReply: number; resolved: number }) =>
      setSupportAwaiting(counts.awaitingReply),
    [],
  );
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/tutor/support", { cache: "no-store", signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!controller.signal.aborted && data?.counts) {
          setSupportAwaiting(Number(data.counts.awaitingReply || 0));
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [section]);
  const tutor = profileCard?.fullName || summary?.tutor?.fullName || name;
  const activity:Activity[]=[
    ...questions.map(q => {
      const incoming = q.messages?.filter(message => message.role === "student").at(-1);
      const date = incoming?.at ?? q.createdAt;
      return { id:"doubt-"+q.id+"-"+date, kind:"doubts" as const, title:"Doubt from "+q.studentName,
        detail:incoming?.message ?? q.questionText, date, href:"#question-"+encodeURIComponent(q.id) };
    }),
    ...reviews.filter(w=>w.submittedAt).map(w=>({id:"portfolio-"+w.id+"-"+w.submittedAt,kind:"portfolio" as const,title:"Portfolio submitted",detail:w.title,date:w.submittedAt!,href:"#review-project/details?"+new URLSearchParams({id:w.id})})),
    ...classes.slice(0, 5).flatMap(c => c.scheduleUpdatedAt ? [{
      id: "class-" + c.id + "-" + c.scheduleUpdatedAt,
      kind: "classes" as const,
      title: c.revision > 1 ? "Class schedule updated" : "Upcoming live class",
      detail: c.title + " · " + format(c.startsAt, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }),
      date: c.scheduleUpdatedAt,
      href: "#calendar/" + encodeURIComponent(c.id),
    }] : []),
  ];
  const stats = [
    ["Total students", summary ? new Set(summary.students.map((s) => s.id)).size : "–", "batches"],
    ["Pending portfolio reviews", summary ? reviews.length : "–", "reviews"],
    ["Pending doubts", doubtError ? "–" : pending.length, "doubts"],
    [
      "Upcoming live classes",
      calendar ? classes.length + (calendar.hasMore ? "+" : "") : "–",
      "live-classes",
    ],
  ] as const;
  const course = (c: TutorClassSession) =>
    calendar?.assignments.find((a) => a.batchId === c.batchId && a.courseId === c.courseId)?.courseTitle;
  const query = search.trim().toLowerCase();
  const matches = (...terms: (string | undefined)[]) => terms.join(" ").toLowerCase().includes(query);
  const studentName = (id: string) => summary?.students.find((s) => s.id === id)?.name;
  const batches = (summary?.batches ?? []).filter((b) =>
    matches(
      b.batchCode,
      ...(calendar?.assignments.filter((a) => a.batchId === b.id).map((a) => a.courseTitle) ?? []),
      ...summary!.students.filter((s) => s.batchId === b.id).map((s) => s.name),
    ),
  );
  const filtered = reviews.filter((w) => matches(w.title, studentName(w.studentId)));
  const hour = now ? Number(format(now.toISOString(), { hour: "numeric", hourCycle: "h23" })) : 0;
  const empty = (message: string) => <p className={css.empty}>{summary ? message : "Loading…"}</p>;
  const heading = (title: string, label: string, to: TutorSection) => (
    <header>
      <h2>{title}</h2>
      <button onClick={() => navigate(to)}>{label} →</button>
    </header>
  );
  const showClass = (item: TutorClassSession) => {

    setSession(item);
  };
  return (
    <div className={css.layout}>
      <button className={css.mobile} onClick={() => setMenu(!menu)} aria-expanded={menu}>
        <Menu size={20} /> Tutor dashboard
      </button>
      <aside data-portfolio={section==="reviews"||section==="builder"||section==="recordings"} className={css.side} data-open={menu}>
        <button aria-label="Thinkova home" className={css.logo} onClick={() => navigate("dashboard")}>
          <Image width={25} height={24} src="/images/tutor/27da8b4254d51627.svg" alt="" />
          <Image width={67} height={13} src="/images/tutor/71fa3dd5240bb025.svg" alt="Thinkova" />
        </button>
        <nav aria-label="Tutor dashboard">
          {sections.map(([id, label, Icon]) => {
            const count = id === "doubts" ? pending.length : id === "reviews" ? reviews.length : 0;
            return (
              <button key={id} onClick={() => navigate(id)} aria-current={active === id ? "page" : undefined}>
                <Icon size={19} strokeWidth={1.6} />
                {label}
                {count > 0 && <b>{count}</b>}
              </button>
            );
          })}
        </nav>
        <a className={css.help} href="#help" onClick={() => setMenu(false)} aria-current={section === "help" ? "page" : undefined}>
          <LifeBuoy size={18} /> Help &amp; Support
          {supportAwaiting > 0 && <b>{supportAwaiting}</b>}
        </a>
        {next && (
          <button className={css.next} onClick={() => showClass(next)}>
            <small>NEXT LIVE CLASS</small>
            <strong>
              {day(next.startsAt)}, {time(next.startsAt)}
            </strong>
            <span>{course(next) || next.title}</span>
          </button>
        )}
        <button className={css.profile} onClick={() => navigate("profile")}>
          <i style={profileCard?.photo?{backgroundImage:"url("+profileCard.photo+")",backgroundSize:"cover",backgroundPosition:"center"}:undefined}>{profileCard?.photo?"":profileCard?.fullName.split(" ").filter(Boolean).slice(0,2).map(word=>word[0]).join("")||initials}</i>
          <span>
            {tutor}
            <small>{profileCard?.roleTitle || ("Tutor"+(summary?.tutor?.subject ? " · " + summary.tutor.subject : ""))}</small>
          </span>
        </button>
      </aside>
      <main id="main" className={css.content}>
        {error && <p role="alert">{error}</p>}
        {section === "batches" ? (
          summary ? (
            <BatchExplorer
              data={summary}
              classes={classes}
              path={batchPath}
              dashboard={() => navigate("dashboard")}
              roster={(id) => {
                openBatch(id);
                setMenu(false);
                setSearch("");
                setSession(undefined);
                window.scrollTo(0, 0);
              }}
            />
          ) : overviewFailed ? (
            <button onClick={() => setOverviewRefresh(value => value + 1)}>Retry loading batches</button>
          ) : (
            <p role="status">Loading batches…</p>
          )
        ) : home ? (
          <>
            <div className={css.greeting}>
              <div>
                <h1>
                  Good {hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening"}, {tutor.split(" ")[0]}
                </h1>
                <p>
                  {reviews.length
                    ? reviews.length +
                      " build task" +
                      (reviews.length === 1 ? " is" : "s are") +
                      " waiting for your feedback. "
                    : ""}
                  {next
                    ? "Next class on " + day(next.startsAt) + " at " + time(next.startsAt) + " IST."
                    : "Here’s your teaching schedule and student activity."}
                </p>
              </div>
              <label>
                <Search size={20} />
                <input
                  type="search"
                  aria-label="Search learners, batches and build tasks"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search learners, batches & tasks"
                />
              </label>
            </div>
            <div className={css.stats}>
              {stats.map(([label, value, to], i) => (
                <button key={label} className={css.card} onClick={() => navigate(to)}>
                  <span>
                    <i>
                      <Image width={16} height={16} alt="" src={"/images/tutor/" + statsIcons[i] + ".svg"} />
                    </i>
                    <Image width={14} height={14} alt="" src="/images/tutor/fb35c6d2461708f5.svg" />
                  </span>
                  <strong>{value}</strong>
                  {label}
                </button>
              ))}
            </div>
          </>
        ) : (section==="builder"||section==="recordings"||section==="reviews"||section==="doubts"||section==="live-classes"||section==="profile"||section==="help"||section==="notifications") ? null : (
          <header className="flex items-center justify-between">
            <h1>{sections.find((s) => s[0] === active)?.[1]}</h1>
          </header>
        )}
        {panels && section !== "builder" && section !== "recordings" && (
          <div className="flex flex-wrap gap-2">
            {panels.map(([id, label]) => (
              <button
                key={id}
                onClick={() => navigate(id)}
                className={
                  "rounded-full px-4 py-2 text-sm " + (section === id ? "bg-black text-white" : "bg-white")
                }
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {home && (
          <section className={css.group}>
            {home && heading("Your batches", "See all batches", "batches")}
            <div className={css.grid}>
              {batches.slice(0, home && !query ? 2 : undefined).map((b) => {
                const courses = calendar?.assignments.filter((a) => a.batchId === b.id) ?? [];
                const learners = summary!.students.filter((s) => s.batchId === b.id);
                const count = new Set(learners.map((s) => s.id)).size;
                const title = courses.map((a) => a.courseTitle).join(" · ") || b.batchCode;
                const art = /robot|rover/i.test(title)
                  ? "rover"
                  : /game/i.test(title)
                    ? "games"
                    : /electro/i.test(title)
                      ? "electronics"
                      : /\bai\b|agent/i.test(title)
                        ? "ai"
                        : "product";
                return (
                  <button
                    key={b.id}
                    className={css.card + " " + css.batch}
                    onClick={() => {
                      location.hash =
                        courses.length === 1
                          ? "batches?" +
                            new URLSearchParams({ batchId: b.id, courseId: courses[0]!.courseId })
                          : "batches";
                    }}
                  >
                    <Image
                      alt=""
                      width={150}
                      height={168}
                      src={art === "rover" ? "/images/rover-color.png" : "/images/tracks-" + art + ".png"}
                    />
                    <span>
                      <small>{b.batchCode}</small>
                      <strong>{title}</strong>
                      <span>
                        {count} learner{count === 1 ? "" : "s"} · {b.dayOfWeek} {b.startTime}
                      </span>
                      <em>Open batch →</em>
                    </span>
                  </button>
                );
              })}
            </div>
            {!batches.length &&
              empty(query ? "No matching batches or learners." : "No assigned batches yet.")}
          </section>
        )}
        {home && (
          <div className={css.columns}>
            <section className={css.card}>
              {heading("Upcoming live classes", "View calendar", "live-classes")}
              {classes.slice(0, home ? 3 : undefined).map((c) => (
                <div className={css.row} key={c.id}>
                  <i>
                    <small>{format(c.startsAt, { weekday: "short" })}</small>
                    {format(c.startsAt, { day: "numeric" })}
                  </i>
                  <div>
                    <strong>{c.title}</strong>{" "}
                    <small className={css.tag}>
                      {c.status === "ONGOING"
                        ? "Live"
                        : now && day(c.startsAt) === day(now.toISOString())
                          ? "Today"
                          : "Scheduled"}
                    </small>
                    <p>{course(c)}</p>
                    <p>
                      {time(c.startsAt)} – {time(c.endsAt)} ·{" "}
                      {Math.round((Date.parse(c.endsAt) - Date.parse(c.startsAt)) / 60000)} min
                    </p>
                  </div>
                  <button onClick={() => showClass(c)}>View details</button>
                  <button
                    data-hot={now && day(c.startsAt) === day(now.toISOString())}
                    onClick={() => showClass(c)}
                  >
                    {c.status === "ONGOING" ? "Join class" : "View class"}
                  </button>
                </div>
              ))}
              {!classes.length && empty("No upcoming live classes.")}
            </section>
            <section className={css.card}>
              {heading("Pending doubts", "View all", "doubts")}
              {pending.slice(0, home ? 4 : undefined).map((q) => (
                <div className={css.row + " " + css.question} key={q.id}>
                  <i>{q.studentName[0]}</i>
                  <div>
                    <small className="float-right">{pendingAge(q.createdAt, now)}</small>
                    <strong>{q.studentName}</strong>
                    <p>{q.questionText}</p>
                    <small>{q.lessonTitle}</small>
                  </div>
                  <button
                    onClick={() => {
                      navigate("doubts");
                      location.hash = "question-" + encodeURIComponent(q.id);
                    }}
                  >
                    Answer →
                  </button>
                </div>
              ))}
              {doubtError ? (
                <p role="alert">{doubtError}</p>
              ) : (
                !pending.length && empty("No unanswered questions.")
              )}
            </section>
          </div>
        )}
        {home && (
          <section className={css.card}>
            {heading("Pending portfolio reviews", "View all submissions", "reviews")}
            {filtered.slice(0, home && !query ? 3 : undefined).map((w) => (
              <div className={css.row} key={w.id}>
                <i>
                  <FileText size={17} />
                </i>
                <div>
                  <strong>{w.title}</strong>
                  <p>
                    {studentName(w.studentId)} · {w.courseId}
                  </p>
                  {w.submittedAt && <p>Submitted {day(w.submittedAt)}</p>}
                </div>
                <span>Pending review</span>
                <button
                  onClick={() => {
                    location.hash="review-project/details?"+new URLSearchParams({id:w.id});
                  }}
                >
                  Review
                </button>
              </div>
            ))}
            {!filtered.length && empty(query ? "No matching submissions." : "No pending portfolio reviews.")}
          </section>
        )}
        {section === "builder" && <CourseBuilder />}
        {section === "help" && <TutorHelpPanel onCountsChange={syncSupportCounts} />}
        {section === "feedback" && <ClassFeedbackInbox />}
        {(section === "profile" || section === "notifications") && <TutorSettings section={section} signOut={signOut} onProfile={syncProfile} activity={activity} classes={classes} feedError={error || doubtError} retryFeed={() => {
          if (error) {
            lastOverviewFetch.current = 0;
            setOverviewRefresh(value => value + 1);
          }
          if (doubtError) retryDoubts();
        }}/>}
        {children}
        {section==="reviews"&&<Portfolios onReviewed={id=>setSummary(old=>old&&({...old,reviews:old.reviews.filter(w=>w.id!==id)}))}/>}
        {home && <button className={css.assessmentsLink} onClick={()=>navigate("assessments")}>Assessments</button>}
        {session && (
          <dialog
            className={css.modal}
            ref={(el) => {
              if (el && !el.open) el.showModal();
            }}
            onCancel={() => {
              setSession(undefined);
            }}
          >
            <button
              className="float-right"
              aria-label="Close"
              onClick={() => {
                setSession(undefined);
              }}
            >
              <X />
            </button>
            {session && (
              <>
                <h2>{session.title}</h2>
                <p>
                  {course(session)} · Week {session.weekNumber}
                </p>
                <p>
                  {day(session.startsAt)} · {time(session.startsAt)} – {time(session.endsAt)} IST
                </p>
                <p>{session.prepNotes}</p>
                <button onClick={()=>{const id=session.id;navigate("live-classes");location.hash="calendar/"+encodeURIComponent(id)}}>View class →</button>
              </>
            )}
          </dialog>
        )}
      </main>
    </div>
  );
}
