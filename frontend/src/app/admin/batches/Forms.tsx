"use client";
import { browserUUID } from "@/lib/browser-uuid";
import { useEffect, useState, useRef, type FormEvent, type ReactNode } from "react";
import { Check, Clock, Search } from "lucide-react";
import { Avatar, Modal, Options } from "../learners/Common";
import s from "../learners/learners.module.css";
import css from "./batches.module.css";
import {
  addDays,
  dateLabel,
  indiaSlot,
  timeLabel,
  weekdays,
  type ClassRow,
  type Detail,
  type Directory,
  type Learner,
  type Option,
} from "@shared/lib/admin-batches";
import { indiaDay } from "@shared/lib/admin-learners";

type Result = { id: string; message: string; partial?: boolean };
async function request<T>(query: string, signal?: AbortSignal, data?: object): Promise<T> {
  const response = await fetch("/api/admin/batches" + query, {
    cache: "no-store",
    signal,
    ...(data
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }
      : {}),
  });
  if (response.status === 401) location.assign("/login-admin");
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "Unable to load batch scheduling.");
  return result;
}
export function useQuery<T>(query: string | null, revision = 0, refreshMs?: number): { value?: T; error?: string } {
  const [loaded, set] = useState<{ key: string; value?: T; error?: string }>();
  const key = query === null ? null : query + "#" + revision;
  useEffect(() => {
    if (query === null || key === null) return;
    const controller = new AbortController();
    let pending = false;
    const load = async () => {
      if (pending) return;
      pending = true;
      try {
        const value = await request<T>(query, controller.signal);
        if (!controller.signal.aborted) set({ key, value });
      } catch (error) {
        if (!controller.signal.aborted) set({ key, error: (error as Error).message });
      } finally {
        pending = false;
      }
    };
    void load();
    const timer = refreshMs ? setInterval(() => { if (!document.hidden) void load(); }, refreshMs) : undefined;
    return () => { controller.abort(); clearInterval(timer); };
  }, [query, key, refreshMs]);
  return loaded?.key === key ? loaded : {};
}
function useSubmit(done: (result: Result) => void) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const pending = useRef(false);
  return {
    busy,
    error,
    submit: async (data: object) => {
      if (pending.current) return;
      pending.current = true;
      setBusy(true);
      setError("");
      try {
        done(await request<Result>("", undefined, data));
      } catch (error) {
        setError((error as Error).message);
      } finally {
        pending.current = false;
        setBusy(false);
      }
    },
  };
}
function Chip({ selected, click, children }: { selected: boolean; click: () => void; children: ReactNode }) {
  return (
    <button className={css.chip} type="button" aria-pressed={selected} onClick={click}>
      {selected && <Check size={14} />} {children}
    </button>
  );
}
export function CreateBatch({
  data,
  done,
  initialCourseId,
}: {
  data: Directory;
  done: (result: Result, draft: boolean) => void;
  initialCourseId?: string;
}) {
  const initialCourse = data.courses.find(course => course.id === initialCourseId);
  const [courseId, setCourse] = useState(initialCourse?.id || ""),
    [grade, setGrade] = useState(5),
    [level, setLevel] = useState(1),
    [day, setDay] = useState(addDays(indiaDay(), 7)),
    [time, setTime] = useState("10:00"),
    [weeks, setWeeks] = useState(8),
    [duration, setDuration] = useState(90),
    [capacity, setCapacity] = useState(16),
    [minimum, setMinimum] = useState(6),
    [track, setTrack] = useState(initialCourse?.track || ""),
    [schoolId, setSchool] = useState(""),
    [waitlist, setWaitlist] = useState(true),
    [visible, setVisible] = useState(true);
  const id = useRef<string | null>(null),
    draft = useRef(false);
  const { busy, error, submit } = useSubmit((result) => done(result, draft.current));
  const durationEdited = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/admin/settings?view=rules&section=classes", { cache: "no-store", signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(rules => {
        const value = Number.parseInt(rules?.values?.length, 10);
        if (!controller.signal.aborted && !durationEdited.current && Number.isFinite(value)) setDuration(value);
      }).catch(() => { /* The existing 90-minute default remains available. */ });
    return () => controller.abort();
  }, []);
  const tracks = [...new Set(data.courses.map((course) => course.track))];
  const currentTrack = track || tracks[0] || "";
  const matches = data.courses.filter((course) => course.track === currentTrack);
  const course = matches.find((row) => row.id === courseId) || matches[0];
  const school = schoolId || (data.schools.length === 1 ? data.schools[0]!.id : "");
  const group = (start: number) => course?.grades.some((g) => g >= start && g <= (start === 5 ? 7 : 11));
  const chosenGrade = group(grade) ? grade : grade === 5 ? 8 : 5;
  const lesson = course?.lessons.find((row) => row.week === level) || course?.lessons[0];
  const start = day && time ? indiaSlot(day, time) : null;
  const end = start && weeks > 0 ? new Date(+start + ((weeks - 1) * 7 * 24 * 60 + duration) * 60000) : null;
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!course || !school) return;
    draft.current = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "draft";
    id.current ||= browserUUID();
    void submit({
      kind: "create",
      id: id.current,
      courseId: course.id,
      schoolId: school,
      grade: chosenGrade,
      level: lesson?.week || 1,
      day,
      time,
      weeks,
      duration,
      capacity,
      minimum,
      waitlist,
      visible,
      draft: draft.current,
    });
  }
  return (
    <form className={css.layout} onSubmit={save}>
      <div className={css.stack}>
        <section className={s.card}>
          <h2>Course and level</h2>
          <p className={s.sub}>Learners are matched to batches by school and grade.</p>
          <div className={css.fields}>
            <span>Learning track</span>
            <div className={s.chips}>
              {tracks.map((x) => (
                <Chip
                  key={x}
                  selected={x === currentTrack}
                  click={() => {
                    setTrack(x);
                    setLevel(1);
                  }}
                >
                  {x}
                </Chip>
              ))}
            </div>
            <div className={css.two}>
              <label>
                Course
                <select
                  required
                  value={course?.id || ""}
                  onChange={(e) => {
                    setCourse(e.target.value);
                    setLevel(1);
                  }}
                >
                  <Options items={matches} />
                </select>
              </label>
              <label>
                Level to run
                <select value={lesson?.week || 1} onChange={(e) => setLevel(+e.target.value)}>
                  {course?.lessons.length ? (
                    course.lessons.map((row) => (
                      <option value={row.week} key={row.week}>
                        Level {row.week} · {row.title}
                      </option>
                    ))
                  ) : (
                    <option value={1}>Level 1</option>
                  )}
                </select>
              </label>
            </div>
            <label>
              School
              <select required value={school} onChange={(e) => setSchool(e.target.value)}>
                <option value="">Choose a verified school</option>
                <Options items={data.schools} />
              </select>
            </label>
            <span>Grade group</span>
            <div className={s.chips}>
              {[5, 8]
                .filter((value) => group(value))
                .map((value) => (
                  <Chip key={value} selected={chosenGrade === value} click={() => setGrade(value)}>
                    Grades {value === 5 ? "5–7" : "8–11"}
                  </Chip>
                ))}
            </div>
          </div>
        </section>
        <section className={s.card}>
          <h2>Schedule</h2>
          <p className={s.sub}>Times are in IST (UTC+5:30).</p>
          <div className={css.fields}>
            <div className={css.two}>
              <label>
                Start date
                <input
                  required
                  type="date"
                  min={indiaDay()}
                  value={day}
                  onChange={(e) => setDay(e.target.value)}
                />
              </label>
              <label>
                Number of weekly classes
                <input
                  required
                  type="number"
                  min={1}
                  max={16}
                  value={weeks || ""}
                  onChange={(e) => setWeeks(+e.target.value)}
                />
              </label>
            </div>
            <span>Class day</span>
            <div className={s.chips}>
              {[1, 2, 3, 4, 5, 6, 0].map((index) => (
                <Chip
                  key={index}
                  selected={!!day && new Date(day).getUTCDay() === index}
                  click={() => {
                    const base = day || indiaDay();
                    setDay(addDays(base, (index - new Date(base).getUTCDay() + 7) % 7));
                  }}
                >
                  {weekdays[index]!.slice(0, 3)}
                </Chip>
              ))}
            </div>
            <div className={css.two}>
              <label>
                Start time
                <input type="time" required value={time} onChange={(e) => setTime(e.target.value)} />
              </label>
              <label>
                Class length
                <select value={duration} onChange={(e) => { durationEdited.current = true; setDuration(+e.target.value); }}>
                  {[30, 45, 60, 75, 90, 120, 150, 180].map((value) => (
                    <option value={value} key={value}>
                      {value} minutes
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        </section>
        <section className={s.card}>
          <h2>Seats</h2>
          <div className={css.fields}>
            <div className={css.two}>
              <label>
                Maximum learners
                <input
                  type="number"
                  required
                  min={1}
                  max={100}
                  value={capacity || ""}
                  onChange={(e) => setCapacity(+e.target.value)}
                />
              </label>
              <label>
                Minimum to start
                <input
                  type="number"
                  required
                  min={1}
                  max={capacity || 1}
                  value={minimum || ""}
                  onChange={(e) => setMinimum(+e.target.value)}
                />
              </label>
            </div>
            <label className={css.checkbox}>
              <input type="checkbox" checked={waitlist} onChange={(e) => setWaitlist(e.target.checked)} />{" "}
              Open a waitlist when the batch is full
            </label>
            <label className={css.checkbox}>
              <input type="checkbox" checked={visible} onChange={(e) => setVisible(e.target.checked)} /> Make
              this batch available in parent checkout
            </label>
          </div>
        </section>
      </div>
      <section className={s.card}>
        <div className={css.eyebrow}>Batch preview</div>
        <h2>{course?.name || "New batch"}</h2>
        <dl className={css.facts}>
          {[
            ["Grade group", chosenGrade === 5 ? "Grades 5–7" : "Grades 8–11"],
            ["First class", start ? dateLabel(start) + " · " + timeLabel(start) : "—"],
            ["Last class", end ? dateLabel(end) + " · " + timeLabel(end) : "—"],
            ["Classes", weeks + " × " + duration + " min"],
            ["Seats", "0 of " + capacity + " filled"],
            ["Tutor", "Unassigned"],
          ].map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <p className={css.note}>The batch ID is generated when saved.</p>
        {error && <p role="alert">{error}</p>}
        <div className={css.stack}>
          <button className={s.primary} disabled={busy || !course || !school}>
            Create batch and assign tutor
          </button>
          <button className={s.btn} value="draft" disabled={busy || !course || !school}>
            Save as draft
          </button>
        </div>
      </section>
    </form>
  );
}

export function Assignment({
  detail,
  done,
  close,
}: {
  detail: Detail;
  done: (result: Result) => void;
  close?: () => void;
}) {
  const b = detail.batch;
  const [tutor, setTutor] = useState(detail.saved?.tutorId || b.tutorId),
    [ids, setIds] = useState(close ? [] : detail.saved?.studentIds || []),
    [search, setSearch] = useState(""),
    [query, setQuery] = useState(""),
    [grade, setGrade] = useState(""),
    [notify, setNotify] = useState(true);
  const { busy, error, submit } = useSubmit(done);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search), 210);
    return () => clearTimeout(timer);
  }, [search]);
  const people = useQuery<{ learners: Learner[] }>("?" + new URLSearchParams({ id: b.id, search: query }));
  const busyTutor = detail.tutorOptions.find((row) => row.id === tutor)?.busy;
  const remaining = Math.max(0, b.capacity - b.seats);
  const picker = (
    <section className={close ? css.picker : s.card}>
      {close ? (
        <p className={s.sub}>
          Grades {b.grades.join(", ")} · {b.schedule} · {remaining} seats available ({b.seats} of {b.capacity}{" "}
          filled)
        </p>
      ) : (
        <>
          <h2>Learners</h2>
          <p className={s.sub}>
            {b.seats} of {b.capacity} seats filled.
          </p>
        </>
      )}
      <div className={css.fields}>
        <div className={css.searchLine}>
          <label>
            <Search size={16} />
            <input
              aria-label="Search learners"
              placeholder="Search by learner name or ID"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <select aria-label="Grade" value={grade} onChange={(e) => setGrade(e.target.value)}>
            <option value="">All grades</option>
            {b.grades.map((value) => (
              <option key={value} value={value}>
                Grade {value}
              </option>
            ))}
          </select>
        </div>
        <div className={css.note}>
          {Math.min(ids.length, remaining)} of {remaining} remaining seats selected
          {ids.length > remaining ? " · " + (ids.length - remaining) + " will be waitlisted" : ""}
        </div>
        <div className={css.people}>
          {people.error && <p role="alert">{people.error}</p>}
          {!people.error && !people.value && <p>Loading eligible learners…</p>}
          {people.value?.learners
            .filter((row) => !grade || String(row.grade) === grade)
            .map((row) => (
              <label key={row.id} className={css.person}>
                <input
                  type="checkbox"
                  checked={ids.includes(row.id)}
                  disabled={
                    !ids.includes(row.id) && (row.conflict || (!b.waitlist && ids.length >= remaining))
                  }
                  onChange={(e) =>
                    setIds((list) =>
                      e.target.checked ? [...list, row.id] : list.filter((id) => id !== row.id),
                    )
                  }
                />
                <Avatar name={row.name} />
                <span>
                  <b>{row.name}</b>
                  <small>
                    {row.id} · Grade {row.grade}
                  </small>
                </span>
                {row.conflict ? (
                  <small>Timetable conflict</small>
                ) : row.waitlisted ? (
                  <small>Waitlisted</small>
                ) : row.existingEnrollmentId ? (
                  <small>Existing enrolment</small>
                ) : null}
              </label>
            ))}
          {people.value && !people.value.learners.some((row) => !grade || String(row.grade) === grade) && (
            <p>No eligible learners found.</p>
          )}
        </div>
        {ids.length > 0 && (
          <button type="button" className={s.link} onClick={() => setIds([])}>
            Clear {ids.length} selected
          </button>
        )}
        <label className={css.checkbox}>
          <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Send
          welcome email with the learner dashboard link
        </label>
        <small>Assigning a new learner grants course access without creating a payment.</small>
      </div>
    </section>
  );
  const controls = (
    <div className={css.footer}>
      {close ? (
        <button className={s.btn} type="button" onClick={close} disabled={busy}>
          Cancel
        </button>
      ) : (
        <button
          className={s.btn}
          type="button"
          disabled={busy}
          onClick={() =>
            submit({ kind: "assign", id: b.id, tutorId: tutor || undefined, studentIds: ids, draft: true })
          }
        >
          Save for later
        </button>
      )}
      <button
        className={s.primary}
        disabled={
          busy ||
          (close ? !ids.length : !tutor || !!busyTutor) ||
          (b.waitlist ? ids.length > 100 : ids.length > remaining)
        }
      >
        {close
          ? "Assign " + ids.length + " learner" + (ids.length === 1 ? "" : "s")
          : "Confirm tutor and learners"}
      </button>
    </div>
  );
  const form = (children: ReactNode) => (
    <form
      className={css.stack}
      onSubmit={(e) => {
        e.preventDefault();
        void submit({
          kind: "assign",
          id: b.id,
          tutorId: close ? undefined : tutor,
          studentIds: ids,
          notify,
        });
      }}
    >
      {children}
      {error && <p role="alert">{error}</p>}
      {controls}
    </form>
  );
  if (close)
    return (
      <Modal
        title="Assign learners"
        close={() => {
          if (!busy) close();
        }}
      >
        {form(picker)}
      </Modal>
    );
  return form(
    <div className={css.two}>
      <section className={s.card}>
        <h2>Tutor</h2>
        <p className={s.sub}>Availability is checked against the tutor’s timetable.</p>
        <div className={css.fields}>
          {detail.tutorOptions.map((row) => (
            <label className={css.choice} key={row.id} data-selected={row.id === tutor}>
              <input
                type="radio"
                name="batch-tutor"
                checked={row.id === tutor}
                disabled={row.busy}
                onChange={() => setTutor(row.id)}
              />
              <b>{row.name}</b>
              <span data-available={!row.busy}>{row.busy ? "Busy" : "Free"}</span>
            </label>
          ))}
          {!detail.tutorOptions.length && <p>No verified tutors available.</p>}
          {tutor && !busyTutor && (
            <div className={css.good}>
              <Check size={15} /> No timetable clash found.
            </div>
          )}
        </div>
      </section>
      {picker}
    </div>,
  );
}

