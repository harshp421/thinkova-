"use client";
import { useEffect, useState } from "react";
import { Search, ArrowRight, CircleCheck } from "lucide-react";
import { activity, thread, type TutorQuestion } from "@shared/lib/doubts";
import type { Doubts } from "./useDoubts";
import { Messages, stamp } from "./Conversation";
import s from "./Doubts.module.css";
const tabs = { submitted: "To Resolve", waiting: "Waiting for learner", answered: "Resolved" };
type Status = keyof typeof tabs;
const code = (q: TutorQuestion) => q.batchCode || q.batchId;
const title = (q: TutorQuestion) => q.subject || q.questionText;
const date = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
function Badge({ q }: { q: TutorQuestion }) {
  return (
    <span className={q.status === "answered" ? s.green : s.orange}>
      {q.status === "submitted" ? (q.tutorReply ? "Awaiting your reply" : "Open") : tabs[q.status]}
    </span>
  );
}
function SearchBox({ hint, value, change }: { hint: string; value: string; change: (v: string) => void }) {
  return (
    <label className={s.search}>
      <Search size={18} />
      <input
        type="search"
        aria-label={hint}
        placeholder={hint}
        value={value}
        onChange={(e) => change(e.target.value)}
      />
    </label>
  );
}
export function DoubtInbox({ store }: { store: Doubts }) {
  const { items, error, loading, busy, act } = store;
  const [tab, setTab] = useState<Status>("submitted");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [days, setDays] = useState(30);
  const [batch, setBatch] = useState("");
  const [page, setPage] = useState(0);
  const [id, setId] = useState("");
  const [compose, setCompose] = useState(false);
  const [sent, setSent] = useState("");
  const [draft, setDraft] = useState("");
  const [failure, setFailure] = useState("");
  useEffect(() => {
    function sync() {
      setId(location.hash.startsWith("#question-") ? location.hash.slice(10) : "");
      setCompose(false);
      setDraft("");
      setFailure("");
      setSent("");
      window.scrollTo(0, 0);
    }
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const q = items.find((i) => encodeURIComponent(i.id) === id);
  const open = (item: TutorQuestion) => {
    location.hash = "question-" + encodeURIComponent(item.id);
  };
  const back = (next = tab) => {
    if (next !== tab) setPage(0);
    setTab(next);
    location.hash = "doubts";
  };
  const matching = items.filter((i) => {
    const haystack = [i.studentName, i.subject, i.questionText, code(i), i.lessonTitle]
      .join(" ")
      .toLowerCase();
    return (
      (!batch || i.batchId === batch) &&
      (!days || Date.parse(activity(i)) >= Date.now() - days * 86400000) &&
      [search, filter].every((t) => haystack.includes(t.trim().toLowerCase()))
    );
  });
  const rows = matching.filter((i) => i.status === tab);
  const start = Math.min(page, Math.max(0, Math.ceil(rows.length / 5) - 1)) * 5;
  const closed = q?.status === "answered";
  const confirm = closed && sent === q?.id;
  const follow = q && !!q.tutorReply && !confirm;
  const first = q?.studentName.split(" ")[0];
  const learnerLast = q && thread(q).at(-1)?.role === "student";
  async function send(item: TutorQuestion, action: "reply" | "resolve" | "reopen", resolve = false) {
    setFailure("");
    try {
      const updated = await act(item, action, action === "reply" ? draft : undefined, resolve);
      if (!updated) return;
      setDraft("");
      setCompose(false);
      setTab(updated.status);
      setPage(0);
      setSent(action === "reply" && resolve ? updated.id : "");
      if (!id) open(item);
      window.scrollTo(0, 0);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "Please try again.");
    }
  }
  const crumb = confirm ? "Resolve Doubt" : follow ? "Follow-up" : compose ? "Respond" : "Select Doubt";
  const heading = !q
    ? "Doubt Clarification"
    : confirm
      ? "Doubt resolved"
      : follow
        ? learnerLast
          ? first + " replied"
          : "Doubt thread"
        : compose
          ? "Respond to " + first
          : "Doubt details";
  const subtitle = !q
    ? "Answer questions from your batches and keep track of what’s resolved."
    : confirm
      ? first + " can see your response in My doubts. The thread is available in Resolved."
      : follow && learnerLast
        ? "They added a follow-up to your answer."
        : compose
          ? "Write a reply the student can use to improve their next attempt."
          : [code(q), q.lessonTitle, "Asked " + date(q.createdAt)].filter(Boolean).join(" · ");
  const editor = q && (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (draft.trim() && !busy) void send(q, "reply", true);
      }}
    >
      <label>
        {follow ? "Your reply" : "Your response"}
        <textarea
          autoFocus={!follow}
          maxLength={2000}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          required
        />
      </label>
      <div className={s.actions}>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setDraft("");
            setCompose(false);
            if (follow) back();
          }}
        >
          Cancel
        </button>
        {follow && (
          <button type="button" disabled={busy} onClick={() => void send(q, "resolve")}>
            Mark resolved
          </button>
        )}
        {follow && (
          <button
            type="button"
            disabled={!draft.trim() || busy}
            onClick={() => {
              if (draft.trim() && !busy) void send(q, "reply", false);
            }}
          >
            Send &amp; wait for learner
          </button>
        )}
        <button className={s.primary} disabled={!draft.trim() || busy}>
          {busy ? "Sending…" : "Send and resolve"} <ArrowRight size={16} />
        </button>
      </div>
    </form>
  );
  return (
    <div className={s.root}>
      <header className={s.heading}>
        <div>
          Tutor Portal　/　
          {q ? (
            <>
              <button onClick={() => back()}>Doubt Clarification</button>　/　<b>{crumb}</b>
            </>
          ) : (
            <b>Doubt Clarification</b>
          )}
        </div>
        <h1>{heading}</h1>
        <p>{subtitle}</p>
      </header>
      {(error || failure) && <p role="alert">{failure || error}</p>}
      {!id ? (
        <>
          <SearchBox
            hint="Search questions or students"
            value={search}
            change={(v) => {
              setSearch(v);
              setPage(0);
            }}
          />
          <section className={s.panel}>
            <div className={s.tabs}>
              {(Object.keys(tabs) as Status[]).map((t) => (
                <button
                  key={t}
                  aria-pressed={tab === t}
                  onClick={() => {
                    setTab(t);
                    setPage(0);
                  }}
                >
                  {tabs[t]} <span>{matching.filter((i) => i.status === t).length}</span>
                </button>
              ))}
            </div>
            <div className={s.filters}>
              <SearchBox
                hint="Search by learner, batch or question"
                value={filter}
                change={(v) => {
                  setFilter(v);
                  setPage(0);
                }}
              />
              <select
                aria-label="Batch"
                value={batch}
                onChange={(e) => {
                  setBatch(e.target.value);
                  setPage(0);
                }}
              >
                <option value="">Batch</option>
                {Array.from(new Map(items.map((i) => [i.batchId, code(i)]))).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <select
                aria-label="Date range"
                value={days}
                onChange={(e) => {
                  setDays(Number(e.target.value));
                  setPage(0);
                }}
              >
                {[7, 30, 90, 0].map((d) => (
                  <option key={d} value={d}>
                    {d ? "Last " + d + " days" : "All time"}
                  </option>
                ))}
              </select>
            </div>
            {loading ? (
              <p role="status">Loading questions…</p>
            ) : !rows.length && !error ? (
              <p>No questions match this view.</p>
            ) : null}
            {rows.slice(start, start + 5).map((i) => (
              <div key={i.id} className={s.row}>
                <button onClick={() => open(i)} className={s.author}>
                  <span className={s.avatar}>{i.studentName[0]}</span>
                  <span>
                    <strong>{title(i)}</strong>
                    <small>
                      {i.studentName} · {code(i)}
                    </small>
                  </span>
                </button>
                <Badge q={i} />
                <small>
                  {i.status === "answered" ? "Resolved " : ""}
                  {stamp(activity(i))}
                </small>
                <button
                  className={s.link}
                  disabled={busy}
                  onClick={() => open(i)}
                >
                  View →
                </button>
              </div>
            ))}
            {!!rows.length && (
              <footer className={s.actions}>
                <small>
                  Showing {start + 1}–{Math.min(rows.length, start + 5)} of {rows.length}
                </small>
                <button disabled={!start} onClick={() => setPage(start / 5 - 1)}>
                  Previous
                </button>
                <button
                  disabled={start + 5 >= rows.length}
                  className={s.primary}
                  onClick={() => setPage(start / 5 + 1)}
                >
                  Next
                </button>
              </footer>
            )}
          </section>
        </>
      ) : !q ? (
        <div>
          {loading ? "Loading question…" : "Question unavailable."}{" "}
          <button className={s.link} onClick={() => back()}>
            Back to doubts
          </button>
        </div>
      ) : follow ? (
        <>
          <div className={s.tabs}>
            {(["submitted", "answered"] as const).map((t) => (
              <button key={t} aria-pressed={closed === (t === "answered")} onClick={() => back(t)}>
                {t === "submitted" ? "Doubt Thread" : "Resolved"} {items.filter((i) => i.status === t).length}
              </button>
            ))}
          </div>
          <section className={s.panel}>
            <div className={s.line}>
              <Badge q={q} />
              <h2>{title(q)}</h2>
              {closed && <small>Closed {stamp(activity(q))}</small>}
            </div>
            <Messages q={q} />
            {q.status === "submitted" ? (
              editor
            ) : (
              <div className={s.actions}>
                {closed ? (
                  <>
                    <small>
                      <CircleCheck size={16} /> Marked resolved by {q.resolvedBy || q.tutorReply?.tutorName} ·{" "}
                      {stamp(activity(q))}
                    </small>
                    <button disabled={busy} onClick={() => send(q, "reopen")}>
                      Reopen thread
                    </button>
                  </>
                ) : (
                  <button disabled={busy} onClick={() => send(q, "resolve")}>
                    Mark resolved
                  </button>
                )}
              </div>
            )}
          </section>
        </>
      ) : (
        <section className={s.detail}>
          <Badge q={q} />
          <h2>{title(q)}</h2>
          <div className={s.author}>
            <span className={s.avatar}>{q.studentName[0]}</span>
            <div>
              <strong>{q.studentName}</strong>
              <small>
                Batch - {code(q)} · {stamp(q.createdAt)}
              </small>
            </div>
          </div>
          {q.subject && <p>{q.questionText}</p>}
          {q.attachmentName && <small>{q.attachmentName}</small>}
          <hr />
          {confirm ? (
            <>
              <h2>Tutor response</h2>
              <p>
                {q.tutorReply?.tutorName} · {date(activity(q))}
              </p>
              <div>{q.tutorReply?.message}</div>
              <div className={s.actions}>
                <button className={s.primary} onClick={() => back("answered")}>
                  Back to doubts
                </button>
              </div>
            </>
          ) : compose ? (
            editor
          ) : (
            <>
              <p>No replies yet.</p>
              <div className={s.actions}>
                <button className={s.primary} onClick={() => setCompose(true)}>
                  Respond <ArrowRight size={16} />
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
