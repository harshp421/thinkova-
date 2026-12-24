"use client";

import { useState, useEffect } from "react";
import Image from "next/image";
import { ArrowRight, FileText, Search } from "lucide-react";
import type { TutorClassSession } from "@shared/lib/class-session-schema";
import css from "./BatchExplorer.module.css";
import { GameProgress } from "@/components/learning/GameProgress";

type Batch = {
  id: string;
  batchCode: string;
  gradeLevels: number[];
  status: string;
  dayOfWeek: string;
  startTime: string;
  startDate: string;
};
type Offering = {
  batchId: string;
  courseId: string;
  title: string;
  track: string;
  summary?: string;
  weeks: number | null;
  tutorName?: string;
};
export type BatchData = {
  batches: Batch[];
  offerings: Offering[];
  students: { id: string; name?: string; batchId: string; courseId: string }[];
};
type Learner = {
  id: string;
  name: string;
  avatar?: string;
  done: number;
  total: number | null;
  lastActive?: string;
  currentWeek?: number;
};
type Detail = {
  student: Learner;
  attendance: { held: number; present: number };
  open: number;
  activity: { title: string; date: string; kind: string; status: string }[];
};
const date = (
  value: string,
  options: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" },
) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", ...options }).format(new Date(value));
const countLabel = (n: number) => n + " student" + (n === 1 ? "" : "s");
const pageSize = 5;