export function ClassDialog({
  row,
  cancel,
  tutors,
  close,
  done,
}: {
  row: ClassRow;
  cancel?: boolean;
  tutors: Option[];
  close: () => void;
  done: (result: Result) => void;
}) {
  const clock = (value: string) =>
    new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" }).format(
      new Date(value),
    );
  const [day, setDay] = useState(indiaDay(new Date(row.startsAt))),
    [time, setTime] = useState(clock(row.startsAt)),
    [tutor, setTutor] = useState(row.tutorId),
    [meetingUrl, setMeeting] = useState(""),
    [note, setNote] = useState(""),
    [notify, setNotify] = useState(true);
  const slots = useQuery<{ slots: string[] }>(
    !cancel && day ? "?" + new URLSearchParams({ class: row.id, day, ...(tutor ? { tutor } : {}) }) : null,
  );
  const notifyEdited = useRef(false);
  useEffect(() => {
    if (cancel) return;
    const controller = new AbortController();
    void fetch("/api/admin/settings?view=rules&section=classes", { cache: "no-store", signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(rules => {
        if (!controller.signal.aborted && !notifyEdited.current && typeof rules?.values?.notify === "boolean")
          setNotify(rules.values.notify);
      }).catch(() => { /* The existing notification default remains available. */ });
    return () => controller.abort();
  }, [cancel]);
  const { busy, error, submit } = useSubmit(done);
  const minutes = (Date.parse(row.endsAt) - Date.parse(row.startsAt)) / 60000;
  return (
    <Modal
      title={cancel ? "Cancel class" : "Reschedule class"}
      close={() => {
        if (!busy) close();
      }}
    >
      <p className={s.sub}>
        {row.course} · {row.seats} of {row.capacity} seats filled
      </p>
      <form
        className={css.fields}
        onSubmit={(e) => {
          e.preventDefault();
          void submit({
            kind: cancel ? "cancel" : "reschedule",
            id: row.id,
            revision: row.revision,
            ...(cancel
              ? {}
              : { day, time, tutorId: tutor || undefined, meetingUrl: meetingUrl || undefined }),
            note,
            notify,
          });
        }}
      >
        <div className={css.current}>
          <Clock size={17} />
          <div>
            <small>Current slot</small>
            <b>
              {dateLabel(row.startsAt)} · {timeLabel(row.startsAt)} – {timeLabel(row.endsAt)}
            </b>
          </div>
          <small>{minutes} min</small>
        </div>
        {!cancel && (
          <>
            <div className={css.two}>
              <label>
                New date
                <input
                  required
                  type="date"
                  min={indiaDay()}
                  value={day}
                  onChange={(e) => setDay(e.target.value)}
                />
              </label>
              <label>
                Start time (IST)
                <input required type="time" value={time} onChange={(e) => setTime(e.target.value)} />
              </label>
            </div>
            <div>
              <span>Available slots</span>
              <div className={s.chips}>
                {slots.value?.slots.map((value) => (
                  <Chip
                    key={value}
                    selected={day === indiaDay(new Date(value)) && clock(value) === time}
                    click={() => {
                      setDay(indiaDay(new Date(value)));
                      setTime(clock(value));
                    }}
                  >
                    {dateLabel(value)} · {timeLabel(value)}
                  </Chip>
                ))}
                {slots.error ? (
                  <small>{slots.error}</small>
                ) : slots.value?.slots.length === 0 ? (
                  <small>No suggested slots found. Try another date.</small>
                ) : (
                  !slots.value && <small>Checking availability…</small>
                )}
              </div>
            </div>
            <label>
              Tutor
              <select value={tutor} onChange={(e) => setTutor(e.target.value)}>
                {!row.tutorId && <option value="">No tutor yet</option>}
                <Options items={tutors} />
              </select>
            </label>
            <label>
              {row.hasLink ? "Replace meeting link (optional)" : "Meeting link (optional)"}
              <input
                type="url"
                value={meetingUrl}
                onChange={(e) => setMeeting(e.target.value)}
                placeholder="https://meet.google.com/…"
              />
            </label>
          </>
        )}
        <label>
          Message for learners and tutor
          <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </label>
        <label className={css.checkbox}>
          <input type="checkbox" checked={notify} onChange={(e) => { notifyEdited.current = true; setNotify(e.target.checked); }} /> Notify
          learners’ parents and tutor via WhatsApp and email
        </label>
        {error && <p role="alert">{error}</p>}
        <div className={css.footer}>
          <button type="button" disabled={busy} className={s.btn} onClick={close}>
            {cancel ? "Keep class" : "Keep original time"}
          </button>
          <button disabled={busy} className={s.primary}>
            {cancel ? "Cancel class" : "Confirm reschedule"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
