"use client";
import { useEffect, useState, type ReactNode } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import Link from "next/link";
import { CalendarDays, ChevronLeft, ChevronRight, Plus, Search } from "lucide-react";
import { AdminDashboard } from "../AdminDashboard";
import { useAdminFormat, useAdminPreferences } from "../AdminPreferences";
import { TutorClassesPanel } from "@/components/tutor/TutorClassesPanel";
import { Avatar, Bar, Options } from "../learners/Common";
import s from "../learners/learners.module.css";
import css from "./batches.module.css";
import {
  addDays,
  clockLabel,
  dateLabel,
  indiaSlot,
  timeLabel,
  weekdays,
  type Batch,
  type ClassRow,
  type Detail,
  type Directory,
} from "@shared/lib/admin-batches";
import { indiaDay } from "@shared/lib/admin-learners";
import { formatSupportStatusLabel, formatSupportTime, ticketRequesterName, type SupportTicket } from "@shared/lib/support";
import { Assignment, ClassDialog, CreateBatch, useQuery } from "./Forms";

function Badge({ value }: { value: string }) {
  return (
    <span className={css.badge} data-status={value}>
      {value.replaceAll("_", " ")}
    </span>
  );
}
function Button({
  href,
  children,
  primary = false,
}: {
  href: string;
  children: ReactNode;
  primary?: boolean;
}) {
  return (
    <Link href={href} className={primary ? s.primary : s.btn}>
      {children}
    </Link>
  );
}
function Heading({
  title,
  crumb,
  children,
  subtitle,
}: {
  title: string;
  crumb: string;
  children?: ReactNode;
  subtitle: string;
}) {
  return (
    <header className={s.row}>
      <div>
        <div className={s.crumb}>
          <Link href="/admin/batches">Batches and schedule</Link> / <strong>{crumb}</strong>
        </div>
        <h1>{title}</h1>
        <p className={s.sub}>{subtitle}</p>
      </div>
      <div className={s.actions}>{children}</div>
    </header>
  );
}
const batchUrl = (id: string, view = "") =>
  "/admin/batches?id=" + encodeURIComponent(id) + (view ? "&view=" + view : "");
const active = (batch: Batch) => !["Completed", "Draft"].includes(batch.status);
const state = (batch: Batch) =>
  active(batch) ? (indiaDay(new Date(batch.start)) > indiaDay() ? "Upcoming" : "Running") : batch.status;
const grades = (batch: Batch) => (batch.grades.length ? "Grades " + batch.grades.join(", ") : "—");
const calendarUrl = (id?: string) => "/admin/calendar" + (id ? "?batch=" + encodeURIComponent(id) : "");