function grade(b: Batch) {
  const grades = b.gradeLevels ?? [];
  return grades.length > 1
    ? "Grades " + Math.min(...grades) + "–" + Math.max(...grades)
    : grades.length
      ? "Grade " + grades[0]
      : "All grades";
}
function week(b: Batch, c: Offering) {
  if (b.status === "COMPLETED") return c.weeks || 0;
  const days = Math.floor((Date.now() - Date.parse(b.startDate)) / 86400000);
  return Number.isFinite(days) ? Math.max(0, Math.min(c.weeks || Infinity, Math.floor(days / 7) + 1)) : 0;
}
function picture(c: Offering) {
  const key = (c.track + " " + c.courseId).toLowerCase();
  return key.includes("robot")
    ? "rover-color"
    : key.includes("ai")
      ? "tracks-ai"
      : key.includes("game")
        ? "tracks-games"
        : key.includes("electro")
          ? "tracks-electronics"
          : "tracks-product";
}
function SearchBox({ label, value, change }: { label: string; value: string; change: (v: string) => void }) {
  return (
    <label className={css.search}>
      <Search size={20} strokeWidth={3} />
      <input
        aria-label={label}
        placeholder={label}
        type="search"
        value={value}
        onChange={(e) => change(e.target.value)}
      />
    </label>
  );
}
function Avatar({ s }: { s: Learner }) {
  return (
    <span className={css.avatar}>
      {s.avatar ? (
        <Image src={s.avatar} alt="" width={64} height={64} />
      ) : (
        s.name
          .split(" ")
          .slice(0, 2)
          .map((n) => n[0])
          .join("")
          .toUpperCase()
      )}
    </span>
  );
}
function Pace({ s, current }: { s: Learner; current: number }) {
  const expected = Math.min(current, s.total ?? current);
  const label =
    !expected && !s.done
      ? "Not started"
      : s.done >= expected
        ? "On track"
        : s.done === expected - 1
          ? "In progress"
          : "Needs attention";
  return (
    <span className={css.badge} data-state={label}>
      {label}
    </span>
  );
}
function Lessons({ s }: { s: Learner }) {
  return (
    <>
      {s.done}
      {s.total ? " of " + s.total : ""}
    </>
  );
}
export function BatchExplorer({
  data,
  classes,
  path,
  dashboard,
  roster,
}: {
  data: BatchData;
  classes: TutorClassSession[];
  path: string;
  dashboard: () => void;
  roster: (id: string) => void;
}) {
  const [filter, setFilter] = useState("");
  const [name, setName] = useState("");
  const [page, setPage] = useState(0);
  const [response, setResponse] = useState<{
    path: string;
    students?: Learner[];
    detail?: Detail;
    error?: string;
  }>();
  const params = new URLSearchParams(path);
  const id = params.get("batchId"),
    courseId = params.get("courseId"),
    sid = params.get("studentId");
  const showList = params.get("view") === "students" || !!sid;
  const options = data.offerings.flatMap((c) => {
    const b = data.batches.find((b) => b.id === c.batchId);
    if (!b) return [];
    const count = new Set(
      data.students.filter((s) => s.batchId === b.id && s.courseId === c.courseId).map((s) => s.id),
    ).size;
    const next = classes.find((v) => v.batchId === b.id && v.courseId === c.courseId);
    const href = "#batches?" + new URLSearchParams({ batchId: b.id, courseId: c.courseId });
    return [{ b, c, count, next, href, current: week(b, c) }];
  });
  const selected = options.find((o) => o.b.id === id && o.c.courseId === courseId);
  const activePath = selected && showList ? path : "";
  useEffect(() => {
    setResponse(undefined);
    if (!activePath) return;
    const controller = new AbortController();
    const p = new URLSearchParams(activePath);
    const single = !!p.get("studentId");
    p.set("view", single ? "student" : "students");
    void fetch("/api/tutor/batches?" + p, { cache: "no-store", signal: controller.signal })
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok || !body.success) throw Error(body.error || "Student data unavailable.");
        if (!controller.signal.aborted)
          setResponse({ path: activePath, ...(single ? { detail: body } : { students: body.students }) });
      })
      .catch((e) => {
        if (!controller.signal.aborted) setResponse({ path: activePath, error: e.message });
      });
    return () => controller.abort();
  }, [activePath]);
  useEffect(() => {
    setPage(0);
    setName("");
  }, [id, courseId]);
  const visible = options.filter(({ b, c }) =>
    [b.batchCode, b.id, c.courseId, c.title].some((v) =>
      v.toLowerCase().includes(filter.trim().toLowerCase()),
    ),
  );
  const running = visible.filter((o) => o.current > 0);
  const activeCount = new Set(running.filter((o) => o.b.status !== "COMPLETED").map((o) => o.b.id)).size;
  const upcomingCount = new Set(visible.filter((o) => !o.current).map((o) => o.b.id)).size;
  const result = response?.path === path ? response : undefined;
  const details = result?.detail;
  const list = (result?.students ?? []).filter((s) =>
    s.name.toLowerCase().includes(name.toLowerCase().trim()),
  );
  const start = Math.min(page, Math.max(0, Math.ceil(list.length / pageSize) - 1)) * pageSize;
  const crumbs = (
    <nav aria-label="Breadcrumb">
      <button onClick={dashboard}>Tutor Portal</button> /{" "}
      {id ? (
        <>
          <a href="#batches">Batches</a> /{" "}
          <strong>{sid ? "Student’s Detailing" : showList ? "View Students" : "Select Batch"}</strong>
        </>
      ) : (
        <strong>Batches</strong>
      )}
    </nav>
  );
  if (!id)
    return (
      <div className={css.flow}>
        {crumbs}
        <h1>Batches</h1>
        <p>Manage your cohorts and see how students are progressing.</p>
        <SearchBox label="Search by course or batch ID" value={filter} change={setFilter} />
        <p className={css.count}>
          Showing {activeCount} active batch{activeCount === 1 ? "" : "es"}
          {upcomingCount > 0 && " · " + upcomingCount + " upcoming"}
        </p>
        <div className={css.grid}>
          {[...running, ...visible.filter((o) => !o.current)].map(({ b, c, count, next, href, current }) => {
            const percent = c.weeks ? Math.round((100 * current) / c.weeks) : 0;
            const when = next
              ? date(next.startsAt, {
                  weekday: "short",
                  day: "numeric",
                  month: "short",
                  hour: "numeric",
                  minute: "2-digit",
                  hour12: true,
                })
              : null;
            return (
              <a key={href} href={href} className={css.card} data-upcoming={!current}>
                <div className={css.art}>
                  <Image src={"/images/" + picture(c) + ".png"} alt="" width={174} height={174} />
                </div>
                <div className={css.body}>
                  <small>{c.track}</small>
                  <h2>{c.title}</h2>
                  <p>
                    {b.batchCode} · {countLabel(count)}
                    {!current && when ? " · starts " + when : ""}
                  </p>
                  {current > 0 && (
                    <>
                      <div className={css.pills}>
                        <span>{grade(b)}</span>
                        {c.weeks && <span>{c.weeks} weeks</span>}
                      </div>
                      <div className={css.line}>
                        <b>
                          Week {current}
                          {c.weeks ? " of " + c.weeks : ""}
                        </b>
                        {c.weeks && <span>{percent}% complete</span>}
                      </div>
                      {c.weeks && <progress max={100} value={percent} />}
                    </>
                  )}
                  <div className={css.line}>
                    {current ? (
                      <span>
                        {when
                          ? "Next class: " + when
                          : b.status === "COMPLETED"
                            ? "Completed"
                            : "No upcoming class"}
                      </span>
                    ) : (
                      <span className={css.badge}>Upcoming</span>
                    )}
                    <b className={css.link}>
                      View batch <ArrowRight size={16} />
                    </b>
                  </div>
                </div>
              </a>
            );
          })}
        </div>
        {!visible.length && <p>{filter ? "No matching courses or batches." : "No assigned courses yet."}</p>}
      </div>
    );
  if (!selected)
    return (
      <div className={css.flow}>
        {crumbs}
        <p>
          This batch is unavailable. <a href="#batches">Back to batches</a>
        </p>
      </div>
    );
  const { b, c, count, current, href } = selected;
  const studentsHref = href + "&view=students";
  const title = sid ? details?.student.name || "Student details" : showList ? "Students" : c.title;
  return (
    <div className={css.flow}>
      {crumbs}
      <h1>{title}</h1>
      <p>
        {showList ? (
          <>
            <a href={href}>
              {c.title} · {b.batchCode}
            </a>
            {!sid && " · " + countLabel(result?.students?.length ?? count)}
          </>
        ) : (
          b.batchCode + " · " + grade(b) + " · " + countLabel(count)
        )}
      </p>
      {!showList ? (
        <section>
          <h2>Batch overview</h2>
          <p>{c.summary}</p>
          <dl>
            {[
              ["Course", c.title],
              ["Enrolled students", count],
              ["Batch ID", b.batchCode],
              ["Grade band", grade(b)],
              ["Tutor", c.tutorName || "Unassigned"],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          <footer>
            <button onClick={() => roster(b.id)}>Roster &amp; attendance</button>
            <a className={css.primary} href={studentsHref}>
              View students <ArrowRight size={16} />
            </a>
          </footer>
        </section>
      ) : !result ? (
        <p role="status">Loading student data…</p>
      ) : result.error ? (
        <p role="alert">
          {result.error} <a href={href}>Back to overview</a>
        </p>
      ) : !sid ? (
        <>
          <SearchBox
            label="Search by student name"
            value={name}
            change={(v) => {
              setName(v);
              setPage(0);
            }}
          />
          <section>
            <h2>Students List</h2>
            <div className={css.table}>
              <div className={css.labels}>
                <span>Student</span>
                <span>Lessons</span>
                <span>Progress</span>
                <span>Action</span>
              </div>
              {list.slice(start, start + pageSize).map((s) => (
                <div className={css.row} key={s.id}>
                  <b>
                    <Avatar s={s} />
                    {s.name}
                  </b>
                  <span>
                    <Lessons s={s} />
                  </span>
                  <Pace s={s} current={current} />
                  <a
                    href={studentsHref + "&studentId=" + encodeURIComponent(s.id)}
                    aria-label={"View details for " + s.name}
                  >
                    View details
                  </a>
                </div>
              ))}
            </div>
            <div className={css.line}>
              <span>
                {list.length
                  ? "Showing " +
                    (start + 1) +
                    "–" +
                    Math.min(start + pageSize, list.length) +
                    " of " +
                    countLabel(list.length)
                  : name
                    ? "No matching students."
                    : "No students enrolled in this course yet."}
              </span>
              {list.length > pageSize && (
                <div>
                  <button disabled={!start} onClick={() => setPage(start / pageSize - 1)}>
                    Previous
                  </button>{" "}
                  <button
                    disabled={start + pageSize >= list.length}
                    onClick={() => setPage(start / pageSize + 1)}
                  >
                    Next
                  </button>
                </div>
              )}
            </div>
          </section>
        </>
      ) : (
        details && (
          <>
            <section>
              <div className={css.person}>
                <Avatar s={details.student} />
                <div>
                  <b>{details.student.name}</b>
                  <p>
                    Enrolled in {c.title} · {grade(b)}
                  </p>
                </div>
                <Pace s={details.student} current={current} />
              </div>
              <GameProgress studentId={details.student.id} courseId={c.courseId} />
              <dl className={css.info}>
                <div>
                  <dt>Batch</dt>
                  <dd>{b.batchCode}</dd>
                </div>
                <div>
                  <dt>Course week</dt>
                  <dd>{current ? "Week " + current + (c.weeks ? " of " + c.weeks : "") : "Upcoming"}</dd>
                </div>
                <div>
                  <dt>Last active</dt>
                  <dd>
                    {details.student.lastActive ? date(details.student.lastActive) : "No recorded activity"}
                  </dd>
                </div>
              </dl>
            </section>
            <div className={css.stats}>
              <section>
                <strong>
                  <Lessons s={details.student} />
                </strong>
                Lessons completed
              </section>
              <section>
                <strong>
                  {details.attendance.present} of {details.attendance.held}
                </strong>
                Live classes attended
              </section>
              <section>
                <strong>{details.open}</strong>Open doubt{details.open === 1 ? "" : "s"}
              </section>
            </div>
            <section>
              <h2>Recent activity</h2>
              {details.activity.map((item, i) => (
                <div className={css.event} key={i}>
                  {item.status !== "Open" && item.status !== "Answered" && <FileText size={20} />}
                  <div>
                    <b>{item.title}</b>
                    <p>
                      {item.kind} · {date(item.date, { day: "numeric", month: "short" })}
                    </p>
                  </div>
                  <span className={css.badge} data-state={item.status}>
                    {item.status}
                  </span>
                </div>
              ))}
              {!details.activity.length && <p>No recent activity.</p>}
              <footer>
                <a href={studentsHref} className={css.primary}>
                  Back to students
                </a>
              </footer>
            </section>
          </>
        )
      )}
    </div>
  );
}
