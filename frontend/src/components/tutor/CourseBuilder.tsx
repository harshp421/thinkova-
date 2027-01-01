"use client";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowRight, Plus, Search, Bot, Network, Gamepad2, X, CirclePlay } from "lucide-react";
import {
  content,
  builderGrades,
  builderReviewItems,
  gradeLabel,
  level,
  problem,
  dueLevel,
  type Content,
  type Draft,
} from "@shared/lib/course-builder";
import { formatEnrollmentAmount as money } from "@shared/lib/enrollment-pricing";
import { EditButton, Outline, Tests, Preview } from "./CourseEditor";
import s from "./CourseBuilder.module.css";

type Track = { id: string; name?: string; title?: string };
const base = "#course-builder";
const grades = builderGrades;
const endpoint = "/api/tutor/builder";
function listen(fn: () => void) {
  window.addEventListener("hashchange", fn);
  return () => window.removeEventListener("hashchange", fn);
}
const snapshot = () => location.hash;
async function api(url: string, body?: unknown) {
  const res = await fetch(
    url,
    body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : { cache: "no-store", signal: AbortSignal.timeout(12000) },
  );
  const data = await res.json();
  if (!res.ok) throw Error(data.error || "Please retry.");
  return data;
}
function Modal({ children, close }: { children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog className={s.modal} ref={ref} onCancel={close}>
      {children}
    </dialog>
  );
}
function Basics({
  tracks,
  initial,
  close,
  save,
  busy,
  error,
}: {
  tracks: Track[];
  initial?: Content;
  close: () => void;
  save: (d: Content) => void;
  busy: boolean;
  error: string;
}) {
  const [from, setFrom] = useState(initial ? Math.min(...initial.grades) : 6);
  const [to, setTo] = useState(initial ? Math.max(...initial.grades) : 8);
  return (
    <Modal close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const n = Number(f.get("count"));
          save({
            ...(initial || { price: 0, first: 0, second: 0, split: false }),
            title: String(f.get("title")),
            summary: String(f.get("summary")),
            trackId: String(f.get("track")),
            grades:
              initial && Math.min(...initial.grades) === from && Math.max(...initial.grades) === to
                ? initial.grades
                : grades.filter((g) => g >= from && g <= to),
            levels: Array.from({ length: n }, (_, i) => initial?.levels[i] || level()),
          });
        }}
      >
        <h2>{initial ? "Course details" : "Create a course"}</h2>
        <p>Start with the basics. You can change everything later.</p>
        <label>
          Course title
          <input required maxLength={140} name="title" defaultValue={initial?.title} />
        </label>
        <label>
          Course Description
          <textarea required maxLength={1500} name="summary" defaultValue={initial?.summary} />
        </label>
        <label>
          Track
          <select name="track" defaultValue={initial?.trackId} required>
            {tracks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name || t.title || t.id}
              </option>
            ))}
          </select>
        </label>
        <div className={s.pair}>
          <label>
            From grade
            <select
              value={from}
              onChange={(e) => {
                setFrom(+e.target.value);
                setTo(Math.max(to, +e.target.value));
              }}
            >
              {grades.map((g) => (
                <option key={g} value={g}>
                  Grade {g}
                </option>
              ))}
            </select>
          </label>
          <label>
            To grade
            <select value={to} onChange={(e) => setTo(+e.target.value)}>
              {grades
                .filter((g) => g >= from)
                .map((g) => (
                  <option key={g} value={g}>
                    Grade {g}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <label>
          Number of levels
          <select name="count" defaultValue={initial?.levels.length || 4}>
            {Array.from({ length: 52 }, (_, i) => (
              <option key={i} disabled={i + 1 < (initial?.levels.length || 1)} value={i + 1}>
                {i + 1} {i === 0 ? "level" : "levels"}
              </option>
            ))}
          </select>
        </label>
        <small>Each level has a weekly module, lessons, a build task and a level test.</small>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className={s.primary} disabled={busy || !tracks.length}>
            {initial ? "Save details" : "Create and open editor"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
function Price({ label, value, set }: { label: string; value: number; set: (v: number) => void }) {
  return (
    <label>
      {label}
      <input
        inputMode="numeric"
        value={value ? money(value) : ""}
        placeholder={money(0)}
        onChange={(e) => {
          const v = e.target.value.replace(/[₹,]/g, "");
          if (/^\d*$/.test(v) && +v <= 1000000) set(+v);
        }}
      />
    </label>
  );
}
export function CourseBuilder() {
  const [, id, step] = useSyncExternalStore(listen, snapshot, () => "").split("/");
  const [rows, setRows] = useState<Draft[]>([]),
    [tracks, setTracks] = useState<Track[]>([]);
  const [busy, setBusy] = useState(true),
    [error, fail] = useState(""),
    [modal, show] = useState(""),
    [filter, select] = useState("All"),
    [search, query] = useState("");
  const [draft, edit] = useState<Draft>();
  const [index, pick] = useState(0);
  const [version, reset] = useState(0);
  useEffect(() => {
    let active = true;
    api(endpoint)
      .then((r) => {
        if (active) {
          setRows(r.rows);
          setTracks(r.tracks);
        }
      })
      .catch((error) => {
        if (active) fail(error.name === "Error" ? error.message : "Course library temporarily unavailable.");
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [version]);
  const review = id === "review";
  const row = rows.find((r) => r.id === id);
  const current = draft?.id === id ? draft : row;
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [id, step]);
  const d = current?.data;
  const revising = !!current?.publishedRevision || current?.status === "Published";
  const [uploading, setUploading] = useState(false);
  const dirty = !!current && current !== row;
  const close = () => show("");
  const stepIndex = step === "play" ? 1 : step === "pricing" ? 2 : 0;
  const update = (data: Content) => {
    if (current) {
      edit({ ...current, data });
      fail("");
    }
  };
  async function save(data: Content, publish = false) {
    if (busy || uploading) return;
    fail("");
    setBusy(true);
    try {
      const check = content.safeParse(data);
      if (!check.success) throw Error("Check " + check.error.issues[0]?.path.join(" / "));
      if (publish && problem(check.data)) throw Error(problem(check.data));
      const saved: Draft = await api(endpoint, {
        id: current?.id,
        revision: current?.revision || 0,
        data: check.data,
      });
      setRows((list) => [saved, ...list.filter((r) => r.id !== saved.id)]);
      edit(undefined);
      if (publish) {
        await api("/api/tutor/requests", { kind: "BUILDER", id: saved.id, revision: saved.revision });
        reset((n) => n + 1);
        location.hash = base + "/review";
      } else if (!current) {
        pick(0);
        location.hash = base + "/" + saved.id + "/edit";
      }
      close();
    } catch (e) {
      fail(e instanceof Error ? e.message : "Unable to save.");
    } finally {
      setBusy(false);
    }
  }
  const track = (key: string) =>
    tracks.find((t) => t.id === key)?.name || tracks.find((t) => t.id === key)?.title || key;
  const counts = (r: Draft) => r.data.levels.reduce((n, l) => n + l.lessons.length, 0);
  const matches = (f: string) =>
    rows.filter(
      (r) => f === "All" || (f === "Draft" ? ["Draft", "Rejected"].includes(r.status) : r.status === f),
    );
  const list = (review ? rows.filter((r) => r.requestId || r.note) : matches(filter)).filter((r) =>
    (r.data.title + " " + track(r.data.trackId)).toLowerCase().includes(search.toLowerCase()),
  );
  const badge = (r: Draft) => (
    <span className={s.badge} data-live={r.status === "Published"}>
      {r.status}
    </span>
  );
  const alert = error && <p role="alert">{error}</p>;
  return (
    <div className={s.root}>
      <nav>
        Tutor Portal　/　<a href={base}>Course builder</a>
        {(d || review) && (
          <>
            　/　<b>{d?.title || "Track Review"}</b>
          </>
        )}
      </nav>
      {!d || !current ? (
        <>
          <h1>{review ? "Track Review" : "All courses"}</h1>
          <p>
            {review
              ? "Follow your submissions and see the admin team’s feedback."
              : "Create, edit and publish the courses your learners see in Explore."}
          </p>
          <section>
            <div className={s.line}>
              <h3>Course library</h3>
              <a className={s.btn} href={review ? base : base + "/review"}>
                {review ? "All courses" : "Track Review"}
              </a>
              <button
                className={s.primary}
                onClick={() => {
                  fail("");
                  show("create");
                }}
              >
                <Plus size={20} />
                Create course
              </button>
            </div>
            <div className={s.filters}>
              <div>
                <Search size={18} />
                <input placeholder="Search courses" value={search} onChange={(e) => query(e.target.value)} />
              </div>
              {!review &&
                ["All", "Published", "Draft", ...(matches("Pending").length ? ["Pending"] : [])].map((f) => (
                  <button key={f} aria-pressed={filter === f} onClick={() => select(f)}>
                    {f} {matches(f).length}
                  </button>
                ))}
            </div>
            <div className={s.head}>
              <span>Course</span>
              <span>Status</span>
              <span>Learners</span>
              <span>Last edited</span>
            </div>
            {list.map((r) => {
              const name = track(r.data.trackId),
                Icon = /robot/i.test(name) ? Bot : /game/i.test(name) ? Gamepad2 : Network;
              return (
                <div className={s.row} key={r.id}>
                  <div>
                    <i>
                      <Icon size={22} />
                    </i>
                    <div>
                      <b>{r.data.title}</b>
                      <small>
                        {name} · {gradeLabel(r.data.grades)} · {r.data.levels.length} {r.data.levels.length === 1 ? "level" : "levels"} · {counts(r)}{" "}
                        {counts(r) === 1 ? "lesson" : "lessons"}
                      </small>
                      {r.note && <small>Admin feedback — {r.note}</small>}
                    </div>
                  </div>
                  {badge(r)}
                  <span>{r.learners || "—"}</span>
                  <p>
                    {new Date(r.updatedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}
                  </p>
                  <a
                    className="whitespace-nowrap inline-flex items-center gap-1"
                    onClick={() => {
                      pick(0);
                      fail("");
                    }}
                    href={base + "/" + r.id + "/edit"}
                  >
                    {r.status === "Published" ? "Edit" : r.status === "Pending" ? "View" : "Continue"}{" "}
                    <ArrowRight size={16} />
                  </a>
                </div>
              );
            })}
            <small>
              {busy
                ? "Loading courses…"
                : list.length
                  ? "Showing " +
                    list.length +
                    (list.length === 1 ? " course · " : " courses · ") +
                    matches("Published").length +
                    " published · " +
                    matches("Draft").length +
                    (matches("Draft").length === 1 ? " draft" : " drafts")
                  : review
                    ? "No reviews yet."
                    : "No courses found."}
            </small>
            {!busy && !tracks.length && <p>No active tracks available. Contact an admin.</p>}
            {alert}
          </section>
        </>
      ) : (
        <>
          <div className={s.line}>
            <div>
              <h1>{d.title}</h1>
              <p>
                {
                  [
                    "Build the levels, modules and lessons your learners will follow.",
                    "Add the build task and level test learners complete in each level.",
                    "Set the price, choose grades and publish" +
                      (revising ? " when every check is green." : "."),
                  ][stepIndex]
                }
              </p>
            </div>
            {revising && stepIndex === 0 && current.status !== "Pending" && (
              <button onClick={() => show("preview")}>
                <CirclePlay size={18} />
                Preview
              </button>
            )}
            {current.status !== "Pending" && (
              <button
                disabled={busy || uploading || (current.status === "Published" && !dirty)}
                onClick={() => void save(d)}
              >
                Save draft
              </button>
            )}
          </div>
          <div className={s.bar}>
            <div>
              {[revising ? "Course editor" : "Add Course", "Learn & Play", "Pricing and publish"].map(
                (name, i) => (
                  <a
                    key={name}
                    onClick={(e) => {
                      if (uploading) e.preventDefault();
                    }}
                    aria-current={i === stepIndex ? "step" : undefined}
                    href={base + "/" + id + "/" + ["edit", "play", "pricing"][i]}
                  >
                    <i>{i + 1}</i>
                    {name}
                  </a>
                ),
              )}
            </div>
            {badge(dirty ? { ...current, status: "Draft" } : current)}
            <small>
              {uploading
                ? "Uploading..."
                : busy
                  ? "Saving…"
                  : dirty
                    ? "Unsaved changes"
                    : "All changes saved"}
            </small>
          </div>
          {alert}
          {current.note && <p>Admin feedback — {current.note}</p>}
          {current.status === "Rejected" && <ul>{builderReviewItems(current.data).flatMap(item => {
            const check = current.checks?.[item.key];
            return check?.status === "changes" ? [<li key={item.key}>Level {item.index + 1} · {item.title} — {check.note}</li>] : [];
          })}</ul>}
          {current.status === "Pending" ? (
            <section>
              <h2>Awaiting admin review</h2>
              <Preview row={current} />
            </section>
          ) : (
            <fieldset disabled={busy}>
              {stepIndex === 0 ? (
                <Outline
                  key={id}
                  revising={revising}
                  setUploading={setUploading}
                  row={current}
                  index={Math.min(index, d.levels.length - 1)}
                  pick={pick}
                  update={update}
                  save={save}
                  discard={() => edit(undefined)}
                  basics={() => show("create")}
                />
              ) : stepIndex === 1 ? (
                <Tests
                  revising={revising}
                  data={d}
                  index={Math.min(index, d.levels.length - 1)}
                  pick={pick}
                  update={update}
                  save={save}
                />
              ) : (
                <>
                  <section className={s.price}>
                    {revising && <EditButton />}
                    <h3>Pricing</h3>
                    <p>Parents see this price in Explore and at checkout.</p>
                    <Price label="Full price" value={d.price} set={(price) => update({ ...d, price })} />
                    <small>
                      One payment, full access to{" "}
                      {d.levels.length === 1 ? "1 level" : `all ${d.levels.length} levels`}.
                    </small>
                    <hr />
                    <div className={s.line}>
                      <div>
                        <b>Allow payment in two parts</b>
                        <small>
                          {d.levels.length < 2
                            ? "Requires at least two levels."
                            : d.split
                              ? "Parents pay " +
                                money(d.first + d.second) +
                                " in total when they choose two parts."
                              : "One payment only."}
                        </small>
                      </div>
                      <button
                        role="switch"
                        aria-label="Allow payment in two parts"
                        aria-checked={d.split}
                        disabled={d.levels.length < 2}
                        onClick={() => update({ ...d, split: !d.split })}
                      />
                    </div>
                    {d.split && (
                      <div className={s.pair}>
                        <Price
                          label="Part 1 · at enrolment"
                          value={d.first}
                          set={(first) => update({ ...d, first })}
                        />
                        <Price
                          label={"Part 2 · before Level " + dueLevel(d.levels.length)}
                          value={d.second}
                          set={(second) => update({ ...d, second })}
                        />
                      </div>
                    )}
                  </section>
                  <section className={s.price}>
                    <h3>Grades</h3>
                    <p>Only learners in these grades can enrol.</p>
                    <div className={s.filters}>
                      {grades.map((g) => (
                        <button
                          key={g}
                          aria-pressed={d.grades.includes(g)}
                          onClick={() =>
                            update({
                              ...d,
                              grades: d.grades.includes(g)
                                ? d.grades.filter((n) => n !== g)
                                : [...d.grades, g].sort(),
                            })
                          }
                        >
                          Grade {g}
                        </button>
                      ))}
                    </div>
                  </section>
                  {revising && (
                    <small>Students keep the current version until an admin approves your edits.</small>
                  )}
                  <footer>
                    <button onClick={() => show("preview")}>
                      <CirclePlay size={18} />
                      Preview as learner
                    </button>
                    <button className={s.primary} onClick={() => show("confirm")}>
                      Publish course
                    </button>
                  </footer>
                </>
              )}
            </fieldset>
          )}
          {modal === "preview" && (
            <Modal close={close}>
              <button onClick={close}>Close preview</button>
              <Preview row={current} />
            </Modal>
          )}
          {modal === "confirm" && (
            <Modal close={close}>
              <div className={s.line}>
                <h2>{revising ? "Update edits?" : "Publish " + d.title + "?"}</h2>
                <button className={s.link} aria-label="Close" onClick={close}>
                  <X />
                </button>
              </div>
              {!revising && (
                <small>
                  Learners can find this course in Explore after the admin team approves it. Enrolment
                  requires a matching batch.
                </small>
              )}
              <div className={s.summary}>
                <div>
                  Price
                  <b>
                    {money(d.price)}
                    {d.split ? " or two parts" : ""}
                  </b>
                </div>
                <div>
                  Grades<b>{gradeLabel(d.grades)}</b>
                </div>
                <div>
                  Content
                  <b>
                    {d.levels.length} {d.levels.length === 1 ? "level" : "levels"} · {counts(current)}{" "}
                    {counts(current) === 1 ? "lesson" : "lessons"} ·{" "}
                    {(() => {
                      const readyCount = d.levels.filter((l) => l.ready).length;
                      return `${readyCount} ${readyCount === 1 ? "level test" : "level tests"}`;
                    })()}
                  </b>
                </div>
              </div>
              {alert}
              <footer>
                <button onClick={() => show("preview")}>Preview course</button>
                <button disabled={busy} className={s.primary} onClick={() => void save(d, true)}>
                  Publish course
                </button>
              </footer>
            </Modal>
          )}
        </>
      )}
      {modal === "create" && (
        <Basics initial={d} tracks={tracks} close={close} busy={busy} error={error} save={save} />
      )}
    </div>
  );
}
