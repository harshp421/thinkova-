"use client";

import { useAdminFormat } from "../AdminPreferences";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { CheckCircle2, ChevronDown, CirclePlay, Download, Gamepad2, Search, Sparkles, Upload } from "lucide-react";
import { Preview } from "@/components/tutor/CourseEditor";
import { builderGrades, builderReviewItems, gradeLabel, type Draft } from "@shared/lib/course-builder";
import { subscriptionPriceLabels, subscriptionPriceSummary } from "@shared/lib/subscription-pricing";
import { AdminDashboard } from "../AdminDashboard";
import { Modal } from "../learners/Common";
import s from "./courseReviews.module.css";

const route = "/admin/course-reviews";
const api = "/api/admin/course-reviews";
const statuses = { Pending: "In review", Rejected: "Changes requested", Published: "Live", Draft: "Draft" } as const;
type Summary = { id: string; title: string; track?: string; tutor?: string; grades: string; status: Draft["status"];
  live: boolean; source: "catalog" | "builder"; submittedAt?: string; levels?: number; lessons?: number };
type Teaching = { id: string; live: boolean; batches: { id: string; code: string; status: string; tutor?: string; canAssign: boolean }[] };
type Review = Draft & Teaching & { source: "builder"; tutor?: string; track?: string };
type CatalogCourse = Teaching & { source: "catalog"; title: string; tutor?: string; track?: string; grades?: string;
  summary?: string; duration?: string; weeklyPlan?: { week: number; title: string; subtitle?: string }[] };
const courseLink = (id: string, release = false) => route + "?" + new URLSearchParams({ course: id, ...(release ? { release: "1" } : {}) });
const itemLabels = { lesson: "Lesson", video: "Video", material: "Study material", task: "Build task", test: "Level test" } as const;

function Breadcrumb({ title }: { title?: string }) {
  return <div className={s.crumb}>Course builder <span>/</span>
    {title ? <><Link href={route}>All courses</Link><span>/</span><strong>{title}</strong></> : <strong>All courses</strong>}
  </div>;
}

function Badge({ status }: { status: string }) {
  return <span className={s.badge} data-status={status}>{status}</span>;
}

function Check({ approved }: { approved: boolean }) {
  return <span className={s.check} data-approved={approved} aria-label={approved ? "Approved" : "Pending"} role="img">
    {approved && <CheckCircle2 size={12} />}
  </span>;
}

function CourseVideo({ src, name }: { src: string; name: string }) {
  const player = useRef<HTMLVideoElement>(null);
  const [started, setStarted] = useState(false);
  return <div className={s.player}>
    <video ref={player} className={s.video} aria-label={name} controls={started} preload="none" src={src} />
    {!started && <button aria-label={"Play " + name} onClick={() => {
      setStarted(true);
      void player.current?.play().catch(() => player.current?.focus());
    }}><CirclePlay size={23} /></button>}
  </div>;
}

