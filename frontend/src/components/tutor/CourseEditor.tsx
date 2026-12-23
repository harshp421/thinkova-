"use client";
import { useState, useRef } from "react";
import {
  Pencil,
  ChevronDown,
  CirclePlay,
  GripVertical,
  Plus,
  Upload,
  Download,
  Triangle,
  Circle,
  Square,
  HelpCircle,
  Sparkle,
} from "lucide-react";
import {
  lesson,
  level,
  complete,
  testValid,
  type Draft,
  type Content,
  type Level,
} from "@shared/lib/course-builder";
import { formatEnrollmentAmount as money } from "@shared/lib/enrollment-pricing";
import s from "./CourseBuilder.module.css";
export function EditButton() {
  return (
    <button
      className={s.pencil}
      onClick={(e) => {
        const target = e.currentTarget
          .closest("section")
          ?.querySelector<HTMLInputElement | HTMLSelectElement>("input:not([type=hidden]),select");
        target?.focus();
        if (target instanceof HTMLInputElement) target.select();
      }}
    >
      <Pencil size={16} />
      Edit
    </button>
  );
}
type Props = {
  revising: boolean;
  index: number;
  pick: (i: number) => void;
  update: (data: Content) => void;
  save: (data: Content) => void;
};
const path = (id: string) => "/api/learning/builder?course=" + id;
function Shape({ name }: { name: string }) {
  const Icon =
    name === "Triangle" ? Triangle : name === "Circle" ? Circle : name === "Square" ? Square : null;
  return Icon ? (
    <Icon size={32} fill={name === "Triangle" ? "#ff6c26" : name === "Square" ? "#5cb989" : "#3666d7"} />
  ) : null;
}
function Pattern({ items }: { items: string[] }) {
  return items.length ? (
    <div className={s.pattern}>
      {items.map((item, i) => (
        <Shape key={i} name={item} />
      ))}
      <HelpCircle />
    </div>
  ) : null;
}
export function Outline({
  row,
  index,
  pick,
  update,
  save,
  discard,
  basics,
  revising,
  setUploading,
}: Props & { row: Draft; setUploading: (busy: boolean) => void; discard: () => void; basics: () => void }) {
  const d = row.data,
    l = d.levels[index]!;
  const [pos, set] = useState(0),
    [message, msg] = useState("");
  const j = Math.min(pos, l.lessons.length - 1),
    x = l.lessons[j];
  const doc = useRef<HTMLInputElement>(null),
    video = useRef<HTMLInputElement>(null);
  function patch(changes: Partial<Level>) {
    update({ ...d, levels: d.levels.map((item, i) => (index === i ? { ...item, ...changes } : item)) });
  }
  function change(changes: Partial<Level["lessons"][number]>) {
    patch({ lessons: l.lessons.map((item, i) => (i === j ? { ...item, ...changes } : item)) });
  }
  async function upload(file?: File, isVideo = false) {
    if (!file || !x || message.startsWith("Uploading")) return;
    if (isVideo ? !/\.(mp4|mov)$/i.test(file.name) : !/\.(docx?|pdf)$/i.test(file.name)) {
      msg("Check the file type.");
      return;
    }
    msg("Uploading…");
    try {
      setUploading(true);
      const res = await fetch(path(row.id) + "&name=" + encodeURIComponent(file.name), {
        method: "POST",
        body: file,
      });
      const a = await res.json();
      if (!res.ok) throw Error(a.error || "Upload failed");
      change(
        isVideo ? { video: a, recording: x.recording || file.name } : { materials: [...x.materials, a] },
      );
      msg("");
    } catch (e) {
      msg(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }
  function addLevel() {
    update({ ...d, levels: [...d.levels, level()] });
    pick(d.levels.length);
    set(0);
  }
  return (
    <fieldset disabled={message === "Uploading…"} className={s.columns}>
      <section>
        <div className={s.line}>
          <h3>Course structure</h3>
          {revising ? (
            <button className={s.link} disabled={d.levels.length >= 52} onClick={addLevel}>
              <Plus size={18} />
              Add level
            </button>
          ) : (
            <button className={s.link} onClick={basics}>
              Edit details
            </button>
          )}
        </div>
        <small className={revising ? "" : "text-center"}>
          {d.levels.length} levels · {d.levels.reduce((n, a) => n + a.lessons.length, 0)} lessons
        </small>
        {d.levels.map((a, i) => (
          <div key={i}>
            {(!revising || i !== index) && (
              <button
                className={s.wide}
                data-existing={revising}
                onClick={() => {
                  pick(i);
                  set(0);
                }}
              >
                {revising ? "Level " + (i + 1) + " \u00b7 " : <Plus size={18} />}
                {a.title || "Create level " + (i + 1)}
                <small>{a.lessons.length} lessons</small>
                {revising && <ChevronDown size={16} />}
              </button>
            )}
            {i === index && (
              <div className={s.active}>
                <div className={s.line}>
                  <b>Level {i + 1}</b>
                  <input
                    aria-label="Level title"
                    placeholder="Level title"
                    value={l.title}
                    onChange={(e) => patch({ title: e.target.value })}
                  />
                  <small>Week {i + 1}</small>
                </div>
                {l.lessons.map((a, k) => (
                  <button
                    className={s.item}
                    key={k}
                    aria-current={k === j}
                    draggable
                    onDragStart={(e) => e.dataTransfer.setData("text/plain", String(k))}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const from = Number(e.dataTransfer.getData("text/plain"));
                      const lessons = [...l.lessons];
                      if (!lessons[from]) return;
                      lessons.splice(k, 0, lessons.splice(from, 1)[0]!);
                      patch({ lessons, ready: false });
                      set(k);
                    }}
                    onClick={() => set(k)}
                  >
                    <CirclePlay size={19} />
                    <span>
                      {k + 1}. {a.title || "New lesson"}
                      <small>
                        {a.video ? "Video" : "Lesson"} · {a.minutes} min
                      </small>
                    </span>
                    <GripVertical size={14} />
                  </button>
                ))}
                <a className={s.item} href={"#course-builder/" + row.id + "/play"}>
                  <Sparkle size={18} />
                  <span>
                    Level {i + 1} test<small>Set up in Learn & Play</small>
                  </span>
                </a>
                <button
                  className={s.link}
                  onClick={() => {
                    set(l.lessons.length);
                    patch({ lessons: [...l.lessons, lesson()], ready: false });
                  }}
                >
                  <Plus size={18} />
                  Add lesson
                </button>
              </div>
            )}
          </div>
        ))}
        {revising ? (
          <button className={s.link} onClick={basics}>
            Edit details
          </button>
        ) : (
          <button disabled={d.levels.length >= 52} className={s.wide} onClick={addLevel}>
            + Add level {d.levels.length + 1}
          </button>
        )}
      </section>
      <section>
        {x ? (
          <>
            {revising && <EditButton />}
            <em>
              Level {index + 1} · Lesson {j + 1}
            </em>
            <h2>{x.title || "New lesson"}</h2>
            <label>
              Lesson title
              <input value={x.title} onChange={(e) => change({ title: e.target.value })} />
            </label>
            {revising && <hr />}
            <div className={s.line + " mt-5"}>
              <b>Materials</b>
              <button className={s.link} onClick={() => doc.current?.click()}>
                <Plus size={18} />
                Add material
              </button>
            </div>
            <input
              hidden
              type="file"
              accept=".pdf,.doc,.docx"
              ref={doc}
              onChange={(e) => {
                void upload(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            {!x.materials.length && (
              <div className={s.box}>
                <Download size={19} />
                <b>Attach Pdf/Doc</b>
                <button className={s.link} onClick={() => doc.current?.click()}>
                  <Upload size={18} />
                  Upload
                </button>
              </div>
            )}
            {x.materials.map((a) => (
              <div key={a.id} className={s.box}>
                <Download size={19} />
                <a href={path(row.id) + "&asset=" + a.id} download={a.name}>
                  {a.name}
                </a>
                <button
                  className={s.link}
                  style={{color:"#bb2118"}}
                  onClick={() => change({ materials: x.materials.filter((m) => m !== a) })}
                >
                  Remove
                </button>
              </div>
            ))}
            {message && <p role="status">{message}</p>}
            {!revising && <hr />}
            <h2 className={revising ? "mt-5" : undefined}>{revising ? "Update recording" : "Add a recording"}</h2>
            <p>Attach the video and give it a title students will recognise.</p>
            <h3 className="mt-4">Video and details</h3>
            <input
              hidden
              type="file"
              accept=".mp4,.mov"
              ref={video}
              onChange={(e) => {
                void upload(e.target.files?.[0], true);
                e.target.value = "";
              }}
            />
            {x.video ? (
              <>
                <b className={s.caption}>Lesson video</b>
                <div className={s.box + " " + s.recording}>
                  <CirclePlay size={22} />
                  <span>
                    <b>{x.video.name}</b>
                    <small>
                      {[
                        x.minutes + " min",
                        x.video.bytes && (x.video.bytes / 1048576).toFixed(1) + " MB",
                        x.video.uploadedAt &&
                          "Uploaded " +
                            new Date(x.video.uploadedAt).toLocaleDateString("en-GB", {
                              day: "numeric",
                              month: "short",
                            }),
                      ]
                        .filter(Boolean)
                        .join(" \u00b7 ")}
                    </small>
                  </span>
                  <span className={s.badge} data-live="true">
                    Ready
                  </span>
                  <button className={s.link} onClick={() => video.current?.click()}>
                    <Upload size={18} />
                    Replace
                  </button>
                </div>
              </>
            ) : (
              <div
                className={s.drop}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void upload(e.dataTransfer.files[0], true);
                }}
              >
                <Upload />
                <b>Drag and drop a recording</b>
                <p>MP4 or MOV</p>
                <button className={s.primary} onClick={() => video.current?.click()}>
                  Choose video
                </button>
              </div>
            )}
            <label>
              Recording title
              <input value={x.recording} onChange={(e) => change({ recording: e.target.value })} />
            </label>
            <label>
              Description (optional)
              <textarea
                placeholder="Add a short summary for students"
                value={x.description}
                onChange={(e) => change({ description: e.target.value })}
              />
            </label>
            <label>
              Minutes
              <input
                type="number"
                min={1}
                value={x.minutes}
                onChange={(e) => change({ minutes: +e.target.value })}
              />
            </label>
            <footer>
              <button
                className={s.link}
                style={{ color: "#bb2118", marginRight: "auto" }}
                onClick={() => {
                  patch({
                    lessons: l.lessons.filter((_, k) => k !== j),
                    opens: Math.min(l.opens, l.lessons.length - 1),
                    ready: false,
                  });
                  set(0);
                }}
              >
                Delete lesson
              </button>
              <button onClick={discard}>Discard changes</button>
              <button className={s.primary} onClick={() => save(d)}>
                Save lesson
              </button>
            </footer>
          </>
        ) : (
          <p>Add a lesson to this level.</p>
        )}
      </section>
    </fieldset>
  );
}

export function Tests({ revising, data: d, index, pick, update, save }: Props & { data: Content }) {
  const l = d.levels[index]!;
  const [open, set] = useState(0),
    [error, msg] = useState("");
  function patch(p: Partial<Level>, persist = false) {
    const next = { ...d, levels: d.levels.map((a, i) => (i === index ? { ...a, ready: false, ...p } : a)) };
    msg("");
    update(next);
    if (persist) save(next);
  }
  function question(p: Partial<Level["questions"][number]>) {
    patch({ questions: l.questions.map((a, i) => (i === open ? { ...a, ...p } : a)) });
  }
  return (
    <div className={s.tests}>
      <section>
        <label>
          Level
          <select
            value={index}
            onChange={(e) => {
              pick(+e.target.value);
              set(0);
              msg("");
            }}
          >
            {d.levels.map((a, i) => (
              <option key={i} value={i}>
                Level {i + 1} · {a.title}
              </option>
            ))}
          </select>
        </label>
        {l.tasks.map((t, i) => {
          const task = (p: Partial<typeof t>) =>
            patch({ tasks: l.tasks.map((v, n) => (n === i ? { ...v, ...p } : v)) });
          return (
            <div key={i}>
              <label>
                Build task title
                <input value={t.title} onChange={(e) => task({ title: e.target.value })} />
              </label>
              <label>
                Submission format
                <select
                  value={t.format}
                  onChange={(e) => task({ format: e.target.value as typeof t.format })}
                >
                  {["Document", "Video", "Link", "Project"].map((a) => (
                    <option key={a}>{a}</option>
                  ))}
                </select>
              </label>
              <label>
                Instructions
                <textarea value={t.instructions} onChange={(e) => task({ instructions: e.target.value })} />
              </label>
              <button className={s.link} onClick={() => patch({ tasks: l.tasks.filter((_, n) => i !== n) })}>
                Remove task
              </button>
            </div>
          );
        })}
        <button
          className={s.link}
          onClick={() => patch({ tasks: [...l.tasks, { title: "", format: "Document", instructions: "" }] })}
        >
          <Plus size={18} />
          Add build task
        </button>
        <hr />
        <b>Learn & Play</b>
        <progress max={d.levels.length} value={d.levels.filter(complete).length} />
        <small>
          {d.levels.filter(complete).length} of {d.levels.length} levels · publish needs all {d.levels.length}
        </small>
      </section>
      <section>
        <div className={s.line}>
          <div>
            <em>Level {index + 1} · Test</em>
            <h2>{l.title || "Level " + (index + 1)} test</h2>
          </div>
          {revising ? <EditButton /> : <span className={s.badge}>{l.ready ? "Ready" : "Draft"}</span>}
        </div>
        <div className={s.pair}>
          <label>
            Retries
            <select value={l.retries} onChange={(e) => patch({ retries: +e.target.value })}>
              {[0, 1, 2, 3, 4, 5, 10].map((n) => (
                <option key={n} value={n}>
                  {n || "Unlimited"}
                </option>
              ))}
            </select>
          </label>
          <label>
            Opens
            <select value={l.opens} onChange={(e) => patch({ opens: +e.target.value })}>
              <option value={0}>Immediately</option>
              {l.lessons.map((_, i) => (
                <option key={i} value={i + 1}>
                  After lesson {i + 1}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className={s.line + " mt-5"}>
          <h3>
            Questions <span className="text-sm">{l.questions.length} in total</span>
          </h3>
          <button
            onClick={() => {
              set(l.questions.length);
              patch({
                questions: [
                  ...l.questions,
                  { prompt: "", options: ["", ""], correct: -1, explanation: "", pattern: [] },
                ],
              });
            }}
          >
            <Plus size={18} />
            Add question
          </button>
        </div>
        {l.questions.map((q, i) =>
          i !== open ? (
            <div key={i} className={s.box}>
              <b>Question {i + 1}</b>
              {q.prompt}
              <button className={s.link} onClick={() => set(i)}>
                Edit
              </button>
            </div>
          ) : (
            <div key={i} className={s.question}>
              <div className={s.line}>
                <b>Question {i + 1}</b>
                <span className={s.badge}>Multiple choice</span>
                <button
                  className={s.link}
                  onClick={() => {
                    patch({ questions: l.questions.filter((_, n) => n !== i) });
                    set(0);
                  }}
                >
                  Remove
                </button>
              </div>
              <label>
                Question
                <input value={q.prompt} onChange={(e) => question({ prompt: e.target.value })} />
              </label>
              <Pattern items={q.pattern} />
              <div className={s.line}>
                {(["Triangle", "Circle", "Square"] as const).map((a) => (
                  <button
                    key={a}
                    aria-label={"Add " + a}
                    disabled={q.pattern.length >= 10}
                    className={s.link}
                    onClick={() => question({ pattern: [...q.pattern, a] })}
                  >
                    <Shape name={a} />
                  </button>
                ))}
                {q.pattern.length > 0 && (
                  <button onClick={() => question({ pattern: q.pattern.slice(0, -1) })}>Undo</button>
                )}
              </div>
              <b>Answer options · tap the circle to mark the correct one</b>
              {q.options.map((o, n) => (
                <div key={n} className={s.option} data-correct={n === q.correct}>
                  <input
                    aria-label={"Correct option " + (n + 1)}
                    type="radio"
                    checked={n === q.correct}
                    onChange={() => question({ correct: n })}
                  />
                  <Shape name={o} />
                  <input
                    aria-label={"Option " + (n + 1)}
                    value={o}
                    placeholder="Answer or shape name"
                    onChange={(e) =>
                      question({ options: q.options.map((v, k) => (k === n ? e.target.value : v)) })
                    }
                  />
                  {q.correct === n && <small>Correct answer</small>}
                  {q.options.length > 2 && (
                    <button
                      className={s.link}
                      onClick={() => question({ options: q.options.filter((_, k) => k !== n), correct: -1 })}
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
              <button
                className={s.link}
                disabled={q.options.length >= 8}
                onClick={() => question({ options: [...q.options, ""] })}
              >
                <Plus size={18} />
                Add option
              </button>
              <label>
                Explanation shown after answering
                <textarea value={q.explanation} onChange={(e) => question({ explanation: e.target.value })} />
              </label>
            </div>
          ),
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          <small>
            {l.questions.length} questions · {Math.ceil(l.questions.length * 1.5)} min
          </small>
          <button onClick={() => save(d)}>Save draft</button>
          <button
            className={s.primary}
            onClick={() =>
              testValid(l)
                ? patch({ ready: true }, true)
                : msg("Add questions, distinct options and a correct answer to each.")
            }
          >
            Mark test ready
          </button>
        </footer>
      </section>
    </div>
  );
}
export function Preview({ row, release = false, showLegacyPricing = true, showAnswers = true }:
  { row: Draft; release?: boolean; showLegacyPricing?: boolean; showAnswers?: boolean }) {
  const d = row.data;
  const previewPath = path(row.id) + (release ? "&release=1" : "");
  return (
    <div className={s.preview}>
      <h2>{d.title}</h2>
      <p>{d.summary}</p>
      <b>
          {showLegacyPricing && (money(d.price) + (d.split ? " or " + money(d.first) + " + " + money(d.second) : "") + " · ")}
          Grades {d.grades.join(", ")}
      </b>
      {d.levels.map((l, i) => (
        <details key={i}>
          <summary>
            Level {i + 1} · {l.title}
          </summary>
          {l.lessons.map((x, j) => (
            <div key={j}>
              <b>{x.title}</b>
              <p>{x.description}</p>
                {x.video && <video controls preload="none" src={previewPath + "&asset=" + x.video.id} />}
              {x.materials.map((a) => (
                  <a key={a.id} download={a.name} href={previewPath + "&asset=" + a.id}>
                  {a.name}
                </a>
              ))}
            </div>
          ))}
          {l.tasks.map((t, j) => (
            <p key={j}>
              {t.title} · {t.format} — {t.instructions}
            </p>
          ))}
          <small>
            Test after {l.opens} lessons · {l.retries || "Unlimited"} retries
          </small>
          {l.questions.map((q, j) => (
            <details key={j}>
              <summary>{q.prompt}</summary>
              <Pattern items={q.pattern} />
              {q.options.map((o, n) => (
                <p key={n}>
                  {o}
                  {showAnswers && q.correct === n ? " (correct)" : ""}
                </p>
              ))}
              {showAnswers && q.explanation}
            </details>
          ))}
        </details>
      ))}
    </div>
  );
}