function BatchList({ data }: { data: Directory }) {
  const [search, setSearch] = useState(""),
    [course, setCourse] = useState(""),
    [status, setStatus] = useState(""),
    [tab, setTab] = useState("All"),
    [page, setPage] = useState(0);
  const items = data.batches;
  const unlinkedActive = items.filter((batch) => active(batch) && !batch.courseId).length;
  const matches = items.filter(
    (b) =>
      [b.code, b.course, b.tutor].some((value) =>
        value.toLowerCase().includes(search.trim().toLowerCase()),
      ) &&
      (!course || b.courseId === course) &&
      (!status || [state(b), b.status].includes(status)),
  );
  const rows = matches.filter((b) => tab === "All" || state(b) === tab);
  const count = (name: string) =>
    name === "All" ? matches.length : matches.filter((b) => state(b) === name).length;
  const offset = Math.min(page, Math.max(0, Math.ceil(rows.length / 6) - 1)) * 6;
  return (
    <>
      <Heading title="Batches" crumb="All batches" subtitle="Courses, tutors and seats for every batch.">
        <Button href="/admin/calendar">Class calendar</Button>
        <Button href="/admin/batches?view=create" primary>
          <Plus size={16} /> Create batch
        </Button>
      </Heading>
      <div className={s.stats}>
        {[
          [items.filter((b) => state(b) === "Running").length, "Running batches"],
          [
            items.filter(
              (b) =>
                state(b) === "Upcoming" && indiaDay(new Date(b.start)).slice(0, 7) === indiaDay().slice(0, 7),
            ).length,
            "Starting this month",
          ],
          [
            items.filter(active).reduce((total, b) => total + Math.max(0, b.capacity - b.seats), 0),
            "Seats open",
          ],
          [items.filter((b) => active(b) && !b.tutorId).length, "Need a tutor"],
        ].map(([value, label]) => (
          <div className={s.card} key={label}>
            <strong>{value}</strong>
            {label}
          </div>
        ))}
      </div>
      {unlinkedActive > 0 && (
        <p role="status">{unlinkedActive} active {unlinkedActive === 1 ? "batch needs" : "batches need"} a course assignment. These batches and their seats are included in the totals above.</p>
      )}
      <section className={s.card}>
        <div className={s.tools}>
          <label>
            <Search size={16} />
            <input
              aria-label="Search batches"
              placeholder="Search by batch ID, course or tutor"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(0);
              }}
            />
          </label>
          <select
            aria-label="Course"
            value={course}
            onChange={(e) => {
              setCourse(e.target.value);
              setPage(0);
            }}
          >
            <option value="">Course</option>
            <Options items={data.courses} />
          </select>
          <select
            aria-label="Status"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setTab("All");
              setPage(0);
            }}
          >
            <option value="">Status</option>
            {["Running", "Upcoming", "Completed", "Draft", "Full", "Needs tutor"].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </div>
        <div className={s.tabs}>
          {["All", "Running", "Upcoming", "Completed", "Draft"].map((x) => (
            <button
              type="button"
              key={x}
              aria-pressed={tab === x}
              onClick={() => {
                setTab(x);
                setPage(0);
              }}
            >
              {x} <span>{count(x)}</span>
            </button>
          ))}
        </div>
        <div className={s.scroll}>
          <table>
            <thead>
              <tr>
                {["Batch", "Course", "Level", "Tutor", "Schedule", "Seats", "Status", "Action"].map((x) => (
                  <th key={x}>{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(offset, offset + 6).map((b) => (
                <tr key={b.id}>
                  <td data-label="Batch">{b.code}</td>
                  <td data-label="Course">
                    <b>{b.course}</b>
                    <small>
                      {state(b) === "Upcoming"
                        ? "Starts " + dateLabel(b.start)
                        : b.weeks
                          ? b.weeks + " weekly classes"
                          : ""}
                    </small>
                  </td>
                  <td data-label="Level">{grades(b)}</td>
                  <td data-label="Tutor">{b.tutor || "No tutor yet"}</td>
                  <td data-label="Schedule">{b.schedule}</td>
                  <td data-label="Seats">
                    <div className={s.flex}>
                      <Bar value={Math.min(100, (100 * b.seats) / Math.max(1, b.capacity))} />
                      {b.seats}/{b.capacity}
                    </div>
                  </td>
                  <td data-label="Status">
                    <Badge value={b.status} />
                  </td>
                  <td data-label="Action">
                    <Link className={s.link} href={batchUrl(b.id, active(b) && !b.tutorId ? "assign" : "")}>
                      {active(b) && !b.tutorId ? "Assign" : "Open"} →
                    </Link>
                  </td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={8}>No batches match these filters.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className={s.row}>
          <span>
            {rows.length
              ? "Showing " +
                (offset + 1) +
                "–" +
                Math.min(offset + 6, rows.length) +
                " of " +
                rows.length +
                " batches"
              : "0 batches"}
          </span>
          <div className={s.actions}>
            <button className={s.btn} disabled={!offset} onClick={() => setPage(offset / 6 - 1)}>
              Previous
            </button>
            <button
              className={s.primary}
              disabled={offset + 6 >= rows.length}
              onClick={() => setPage(offset / 6 + 1)}
            >
              Next
            </button>
          </div>
        </div>
      </section>
    </>
  );
}
const editable = (row: ClassRow) => row.status === "SCHEDULED";
type DialogRequest = { row: ClassRow; cancel?: boolean };
function BatchDetails({
  detail,
  onClass,
  onAssign,
}: {
  detail: Detail;
  onClass: (value: DialogRequest) => void;
  onAssign: () => void;
}) {
  const b = detail.batch;
  const { date } = useAdminFormat();
  const { preferences } = useAdminPreferences();
  const future = detail.classes.filter(
    (row) => ["SCHEDULED", "ONGOING"].includes(row.status) && new Date(row.endsAt) > new Date(),
  );
  const done = detail.classes.filter((row) => row.status === "COMPLETED").length;
  return (
    <>
      <Heading
        title={b.code}
        crumb={"All batches / " + b.code}
        subtitle={b.course + " · " + grades(b) + (b.weeks ? " · " + b.weeks + " weekly classes" : "")}
      >
        <Button href="/admin/batches">Back to batches</Button>
        <Button href={calendarUrl(b.id)}>
          <CalendarDays size={15} /> Class calendar
        </Button>
        {active(b) && b.tutorId && b.courseId && (
          <button className={s.primary} onClick={onAssign}>
            <Plus size={16} /> Assign learners
          </button>
        )}
        {b.courseId && (active(b) || b.status === "Draft") && (
          <Button href={batchUrl(b.id, "assign")} primary={!b.tutorId}>
            {b.tutorId ? "Change tutor" : "Assign tutor and learners"}
          </Button>
        )}
      </Heading>
      <div className={s.stats}>
        <section className={s.card}>
          <small>TUTOR</small>
          <div className={s.flex}>
            <Avatar name={b.tutor || "?"} />
            <b>{b.tutor || "No tutor yet"}</b>
          </div>
        </section>
        <section className={s.card}>
          <small>SCHEDULE</small>
          <b>{b.schedule}</b>
          <small>{b.duration ? b.duration + " min · " : ""}IST</small>
        </section>
        <section className={s.card}>
          <small>SEATS</small>
          <b>
            {b.seats} of {b.capacity}
          </b>
          <Bar value={Math.min(100, (100 * b.seats) / Math.max(b.capacity, 1))} />
        </section>
        <section className={s.card}>
          <small>PROGRESS</small>
          <b>
            {done} of {b.weeks || detail.classes.length} classes completed
          </b>
          <Bar value={Math.min(100, (100 * done) / Math.max(b.weeks, detail.classes.length, 1))} />
        </section>
      </div>
      <div className={css.layout}>
        <div className={css.stack}>
          <section className={s.card}>
            <h2>Learners</h2>
            <div className={s.scroll}>
              <table className={css.roster}>
                <thead>
                  <tr>
                    {["Learner", "Grade", "Progress", "Attendance"].map((x) => (
                      <th key={x}>{x}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {detail.learners.map((l) => (
                    <tr key={l.id}>
                      <td data-label="Learner">
                        <div className={s.flex}>
                          <Avatar name={l.name} />
                          <div>
                            <Link href={"/admin/learners?student=" + encodeURIComponent(l.id)}>
                              <b>{l.name}</b>
                            </Link>
                            <small>
                              {l.id}
                              {l.status ? " · " + l.status : ""}
                            </small>
                          </div>
                        </div>
                      </td>
                      <td data-label="Grade">{l.grade}</td>
                      <td data-label="Progress">
                        <div className={s.flex}>
                          <Bar value={l.progress ?? null} />
                          {l.progress == null ? "—" : l.progress + "%"}
                        </div>
                      </td>
                      <td data-label="Attendance">{l.attendance == null ? "—" : l.attendance + "%"}</td>
                    </tr>
                  ))}
                  {!detail.learners.length && (
                    <tr>
                      <td colSpan={4}>No learners assigned yet.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
          <section className={s.card}>
            <div className={s.row}>
              <h2>Upcoming classes</h2>
              <Link className={s.link} href={calendarUrl(b.id)}>
                View calendar →
              </Link>
            </div>
            {future.map((row, i) => (
              <div className={css.classLine} key={row.id}>
                <div className={css.day}>
                  {date(row.startsAt, { day: "numeric", month: "short" })}
                </div>
                <div>
                  <b>{row.title}</b> <Badge value={i === 0 && editable(row) ? "Next" : row.status} />
                  <small>
                    {date(row.startsAt, { timeStyle: "short" })} – {date(row.endsAt, { timeStyle: "short" })} · {preferences.timeZone} · {row.tutor || "No tutor yet"}
                  </small>
                </div>
                {editable(row) && b.status !== "Draft" && (
                  <div className={s.actions}>
                    <button className={s.link} onClick={() => onClass({ row })}>
                      Reschedule
                    </button>
                    <button onClick={() => onClass({ row, cancel: true })}>Cancel</button>
                  </div>
                )}
              </div>
            ))}
            {!future.length && <p className={s.sub}>No upcoming classes.</p>}
          </section>
        </div>
        <section className={s.card}>
          <h2>Batch details</h2>
          <dl className={css.facts}>
            {[
              ["Course", b.course],
              ["Level", grades(b) + (b.level ? " · Level " + b.level : "")],
              ["Status", <Badge key="status" value={b.status} />],
              ["Starts", dateLabel(b.start)],
              ["Ends", dateLabel(b.end)],
              ["Mode", "Live online · IST"],
              ["Seats", b.seats + " of " + b.capacity + " · " + b.waitlisted + " waitlisted"],
              ["Minimum to start", b.minimum ?? "—"],
              ["Parent checkout", b.visible === false ? "Hidden" : "Visible when eligible"],
              ["Created", b.created ? dateLabel(b.created) + (b.creator ? " by " + b.creator : "") : "—"],
            ].map(([label, value]) => (
              <div key={String(label)}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </>
  );
}

type PendingReschedule = {
  id: string;
  tutorId: string;
  classId?: string;
  classTitle?: string;
  currentStartsAt?: string;
  requestedDay?: string;
  requestedTime?: string;
  requestedStartsAt?: string;
  reason?: string;
  status: string;
};

function Calendar({
  data,
  revision,
  onClass,
  batchId,
  hosting,
  onRescheduleDecided,
}: {
  data: Directory;
  revision: number;
  onClass: (value: DialogRequest) => void;
  batchId: string;
  hosting: boolean;
  onRescheduleDecided: (message: string) => void;
}) {
  const [day, setDay] = useState(indiaDay),
    [view, setView] = useState("Week"),
    [course, setCourse] = useState(""),
    [tutor, setTutor] = useState(""),
    [selected, select] = useState(""),
    [rescheduleRows, setRescheduleRows] = useState<SupportTicket[]>([]),
    [pendingRequests, setPendingRequests] = useState<PendingReschedule[]>([]),
    [decidingId, setDecidingId] = useState(""),
    [decisionError, setDecisionError] = useState("");
  const todayKey = indiaDay();
  useEffect(() => {
    if (hosting) return;
    const controller = new AbortController();
    fetch("/api/admin/support?audience=tutor&status=active&topic=schedule", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!controller.signal.aborted && json?.rows) {
          setRescheduleRows(json.rows as SupportTicket[]);
        }
      })
      .catch(() => {});
    void fetch("/api/admin/requests?kind=RESCHEDULE&status=PENDING&limit=50", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return;
        const body = await res.json();
        if (!controller.signal.aborted && Array.isArray(body.items)) {
          setPendingRequests(body.items);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [hosting, revision]);
  async function decideReschedule(reqItem: PendingReschedule, status: "APPROVED" | "REJECTED") {
    setDecidingId(reqItem.id);
    setDecisionError("");
    try {
      const res = await fetch("/api/admin/requests", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: reqItem.id,
          status,
          decisionNote: status === "APPROVED" ? "Approved reschedule request." : "Reschedule request declined.",
        }),
      });
      const body = await res.json();
      if (!res.ok) throw Error(body.error || "Could not update reschedule request.");
      setPendingRequests((prev) => prev.filter((r) => r.id !== reqItem.id));
      onRescheduleDecided(
        status === "APPROVED"
          ? `Rescheduled "${reqItem.classTitle || "class"}" to ${reqItem.requestedDay} ${reqItem.requestedTime} IST.`
          : `Declined reschedule request for "${reqItem.classTitle || "class"}".`,
      );
    } catch (err) {
      setDecisionError(err instanceof Error ? err.message : "Could not update reschedule request.");
    } finally {
      setDecidingId("");
    }
  }
  const monthDay = day.slice(0, 7) + "-01";
  const weekStart = (key: string) => addDays(key, -((new Date(key).getUTCDay() + 6) % 7));
  const from = weekStart(view === "Month" ? monthDay : day),
    to = addDays(from, view === "Month" ? 42 : 7);
  const { value, error } = useQuery<{ classes: ClassRow[] }>(hosting ? null : "?from=" + from + "&to=" + to, revision, 15000);
  const rows = (value?.classes || []).filter(
    (row) =>
      (!batchId || row.batchId === batchId) &&
      (!course || row.courseId === course) &&
      (!tutor || row.tutorId === tutor),
  );
  const current = rows.find((row) => row.id === selected) || rows[0];
  const days = Array.from({ length: view === "Month" ? 42 : 7 }, (_, i) => addDays(from, i));
  const times = [
    ...new Set(
      rows.map((row) =>
        new Intl.DateTimeFormat("en-GB", {
          timeZone: "Asia/Kolkata",
          hour: "2-digit",
          minute: "2-digit",
        }).format(new Date(row.startsAt)),
      ),
    ),
  ].sort();
  const go = (direction: number) =>
    setDay(
      view === "Month"
        ? new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1 + direction, 1)).toISOString().slice(0, 10)
        : addDays(day, 7 * direction),
    );
  const event = (row: ClassRow) => (
    <button
      type="button"
      key={row.id}
      className={css.event}
      aria-pressed={current?.id === row.id}
      data-status={row.status}
      onClick={() => select(row.id)}
    >
      <b>{row.code}</b>
      <small>{row.status === "COMPLETED" ? "Completed" : row.tutor || "No tutor yet"}</small>
    </button>
  );
  return (
    <>
      <Heading
        title="Class calendar"
        crumb="Class calendar"
        subtitle="Attendance, reschedule and cancel for every live class."
      >
        <Button href={hosting ? calendarUrl(batchId) : "/admin/calendar?view=host"}>
          {hosting ? "Back to calendar" : "Host and record classes"}
        </Button>
        {batchId && <Button href={batchUrl(batchId)}>Back to batch</Button>}
      </Heading>
      {hosting ? (
        <section className={s.card}>
          <TutorClassesPanel active history={false} />
        </section>
      ) : (
        <>
          <div className={css.calToolbar}>
            <div className={css.calNav}>
              <button type="button" className={s.btn} onClick={() => setDay(indiaDay())}>
                Today
              </button>
              <button type="button" className={css.calArrow} aria-label="Previous period" onClick={() => go(-1)}>
                <ChevronLeft size={16} />
              </button>
              <button type="button" className={css.calArrow} aria-label="Next period" onClick={() => go(1)}>
                <ChevronRight size={16} />
              </button>
              <h2 className={css.calRange}>
                {view === "Month"
                  ? new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric" }).format(
                      new Date(monthDay + "T12:00Z"),
                    )
                  : dateLabel(from) + " – " + dateLabel(addDays(to, -1))}
              </h2>
            </div>
            <div className={css.calControls}>
              <select
                className={css.calSelect}
                aria-label="Course filter"
                value={course}
                onChange={(e) => setCourse(e.target.value)}
              >
                <option value="">Course</option>
                <Options items={data.courses} />
              </select>
              <select
                className={css.calSelect}
                aria-label="Tutor filter"
                value={tutor}
                onChange={(e) => setTutor(e.target.value)}
              >
                <option value="">Tutor</option>
                <Options items={data.tutors} />
              </select>
              <div className={css.switch}>
                {["Week", "Month", "List"].map((mode) => (
                  <button key={mode} type="button" aria-pressed={view === mode} onClick={() => setView(mode)}>
                    {mode}
                  </button>
                ))}
              </div>
            </div>
          </div>
          {error && <p role="alert">{error}</p>}
          {decisionError && <p role="alert">{decisionError}</p>}
          {pendingRequests.length > 0 && (
            <section className={s.card} aria-label="Tutor reschedule requests">
              <h2>Tutor reschedule requests ({pendingRequests.length})</h2>
              <div style={{ display: "grid", gap: "12px", marginTop: "10px" }}>
                {pendingRequests.map((reqItem) => {
                  const tutorName = data.tutors.find((t) => t.id === reqItem.tutorId)?.name || reqItem.tutorId;
                  return (
                    <div
                      key={reqItem.id}
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "12px",
                        padding: "12px 14px",
                        borderRadius: "12px",
                        border: "1px solid #e4e1d9",
                        background: "#faf9f5",
                      }}
                    >
                      <div style={{ minWidth: "220px", flex: 1 }}>
                        <strong>{reqItem.classTitle || reqItem.classId}</strong>
                        <p className={s.sub} style={{ marginTop: "2px" }}>
                          {tutorName}
                          {reqItem.currentStartsAt
                            ? ` · Current: ${dateLabel(reqItem.currentStartsAt)} ${timeLabel(reqItem.currentStartsAt)}`
                            : ""}
                          {reqItem.requestedDay && reqItem.requestedTime
                            ? ` → Requested: ${dateLabel(reqItem.requestedDay)} ${clockLabel(reqItem.requestedTime)} IST`
                            : ""}
                        </p>
                        {reqItem.reason && (
                          <p className={s.sub} style={{ marginTop: "4px" }}>
                            Reason: {reqItem.reason}
                          </p>
                        )}
                      </div>
                      <div className={s.actions}>
                        <button
                          type="button"
                          className={s.primary}
                          disabled={decidingId === reqItem.id}
                          onClick={() => void decideReschedule(reqItem, "APPROVED")}
                        >
                          {decidingId === reqItem.id ? "Saving…" : "Approve"}
                        </button>
                        <button
                          type="button"
                          className={s.btn}
                          disabled={decidingId === reqItem.id}
                          onClick={() => void decideReschedule(reqItem, "REJECTED")}
                        >
                          Reject
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
          <div className={css.calLayout}>
            <section className={s.card} aria-label={view + " calendar"}>
              {!value ? (
                <p>Loading classes…</p>
              ) : view === "List" ? (
                <div>
                  {rows.map((row) => (
                    <div className={css.classLine} key={row.id}>
                      {event(row)}{" "}
                      <span>
                        {dateLabel(row.startsAt)} · {timeLabel(row.startsAt)}
                        <small>{row.title}</small>
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className={s.scroll}>
                  <div className={view === "Month" ? css.month : css.week}>
                    {view === "Week" && <span />}
                    {days.slice(0, 7).map((key) => (
                      <b className={css.column} data-today={key === todayKey} key={key}>
                        {weekdays[new Date(key).getUTCDay()]!.slice(0, 3)}{" "}
                        {view === "Week" ? Number(key.slice(-2)) : ""}
                      </b>
                    ))}
                    {view === "Month"
                      ? days.map((key) => (
                          <div key={key} className={css.cell} data-today={key === todayKey}>
                            <small>{Number(key.slice(-2))}</small>
                            {rows.filter((row) => indiaDay(new Date(row.startsAt)) === key).map(event)}
                          </div>
                        ))
                      : times.map((time) => (
                          <div className={css.gridRow} key={time}>
                            <small>{clockLabel(time)}</small>
                            {days.map((key) => (
                              <div key={key} className={css.cell} data-today={key === todayKey}>
                                {rows
                                  .filter(
                                    (row) =>
                                      indiaDay(new Date(row.startsAt)) === key &&
                                      +indiaSlot(key, time) ===
                                        Math.floor(+new Date(row.startsAt) / 60000) * 60000,
                                  )
                                  .map(event)}
                              </div>
                            ))}
                          </div>
                        ))}
                  </div>
                </div>
              )}
              {value && !rows.length && <p className={s.sub}>No classes in this period.</p>}
            </section>
            {current && (
              <section className={`${s.card} ${css.calDetail}`}>
                <div className={css.eyebrow}>
                  {current.code} · {dateLabel(current.startsAt)}
                </div>
                <h2>{current.title}</h2>
                <p className={s.sub}>
                  {current.course} · {timeLabel(current.startsAt)} – {timeLabel(current.endsAt)}
                </p>
                <dl className={css.facts}>
                  <div>
                    <dt>Tutor</dt>
                    <dd>{current.tutor || "No tutor yet"}</dd>
                  </div>
                  <div>
                    <dt>Learners</dt>
                    <dd>
                      {current.seats} of {current.capacity} seats
                    </dd>
                  </div>
                  <div>
                    <dt>Last class attendance</dt>
                    <dd>
                      {current.lastAttendance
                        ? current.lastAttendance.present + " of " + current.lastAttendance.marked + " marked"
                        : "—"}
                    </dd>
                  </div>
                </dl>
                <Badge value={current.status} />
                {editable(current) && (
                  <div className={css.calActions}>
                    <button type="button" className={s.primary} onClick={() => onClass({ row: current })}>
                      Reschedule
                    </button>
                    <button type="button" className={s.btn} onClick={() => onClass({ row: current, cancel: true })}>
                      Cancel class
                    </button>
                  </div>
                )}
              </section>
            )}
          </div>
          <section className={css.reqCard} aria-label="Reschedule requests">
            <div className={css.reqHead}>
              <div>
                <h2>Reschedule requests</h2>
                <p className={s.sub}>Review proposed class times submitted by tutors.</p>
              </div>
              <span className={css.reqBadge}>{rescheduleRows.length} pending</span>
            </div>
            {!rescheduleRows.length ? (
              <div className={css.reqEmpty}>
                <span>No pending reschedule requests.</span>
                <Link href="/admin/support?audience=tutor">Open tutor support →</Link>
              </div>
            ) : (
              <div className={s.scroll}>
                <table className={css.reqTable}>
                  <thead>
                    <tr>
                      <th>Request</th>
                      <th>Tutor</th>
                      <th>Status</th>
                      <th>Last message</th>
                      <th>Updated</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rescheduleRows.map((req) => (
                      <tr key={req.id}>
                        <td data-label="Request">
                          <strong>{req.subject}</strong>
                        </td>
                        <td data-label="Tutor">{ticketRequesterName(req)}</td>
                        <td data-label="Status">
                          <span className={css.badge} data-status={req.status === "open" ? "Needs tutor" : "Scheduled"}>
                            {formatSupportStatusLabel(req.status, "admin", "tutor")}
                          </span>
                        </td>
                        <td data-label="Last message" className={css.reqPreview}>
                          {req.messages[req.messages.length - 1]?.message || "—"}
                        </td>
                        <td data-label="Updated">{formatSupportTime(req.updatedAt)}</td>
                        <td data-label="Actions" className={css.reqBtns}>
                          <Link className={s.btn} href="/admin/support?audience=tutor">
                            Reject
                          </Link>
                          <Link className={s.primary} href="/admin/support?audience=tutor">
                            Review
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}

export function BatchWorkspace({ calendar = false }: { calendar?: boolean }) {
  const router = useRouter(),
    params = useSearchParams();
  const id = calendar ? "" : params.get("id") || "",
    view = params.get("view") || "";
  const [revision, refresh] = useState(0),
    [message, setMessage] = useState(""),
    [dialog, setDialog] = useState<DialogRequest>(),
    [assigning, assign] = useState(false);
  const catalog = useQuery<Directory>("", revision);
  const detail = useQuery<Detail>(id ? "?id=" + encodeURIComponent(id) : null, revision);
  function done(text: string, href?: string) {
    setMessage(text);
    setDialog(undefined);
    assign(false);
    refresh((n) => n + 1);
    if (href) router.push(href);
  }
  return (
    <AdminDashboard
      activePath={calendar ? "/admin/calendar" : "/admin/batches"}
      module={
        <main className={s.page} id="main">
          {message && (
            <div role="status" className={css.note}>
              {message}
            </div>
          )}
          {(catalog.error || detail.error) && <div role="alert">{catalog.error || detail.error}</div>}
          {!catalog.value && !catalog.error && <p>Loading batches…</p>}
          {catalog.value &&
            (calendar ? (
              <Calendar
                data={catalog.value}
                revision={revision}
                onClass={setDialog}
                batchId={params.get("batch") || ""}
                hosting={view === "host"}
                onRescheduleDecided={(msg) => done(msg)}
              />
            ) : view === "create" ? (
              <>
                <Heading
                  title="Create a batch"
                  crumb="Create batch"
                  subtitle="Pick the course, level and start date. Assign tutors and learners next."
                >
                  <Button href="/admin/batches">Cancel</Button>
                </Heading>
                <CreateBatch
                  key={params.get("course")}
                  data={catalog.value}
                  initialCourseId={params.get("course") || undefined}
                  done={(result, draft) => done(result.message, batchUrl(result.id, draft ? "" : "assign"))}
                />
              </>
            ) : id ? (
              detail.value ? (
                view === "assign" ? (
                  <>
                    <Heading
                      title="Assign tutor and learners"
                      crumb={detail.value.batch.code + " / Assign"}
                      subtitle={[
                        detail.value.batch.course,
                        detail.value.batch.schedule,
                        dateLabel(detail.value.batch.start),
                      ].join(" · ")}
                    >
                      <Button href={batchUrl(id)}>Back</Button>
                    </Heading>
                    <Assignment
                      key={id + ":" + revision}
                      detail={detail.value}
                      done={(result) => done(result.message, result.partial ? undefined : batchUrl(id))}
                    />
                  </>
                ) : (
                  <BatchDetails detail={detail.value} onClass={setDialog} onAssign={() => assign(true)} />
                )
              ) : (
                !detail.error && <p>Loading batch details…</p>
              )
            ) : (
              <BatchList data={catalog.value} />
            ))}
          {dialog && (
            <ClassDialog
              row={dialog.row}
              cancel={dialog.cancel}
              tutors={catalog.value?.tutors || []}
              close={() => setDialog(undefined)}
              done={(result) => done(result.message)}
            />
          )}
          {assigning && detail.value && (
            <Assignment
              detail={detail.value}
              close={() => assign(false)}
              done={(result) => done(result.message)}
            />
          )}
        </main>
      }
    />
  );
}