async function request<T>(url: string, signal?: AbortSignal, body?: object, method = "POST"): Promise<T> {
  const deadline = AbortSignal.timeout(15_000);
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, deadline]) : deadline, cache: "no-store", ...(body ? {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  } : {}) });
  if (response.status === 401) location.assign("/login-admin?redirect=" + encodeURIComponent(location.pathname + location.search));
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "Course reviews could not be loaded.");
  return data;
}
function Directory({ rows }: { rows: Summary[] }) {
  const { date } = useAdminFormat();
  const shortDate = (value: string) => date(value, { day: "numeric", month: "short" });
  const [query, search] = useState("");
  const [track, filterTrack] = useState("");
  const [status, filterStatus] = useState("All");
  const matchesStatus = (row: Summary, value: string) => value === "All" || (value === "Published" ? row.live : row.status === value);
  const count = (value: string) => rows.filter(row => matchesStatus(row, value)).length;
  const matching = rows.filter(row => matchesStatus(row, status) && (!track || row.track === track) &&
    [row.title, row.id, row.track, row.tutor].some(value => value?.toLowerCase().includes(query.trim().toLowerCase())));
  return <>
    <header className={s.heading}><div><Breadcrumb /><h1>All courses</h1>
      <p>Review what tutors submit, then confirm eligibility and publish.</p></div></header>
    <div className={s.stats}>
      {[["Courses", count("All")], ["Waiting for review", count("Pending")], ["With tutor for changes", count("Rejected")], ["Live", count("Published")]].map(([label, total]) =>
        <section key={label} className={s.card}><strong>{total}</strong><small>{label}</small></section>)}
    </div>
    <section className={s.card}>
      <div className={s.filters}>
        <label className={s.search}><Search size={17} /><input aria-label="Search courses" placeholder="Search by course, tutor or track" value={query} onChange={e => search(e.target.value)} /></label>
        <label className={s.select} data-filtered={!!track}><select aria-label="Track" value={track} onChange={e => filterTrack(e.target.value)}><option value="">Track</option>
          {[...new Set(rows.flatMap(row => row.track ? [row.track] : []))].sort().map(value => <option key={value}>{value}</option>)}</select><ChevronDown size={15} /></label>
        <label className={s.select} data-filtered={status !== "All"}><select aria-label="Status" value={status} onChange={e => filterStatus(e.target.value)}><option value="All">Status</option>
          {Object.entries(statuses).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select><ChevronDown size={15} /></label>
      </div>
      <nav className={s.tabs} aria-label="Course status">
        {Object.entries({ All: "All", ...statuses }).map(([value, label]) =>
          <button key={value} aria-pressed={status === value} onClick={() => filterStatus(value)}>{label} <span>{count(value)}</span></button>)}
      </nav>
      <div className={s.tableWrap}><table className={s.directory}>
        <thead><tr>{["Course", "Track", "Grades", "Tutor", "Submitted", "Status", "Action"].map(label =>
          <th key={label} scope="col">{label === "Action" ? <span className="sr-only">{label}</span> : label}</th>)}</tr></thead>
        <tbody>{matching.map(row => <tr key={row.id}>
          <td><strong>{row.title}</strong>{row.levels !== undefined && <small>{row.levels} levels{row.lessons === undefined ? "" : " · " + row.lessons + " lessons"}</small>}</td>
          <td>{row.track || "—"}</td><td>{row.grades}</td><td>{row.tutor || "—"}</td>
          <td>{row.submittedAt ? shortDate(row.submittedAt) : "—"}</td>
          <td><Badge status={statuses[status === "Published" && row.live ? "Published" : row.status]} />
            {row.live && row.status !== "Published" && <small>Previous revision live</small>}</td>
          <td><Link href={courseLink(row.id, row.live && (status === "Published" || row.status === "Published"))}>
            {row.live && status === "Published" || row.status === "Published" ? "View →" : row.status === "Pending" ? "Review →" : "Open →"}
          </Link></td>
        </tr>)}</tbody>
      </table></div>
      <p className={s.footer}>Showing {matching.length} of {rows.length} courses</p>
    </section>
  </>;
}

function TeachingBatches({ course }: { course: Teaching }) {
  return <section className={s.card}>
    <div className={s.heading}><div><h2>Teaching batches</h2><p>Assign a tutor to each batch that teaches this course.</p></div>
      {course.live && <Link className={s.button} href={"/admin/batches?" + new URLSearchParams({ view: "create", course: course.id })}>Create batch</Link>}
    </div>
    {course.batches.length ? <div className={s.tableWrap}><table>
      <thead><tr><th>Batch</th><th>Tutor</th><th>Status</th><th>Action</th></tr></thead>
      <tbody>{course.batches.map(batch => <tr key={batch.id}>
        <td><Link href={"/admin/batches?" + new URLSearchParams({ id: batch.id })}>{batch.code}</Link></td>
        <td>{batch.tutor || "Unassigned"}</td><td>{batch.status}</td>
        <td>{course.live && batch.canAssign && <Link href={"/admin/batches?" + new URLSearchParams({ id: batch.id, view: "assign" })}>
          {batch.tutor ? "Change tutor" : "Assign tutor"}
        </Link>}</td>
      </tr>)}</tbody>
    </table></div> : <p>No teaching batches are linked to this course.</p>}
  </section>;
}

function CatalogDetails({ course }: { course: CatalogCourse }) {
  return <>
    <header className={s.heading}><div><Breadcrumb title={course.title} />
      <h1>{course.title}</h1><p>{[course.track, course.grades, course.duration, "Live"].filter(Boolean).join(" · ")}</p></div>
      <Link className={s.button} href={route}>Back to courses</Link>
    </header>
    <section className={s.card}><h2>Course details</h2>
      {course.summary && <p>{course.summary}</p>}
      {course.tutor && <p>Course author · {course.tutor}</p>}
      {course.weeklyPlan?.length ? <ul className={s.checks}>{course.weeklyPlan.map(week => <li key={week.week}>
        <div><strong>Level {week.week} · {week.title}</strong>{week.subtitle && <small>{week.subtitle}</small>}</div>
      </li>)}</ul> : <p>No course outline has been recorded in the catalog.</p>}
    </section>
    <TeachingBatches course={course} />
  </>;
}

function ReviewCourse({ row: initial, release }: { row: Review; release: boolean }) {
  const { date } = useAdminFormat();
  const shortDate = (value: string) => date(value, { day: "numeric", month: "short" });
  const [row, setRow] = useState(initial);
  const router = useRouter();
  const params = useSearchParams();
  const specified = params.get("step");
  const step = specified === "play" || specified === "publish" ? specified : "course";
  const [levelIndex, setLevel] = useState(() => {
    const firstPending = builderReviewItems(initial.data).find(item =>
      specified === "play" ? initial.checks?.["week_" + item.index]?.status !== "approved"
        : item.kind === "lesson" && !initial.checks?.[item.key]);
    return firstPending?.index ?? 0;
  });
  const [selection, choose] = useState("");
  const [checks, setChecks] = useState(row.checks || {});
  const [grades, setGrades] = useState(row.data.grades);
  const [dialog, setDialog] = useState<"preview" | "publish" | "changes">();
  const [itemNote, setItemNote] = useState("");
  const [decision, setDecision] = useState("");
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const items = builderReviewItems(row.data);
  const filtered = items.filter(item => (step === "course" ? item.kind === "lesson" : item.kind !== "lesson"));
  const levelItems = filtered.filter(item => item.index === levelIndex);
  const current = levelItems.find(item => item.key === selection) || levelItems.find(item => !checks[item.key]) || levelItems[0];
  const level = row.data.levels[levelIndex];
  const activeCheck = current && checks[current.key];
  const lesson = current?.kind === "lesson" ? level?.lessons[current.item] : undefined;
  const task = current?.kind === "task" ? level?.tasks[current.item] : undefined;
  const pending = !release && row.status === "Pending";
  const approved = (key: string) => checks[key]?.status === "approved";
  const weeks = row.data.levels.filter((_, index) => approved("week_" + index)).length;
  const approvedLessons = items.filter(item => item.kind === "lesson" && approved(item.key)).length;
  const totalLessons = items.filter(item => item.kind === "lesson").length;
  const canPublish = pending && weeks === row.data.levels.length && items.every(item => approved(item.key)) && grades.length > 0;
  const weekReady = items.filter(item => item.index === levelIndex).every(item => approved(item.key));
  const asset = (id: string) => "/api/learning/builder?" + new URLSearchParams({ course: row.id, asset: id, ...(release ? { release: "1" } : {}) });
  function select(item: typeof current) {
    if (!item) return;
    choose(item.key); setLevel(item.index); setItemNote(checks[item.key]?.note || "");
  }
  function jump(next: string) {
    const url = new URLSearchParams(params);
    url.set("step", next);
    window.history.pushState(null, "", route + "?" + url);
    choose(""); setItemNote("");
  }
  async function mark(item: string, status: "approved" | "changes", note: string) {
    wait(true); fail("");
    try {
      const saved = await request<{ checks: typeof checks }>(api, undefined, { id: row.id, requestId: row.requestId, revision: row.revision, mediaVersion: row.mediaVersion || 0, item, status, note });
      setChecks(saved.checks);
      setItemNote("");
    } catch (error) { fail((error as Error).message); }
    finally { wait(false); }
  }
  async function upload(file: File, target: string) {
    if (!row.requestId) return;
    wait(true); fail("");
    try {
      const query = new URLSearchParams({ course: row.id, requestId: row.requestId, revision: String(row.revision),
        mediaVersion: String(row.mediaVersion || 0), name: file.name, target });
      const response = await fetch("/api/learning/builder?" + query, { method: "POST", body: file });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || "The upload could not be saved. Reload the review before retrying.");
      setRow({ ...row, ...result });
      setChecks(result.checks || {});
    } catch (error) { fail((error as Error).message); }
    finally { wait(false); }
  }
  function uploadControl(label: string, target: string, video: boolean) {
    return <label className={s.fileInput}>{label}<input className="sr-only" type="file" disabled={busy} accept={video ? ".mp4,.mov" : ".pdf,.doc,.docx"} onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (file) void upload(file, target);
    }} /></label>;
  }
  async function decide(status: "APPROVED" | "REJECTED") {
    wait(true); fail("");
    try {
      await request("/api/admin/requests", undefined, { id: row.requestId, status,
        decisionNote: decision.trim() || (status === "APPROVED" ? "Approved in Course Builder." : "See the item review notes."),
        ...(status === "APPROVED" ? { requireBuilderChecks: true, publishGrades: grades } : {}),
      }, "PATCH");
      setDialog(undefined);
      router.replace(status === "APPROVED" ? courseLink(row.id, true) : route);
    } catch (error) { fail((error as Error).message); }
    finally { wait(false); }
  }
  const weekItems = filtered.filter(item => item.index === levelIndex);
  const levelCount = row.data.levels.length;
  const tutorName = row.tutor?.split(" ")[0] || "the tutor";
  const submission = row.tutor ? "Submitted by " + row.tutor + (row.status !== "Draft" ? " on " + shortDate(row.updatedAt) : "") : undefined;
  const allReviewed = weeks === levelCount && items.every(item => approved(item.key));
  const statusLabel = (key: string) => approved(key) ? "Approved" : checks[key]?.status === "changes" ? "Needs change" : "To review";
  const next = current && filtered[filtered.indexOf(current) + 1];
  const flagged = items.filter(item => checks[item.key]?.status === "changes");

  const itemDetail = current ? <section className={s.card}>
    <div className={s.panelHeading}>
      <div><small className={s.kicker}>Level {levelIndex + 1} · {itemLabels[current.kind]}{lesson && " " + (current.item + 1)}</small><h2>{current.title}</h2></div>
      <Badge status={statusLabel(current.key)} />
    </div>
    {lesson?.video && <>
      <CourseVideo key={lesson.video.id} name={lesson.video.name} src={asset(lesson.video.id)} />
      <div className={s.fileMeta}><CirclePlay size={16} /><strong>{lesson.video.name}</strong>
        <small>{[lesson.minutes + " min", lesson.video.bytes && Math.round(lesson.video.bytes / 2 ** 20) + " MB",
          lesson.video.uploadedAt && "uploaded " + shortDate(lesson.video.uploadedAt)].filter(Boolean).join(" · ")}</small></div>
    </>}
    {lesson && <div className={s.description}><strong>What learners will do</strong><p>{lesson.description || "No description provided."}</p></div>}
    {lesson?.materials.map(file => <a key={file.id} className={s.attachment} href={asset(file.id)} download={file.name}>
      <Download size={17} /><div><strong>{file.name}</strong><small>{file.name.split(".").at(-1)?.toUpperCase()}</small></div><span>Open →</span></a>)}
    {current.kind === "video" && <CourseVideo key={current.asset} name={current.title} src={asset(current.asset)} />}
    {current.kind === "material" && <a className={s.attachment} href={asset(current.asset)} download={current.title}>
      <Download size={17} /><strong>{current.title}</strong><span>Open →</span></a>}
    {task && <div className={s.description}><strong>{task.format}</strong><p>{task.instructions}</p></div>}
    {current.kind === "test" && level?.questions.map((question, index) => <details key={index} className={s.question}>
      <summary>{question.prompt}</summary><ul>{question.options.map((option, i) => <li key={i}>{option}{i === question.correct ? " (correct)" : ""}</li>)}</ul>
      <p>{question.explanation}</p></details>)}
    {pending && <div className={s.stack}>
      {lesson && <details className={s.media}><summary>Manage lesson files</summary>
        {uploadControl(lesson.video ? "Replace lesson video" : "Add lesson video", levelIndex + "_" + current.item + "_video", true)}
        {uploadControl("Add study material", levelIndex + "_" + current.item + "_material", false)}
      </details>}
      <label className={s.stack}>Note for {tutorName}<textarea maxLength={600} placeholder={activeCheck?.note || "Tell the tutor what to fix. Notes appear in their Review status."}
        value={itemNote} onChange={e => setItemNote(e.target.value)} /></label>
      <div className={s.panelFooter}>
        <button className={s.textButton} disabled={busy || !next} onClick={() => select(next)}>Skip to next {step === "course" ? "lesson" : "item"} →</button>
        <div className={s.actions}>
          <button disabled={busy || !itemNote.trim()} onClick={() => void mark(current.key, "changes", itemNote)}>Needs change</button>
          <button className={s.primary} disabled={busy} onClick={() => void mark(current.key, "approved", itemNote)}>
            <CheckCircle2 size={16} />Approve {itemLabels[current.kind].toLowerCase()}</button>
        </div>
      </div>
      {step === "course" && flagged.length > 0 && <button className={s.requestLink} disabled={busy} onClick={() => setDialog("changes")}>Request changes</button>}
    </div>}
  </section> : <section className={s.card}><h2>No lessons</h2><p>This level has no lessons to review.</p></section>;

  return <>
    <header className={s.heading}><div><Breadcrumb title={row.data.title} />
      <h1>{row.data.title}</h1><p>{[submission, row.track, gradeLabel(row.data.grades)].filter(Boolean).join(" · ")}</p></div>
      <button className={s.button} onClick={() => setDialog("preview")}><CirclePlay size={16} />Preview as learner</button>
    </header>
    <div className={s.reviewBar}>
      <nav className={s.steps} aria-label="Review step">{Object.entries({ course: "Review course", play: "Review Learn & Play", publish: "Fix pricing and publish" }).map(([value, label], index) =>
        <button key={value} aria-pressed={step === value} onClick={() => jump(value)}><span>{index + 1}</span>{label}</button>)}</nav>
      <div className={s.progress}><Badge status={statuses[row.status]} /><span>{step === "course"
        ? items.filter(item => item.kind === "lesson" && checks[item.key]).length + " of " + totalLessons + " lessons reviewed"
        : step === "play" ? weeks + " of " + levelCount + " weeks approved" : allReviewed ? "All reviews complete" : "Reviews pending"}</span></div>
    </div>
    {error && <p className={s.notice} role="alert">{error}</p>}
    {row.status === "Rejected" && row.note && <p className={s.notice}>{row.note}</p>}
    <div className={s.columns} data-step={step}>
      {step === "publish" ? <>
        <div className={s.cardStack}>
          <section className={s.card}><h2>Pricing</h2><p>Parents see these subscription prices in Explore and at checkout.</p>
            <div className={s.planFields}>
              <div><strong>Monthly plan</strong><div>{subscriptionPriceLabels.monthly}</div></div>
              <div><strong>Yearly plan</strong><div>{subscriptionPriceLabels.yearly}</div></div>
            </div>
            <p>GST included. Families renew manually.</p>
          </section>
          <section className={s.card}><h2>Grades</h2><p>Review the grades the tutor chose. Only learners in these grades can enrol.</p>
            <div className={s.grades}>{builderGrades.map(grade => <button key={grade} disabled={!pending}
              aria-pressed={grades.includes(grade)} onClick={() => setGrades(previous =>
                previous.includes(grade) ? previous.filter(value => value !== grade) : [...previous, grade].sort((a, b) => a - b))}>Grade {grade}</button>)}</div>
          </section>
        </div>
        <section className={s.card}><h2>{canPublish ? "Ready to publish" : "Publication checklist"}</h2>
          <div className={s.courseSummary}><span><Sparkles size={23} /></span><div><strong>{row.data.title}</strong><small>{gradeLabel(grades)} · {levelCount} levels</small></div></div>
          <ul className={s.checks}>
            <li><Check approved={approvedLessons === totalLessons} /><div><strong>Course reviewed</strong><small>{approvedLessons} of {totalLessons} lessons approved</small></div></li>
            <li><Check approved={weeks === levelCount} /><div><strong>Learn &amp; Play reviewed</strong><small>{weeks} of {levelCount} weeks approved</small></div></li>
            <li><Check approved /><div><strong>Pricing</strong><small>{subscriptionPriceSummary}</small></div></li>
            <li><Check approved={grades.length > 0} /><div><strong>Grades</strong><small>{grades.length ? gradeLabel(grades) : "Select at least one grade."}</small></div></li>
          </ul>
          {pending && <div className={s.publishActions}><p>The course goes live in Explore when you publish. Learners need an eligible batch to enrol.</p>
            <button className={s.primary} disabled={!canPublish || busy} onClick={() => setDialog("publish")}>Publish course</button>
            <button disabled={busy} onClick={() => setDialog("changes")}>Request changes</button></div>}
        </section>
      </> : <>
        <section className={s.card + " " + s.structure}><div className={s.structureHeading}><h2>{step === "course" ? "Course structure" : "Weeks"}</h2>
          <small>{step === "course" ? levelCount + " levels · " + totalLessons + " lessons" : levelCount + " weeks · " + filtered.length + " items"}</small></div>
          {row.data.levels.map((entry, index) => {
            const levelItems = filtered.filter(item => item.index === index);
            const completed = levelItems.filter(item => approved(item.key)).length;
            const selected = index === levelIndex;
            return <div key={index} className={s.level} data-selected={selected}>
              <button className={s.levelButton} aria-expanded={step === "course" ? selected : undefined}
                aria-pressed={step === "play" ? selected : undefined} onClick={() => {
                  setLevel(index); if (step === "course") select(levelItems[0]);
                  else { choose(""); setItemNote(""); }
                }}>
                {step === "course" ? <>
                  <strong>Level {index + 1} · {entry.title}</strong>
                  <small data-complete={completed > 0 && completed === levelItems.length}>{completed} of {levelItems.length} approved</small>
                  {!selected && <ChevronDown size={14} />}
                </> : <>
                  <span><strong>Week {index + 1}</strong><small>{entry.title}</small></span>
                  <small>{completed} of {levelItems.length}</small><Check approved={approved("week_" + index)} />
                </>}
              </button>
              {step === "course" && selected && levelItems.map((item, i) => <button className={s.lesson} key={item.key} aria-pressed={current?.key === item.key}
                onClick={() => select(item)}><span><strong>{i + 1}. {item.title}</strong>
                  <small>{entry.lessons[item.item]?.video ? "Video" : "Lesson"} · {entry.lessons[item.item]?.minutes} min</small></span><Check approved={approved(item.key)} /></button>)}
            </div>;
          })}
        </section>
        {step === "course" ? itemDetail : <div className={s.cardStack}>
          <section className={s.card}>
            <div className={s.panelHeading}><div><small className={s.kicker}>Level {levelIndex + 1} · Learn &amp; Play</small>
              <h2>Week {levelIndex + 1} · {level?.title}</h2></div><Badge status={statusLabel("week_" + levelIndex)} /></div>
            <div className={s.tableWrap}><table className={s.weekTable}>
              <thead><tr><th scope="col">Item</th><th scope="col">Added by</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Action</span></th></tr></thead>
              <tbody>{weekItems.map(item => {
                const Icon = { lesson: CirclePlay, video: CirclePlay, material: Download, task: Gamepad2, test: Sparkles }[item.kind];
                return <tr key={item.key}><td><div className={s.weekItem}><span><Icon size={20} /></span><div>
                  <small>{itemLabels[item.kind]}</small><strong>{item.title}</strong>
                  {item.kind === "test" && <small>{level?.questions.length} questions</small>}
                  {item.kind === "task" && <small>{level?.tasks[item.item]?.format}</small>}</div></div></td>
                  <td>{row.tutor || "—"}</td><td><Badge status={statusLabel(item.key)} /></td>
                  <td><button className={s.textButton} onClick={() => select(item)}>{pending ? "Review" : "Open"} →</button>
                    {pending && item.kind === "video" && uploadControl("Replace →", levelIndex + "_" + item.item + "_video", true)}
                    {pending && item.kind === "material" && uploadControl("Replace →", levelIndex + "_" + item.item + "_material_" + item.key.split("_").at(-1), false)}</td>
                </tr>;
              })}</tbody>
            </table></div>
            {pending && <>
              {!!level?.lessons.length && <div className={s.uploadPanel}><Upload size={22} /><div><strong>Add a missing item for Week {levelIndex + 1}</strong>
                <small>Open a lesson to add a video or study material.</small></div><button onClick={() => {
                  jump("course"); select(items.find(item => item.index === levelIndex && item.kind === "lesson"));
                }}>Manage files</button></div>}
              <div className={s.panelFooter}><small>{!weekReady && "Approve each lesson and Learn & Play item before approving this week."}</small>
                <div className={s.actions}><button disabled={busy} onClick={() => setDialog("changes")}>Request changes</button>
                  <button className={s.primary} disabled={busy || !weekReady || approved("week_" + levelIndex)} onClick={() => void mark("week_" + levelIndex, "approved", "")}>
                    <CheckCircle2 size={16} />{approved("week_" + levelIndex) ? "Week approved" : "Approve week " + (levelIndex + 1)}</button></div>
              </div>
            </>}
          </section>
          {selection && current && itemDetail}
        </div>}
      </>}
    </div>
    {row.live && <TeachingBatches course={row} />}
    {dialog && <Modal className={dialog === "publish" ? s.modal + " " + s.publishModal : s.modal}
      title={dialog === "preview" ? "Learner preview" : dialog === "publish" ? "Publish " + row.data.title + "?" : "Request changes from " + tutorName + "?"}
      close={() => { if (!busy) setDialog(undefined); }}>
      {error && <p role="alert">{error}</p>}
      {dialog === "preview" ? <Preview row={row} release={release} showLegacyPricing={false} showAnswers={false} /> : dialog === "publish" ? <>
        <p>Learners can find this course in Explore once it is published. Enrolment requires an eligible batch.</p>
        <dl className={s.confirmSummary}>
          <div><dt>Price</dt><dd>{subscriptionPriceSummary}</dd></div>
          <div><dt>Grades</dt><dd>{gradeLabel(grades)}</dd></div>
          <div><dt>Content</dt><dd>{levelCount} levels · {totalLessons} lessons · {items.filter(item => item.kind === "test").length} level tests</dd></div>
        </dl>
        <div className={s.modalFooter}><button disabled={busy} onClick={() => setDialog("preview")}>Preview course</button>
          <button className={s.primary} disabled={busy || !canPublish} onClick={() => void decide("APPROVED")}>Publish course</button></div>
      </> : <>
        <p>The tutor will see these notes in Review status and can resubmit the course.</p>
        <ul className={s.changeList}>{flagged.map(item =>
          <li key={item.key}><div><strong>Level {item.index + 1} · {item.kind === "lesson" ? "Lesson " + (item.item + 1) : item.title}</strong><Badge status="Needs change" /></div>
            <p>{checks[item.key]?.note}</p></li>)}</ul>
        <label className={s.stack}>Message to tutor{flagged.length > 0 ? " (optional)" : ""}<textarea maxLength={1500} value={decision} onChange={event => setDecision(event.target.value)} /></label>
        <div className={s.modalFooter}><button disabled={busy} onClick={() => setDialog(undefined)}>Cancel</button>
          <button className={s.primary} disabled={busy || !decision.trim() && !flagged.length} onClick={() => void decide("REJECTED")}>Send to tutor</button></div>
      </>}
    </Modal>}
  </>;
}

function Workspace() {
  const params = useSearchParams();
  const id = params.get("course");
  const release = params.get("release") === "1";
  const [rows, setRows] = useState<Summary[]>();
  const [row, setRow] = useState<Review | CatalogCourse>();
  const [error, fail] = useState("");
  const [refresh, retry] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    fail("");
    setRow(undefined);
    function load() {
      const call = id ? request<Review | CatalogCourse>(api + "?" + new URLSearchParams({ course: id, ...(release ? { release: "1" } : {}) }), abort.signal).then(setRow)
        : request<Summary[]>(api + "?view=all", abort.signal).then(setRows);
      void call.catch(error => { if (!abort.signal.aborted) fail(error.message); });
    }
    load();
    const timer = id ? undefined : setInterval(() => { if (!document.hidden) load(); }, 30000);
    return () => { abort.abort(); clearInterval(timer); };
  }, [id, release, refresh]);
  return <AdminDashboard activePath={route} module={<main id="main" className={s.page}>
    {error && <p role="alert" className={s.notice}>{error} <button onClick={() => retry(value => value + 1)}>Retry</button></p>}
    {id ? row?.id === id ? row.source === "catalog" ? <CatalogDetails course={row} />
      : <ReviewCourse key={id + ":" + row.revision + ":" + release} row={row} release={release} /> : !error && <p>Loading course review…</p>
      : rows ? <Directory rows={rows} /> : !error && <p>Loading courses…</p>}
  </main>} />;
}
export default function CourseReviews() {
  return <Suspense><Workspace /></Suspense>;
}
