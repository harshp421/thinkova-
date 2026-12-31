"use client";
import { Fragment, useEffect, useState, useSyncExternalStore } from "react";
import { ArrowRight, Check, CircleCheck, ClipboardList, Search } from "lucide-react";
import { AttachmentViewer, PageCount } from "./PortfolioViewer";
import s from "./Portfolios.module.css";
import type { BuildSubmissionRecord, SubmittedFile } from "@shared/data/learning-tasks";
type Term = {
  termId: string;
  batchCode: string;
  studentId: string;
  studentName: string;
  batchId: string;
  courseTitle: string;
  enrolledAt: string;
};
type Item = Term &
  BuildSubmissionRecord & {
    version: number;
    goal: string;
    draftReview?: { scores: number[]; feedback: string };
  };
type Data = {
  work: Item[];
  terms: Term[];
  batches: { id: string; batchCode: string }[];
  activeBatchId?: string;
};
const api = "/api/tutor/portfolios";
const card = s.card,
  row = s.row,
  link = s.link,
  outline = s.outline;
const date = (value?: string, long = false) =>
  value
    ? new Date(value).toLocaleDateString("en-GB", {
        day: "numeric",
        month: long ? "long" : "short",
        year: long ? "numeric" : undefined,
        timeZone: "Asia/Kolkata",
      })
    : "";
function stamp(value?: string) {
  return value
    ? date(value) +
        ", " +
        new Date(value).toLocaleTimeString("en-US", {
          hour: "numeric",
          minute: "2-digit",
          timeZone: "Asia/Kolkata",
        })
    : "";
}
function Doc() {
  return (
    <span className={s.doc}>
      <svg width="16" height="20" viewBox="0 0 16 20" aria-hidden>
        <path d="M1 2Q1 0 3 0H10L15.5 5.5V18Q15.5 20 13.5 20H3Q1 20 1 18Z" />
        <path fill="#554943" d="M10 0v5.5h5.5Z" />
        <path stroke="#ff6c26" strokeWidth="1.7" strokeLinecap="round" d="M5 11h6M5 15h4" />
      </svg>
    </span>
  );
}
function status(w: Item) {
  return w.review
    ? "Reviewed"
    : w.draftReview
      ? "Under review"
      : w.version > 1
        ? "Resubmitted"
        : "Pending review";
}
function historyButtonText(w: Item) {
  return w.review ? "Feedback sent" : "Awaiting your review";
}
function FileMeta({ w, f }: { w: Item; f: SubmittedFile }) {
  return f.type === "application/pdf" ? <PageCount url={filePath(w, f)} fallback={f.size} /> : f.size;
}
const sum = (scores: number[]) => scores.reduce((a, b) => a + b, 0);
const criteria = ["Task completion", "Prompt design", "Testing and iteration"];
function scope(w: Term) {
  return new URLSearchParams({ batchId: w.batchId, studentId: w.studentId, termId: w.termId });
}
function filePath(w: Item, f: SubmittedFile) {
  const p = scope(w);
  p.set("file", f.id);
  p.set("taskId", w.taskId);
  p.set("version", String(w.version));
  return api + "?" + p;
}
type Screen = "details" | "history" | "viewer" | "evaluate" | "sent";
function subscribe(sync: () => void) {
  window.addEventListener("hashchange", sync);
  return () => window.removeEventListener("hashchange", sync);
}
function readHash() {
  return location.hash;
}
export function Portfolios({
  admin = false,
  onReviewed,
}: {
  admin?: boolean;
  onReviewed?: (id: string) => void;
}) {
  const hash = useSyncExternalStore(subscribe, readHash, () => "");
  return <PortfolioScreen hash={hash} admin={admin} onReviewed={onReviewed} />;
}
export function PortfolioScreen({
  hash,
  admin = false,
  onReviewed,
  initialData,
}: {
  hash: string;
  admin?: boolean;
  onReviewed?: (id: string) => void;
  initialData?: Data;
}) {
  const [batch, setBatch] = useState("");
  const [options, setOptions] = useState<Data["batches"]>([]);
  const [data, setData] = useState<Data | undefined>(initialData);
  const [term, setTerm] = useState("");
  const [query, setQuery] = useState("");
  const [path = "", search] = hash.split("?");
  const params = new URLSearchParams(search);
  const id = params.get("id");
  const reviewed = ["#review-project/reviewed", "#review-portfolio/reviewed"].includes(path) || params.has("reviewed");
  const screen = path.split("/")[1];
  function navigate(target?: Item, next: Screen = "details", attachment?: SubmittedFile, tab = reviewed) {
    const p = new URLSearchParams();
    if (target) p.set("id", target.submissionId);
    if (attachment) p.set("file", attachment.id);
    if (target && tab) p.set("reviewed", "1");
    location.hash =
      "review-project" + (target ? "/" + next : tab ? "/reviewed" : "") + (p.size ? "?" + p : "");
  }
  function open(target?: Item) {
    navigate(target);
  }
  const [edits, setEdits] = useState<Record<string, { scores: number[]; feedback: string }>>({});
  const [message, setMessage] = useState("");
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const c = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      c.abort();
    }, 15_000);
    if (!initialData) setData(undefined);
    setLoadError("");
    setMessage("");
    fetch(api + (batch ? "?" + new URLSearchParams({ batchId: batch }) : ""), {
      signal: c.signal,
      cache: "no-store",
    })
      .then(async (r) => {
        const d: Data = await r.json();
        if (!r.ok || !Array.isArray(d.batches) || !Array.isArray(d.terms) || !Array.isArray(d.work)) throw Error();
        if (c.signal.aborted) return;
        if (!batch) {
          const validBatches = d.batches.filter((option) => typeof option.id === "string" && option.id.trim());
          setOptions(validBatches);
        }
        setData(d);
      })
      .catch(() => {
        if (timedOut || !c.signal.aborted) setLoadError("Could not load portfolios.");
      })
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      c.abort();
    };
  }, [batch, admin, initialData, retry]);
  const w = data?.work.find((x) => x.submissionId === id);
  const file = w?.files.find((f) => f.id === params.get("file") && !f.url);
  const page: Screen =
    screen === "history" ||
    (screen === "viewer" && file) ||
    (screen === "evaluate" && !admin && !w?.review) ||
    (screen === "sent" && w?.review && !admin)
      ? screen
      : "details";
  function go(next: Screen) {
    navigate(w, next);
  }
  useEffect(() => {
    setMessage("");
    window.scrollTo(0, 0);
  }, [hash]);
  const { feedback, scores } = (w && edits[w.submissionId]) ||
    w?.draftReview || { feedback: "", scores: [0, 0, 0] };
  function update(next: { scores?: number[]; feedback?: string }) {
    if (w) setEdits((old) => ({ ...old, [w.submissionId]: { feedback, scores, ...next } }));
  }
  const all = data?.work || [];
  const selected = all.filter(
    (x) =>
      (!term || term === x.termId) &&
      [x.taskTitle, x.studentName, x.studentId, x.batchCode, x.courseTitle]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const list = admin ? selected : selected.filter((x) => !!x.review === reviewed);
  const versions = all
    .filter((x) => x.termId === w?.termId && x.taskId === w?.taskId)
    .sort((a, b) => b.version - a.version);
  const latest = versions[0];
  async function save(action: "draft" | "publish") {
    if (!w || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const r = await fetch(api + "?" + scope(w), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          feedback,
          scores,
          version: w.version,
          taskId: w.taskId,
          termId: w.termId,
        }),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error || "Could not save.");
      setData(
        (old) =>
          old && {
            ...old,
            work: old.work.map((x) =>
              x.submissionId === w.submissionId ? { ...x, draftReview: undefined, ...d.result } : x,
            ),
          },
      );
      if (action === "publish") {
        if (location.hash === hash) go("sent");
        onReviewed?.(w.submissionId);
        window.scrollTo(0, 0);
      } else setMessage("Draft saved.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }
  const first = w?.studentName.split(" ")[0];
  const title = !w
    ? admin
      ? "Batch portfolios"
      : "Projects"
    : page === "viewer"
      ? file?.name.replace(/\.[^.]+$/, "")
      : page === "history"
        ? "Version history"
        : page === "sent"
          ? "Feedback submitted"
          : page === "evaluate"
            ? "Evaluate & review"
            : "Project submission";
  const historyButton = (
    <button className={outline} disabled={busy} onClick={() => go("history")}>
      Version History
    </button>
  );
  const canReview = w && !admin && !w.review;
  const evaluate = canReview && (
    <button className={s.primary} onClick={() => go("evaluate")}>
      Evaluate &amp; review <ArrowRight size={19} />
    </button>
  );
  const previous = versions[1];
  const reviewTarget = page === "history" ? latest : w;
  const pills = reviewed && !all.some((x) => x.review);
  return (
    <div className={s.root}>
      <header className={s.head}>
        <div>
          <nav aria-label="Breadcrumb">
            {admin ? "Admin" : "Tutor Portal"} <span>/</span>
            <button disabled={busy} onClick={() => open()}>
              {admin ? "Portfolios" : "Projects"}
            </button>
            {w && (
              <>
                <span>/</span>
                {(page === "viewer" || page === "history") && (
                  <>
                    <button
                      onClick={() =>
                        navigate(reviewTarget, !admin && !reviewTarget?.review ? "evaluate" : "details")
                      }
                    >
                      {!admin && !reviewTarget?.review ? "Evaluate & Review" : "Select project"}
                    </button>
                    <span>/</span>
                  </>
                )}
                <strong>
                  {
                    {
                      details: "Select project",
                      evaluate: "Evaluate & Review",
                      history: "Version history",
                      viewer: "File viewer",
                      sent: "Submit Feedback",
                    }[page]
                  }
                </strong>
              </>
            )}
          </nav>
          <h1>{title}</h1>
          <p>
            {!w ? (
              admin ? (
                "Choose a batch and open a student’s enrollment to see one term."
              ) : (
                "Review student work and share feedback they can act on."
              )
            ) : page === "history" ? (
              w.taskTitle + " · " + w.studentName
            ) : page === "sent" ? (
              first + " can now see your rubric scores and written feedback."
            ) : page === "evaluate" ? (
              "Use the rubric and give " + first + " a clear next step."
            ) : page === "viewer" && file ? (
              <>
                {w.studentName} · Build task · V{w.version} · <FileMeta w={w} f={file} />
              </>
            ) : (
              <>
                {w.studentName} · {w.batchCode} · Submitted {date(w.submittedAt)} · v{w.version}
              </>
            )}
          </p>
        </div>
        {w && page !== "sent" && page !== "history" && historyButton}
      </header>
      {!w && admin && (
        <div className={row}>
          <label>
            Batch{" "}
            <select
              className={outline}
              value={batch || data?.activeBatchId || options[0]?.id || ""}
              onChange={(e) => {
                setBatch(e.target.value);
                setTerm("");
                setQuery("");
              }}
            >
              {options.map((b) => {
                const duplicate = options.filter((o) => o.batchCode === b.batchCode).length > 1;
                return (
                  <option key={b.id} value={b.id}>
                    {duplicate ? `${b.batchCode} (${b.id})` : b.batchCode}
                  </option>
                );
              })}
            </select>
          </label>
        </div>
      )}
      {loadError && <p role="alert">{loadError} <button onClick={() => setRetry(value => value + 1)}>Retry</button></p>}
      {!data && !loadError && <p role="status">Loading projects…</p>}
      {data && !w && (
        <>
          {admin && (
            <section className={card}>
              <div className={row}>
                <h2 className="text-xl font-semibold flex-1">Registered students</h2>
                <button
                  className={link}
                  onClick={() => {
                    setTerm("");
                    setQuery("");
                  }}
                >
                  Entire batch
                </button>
              </div>
              {data.terms.map((t) => (
                <button
                  key={t.termId}
                  className={
                    row +
                    " w-full text-left p-3 rounded-xl " +
                    (t.termId === term ? "bg-orange-100" : "bg-stone-50")
                  }
                  onClick={() => {
                    setTerm(t.termId);
                    setQuery("");
                  }}
                >
                  <span className="flex-1">
                    <strong>
                      {t.studentName} · {t.studentId}
                    </strong>
                    <br />
                    {t.courseTitle} · {date(t.enrolledAt, true)} · {t.termId}
                  </span>
                  <span>{all.filter((x) => x.termId === t.termId).length} submissions · View term →</span>
                </button>
              ))}
              {!data.terms.length && <p>No active registrations.</p>}
            </section>
          )}
          <label className={s.search}>
            <Search size={20} strokeWidth={3} />
            <input
              type="search"
              aria-label="Search submissions or students"
              placeholder="Search submissions or students"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          {!admin && (
            <div className={pills ? s.pills : s.tabs}>
              {[false, true].map((r) => (
                <button
                  key={String(r)}
                  aria-pressed={r === reviewed}
                  onClick={() => navigate(undefined, "details", undefined, r)}
                >
                  {r ? "Reviewed" : pills ? "Needs review ·" : "Needs Review"}
                  {(!pills || !r) && <span> {selected.filter((x) => !!x.review === r).length}</span>}
                </button>
              ))}
            </div>
          )}
          <section className={s.queue}>
            <h2>
              {admin
                ? term
                  ? "Term submissions"
                  : "Batch submissions"
                : reviewed
                  ? "Reviewed"
                  : "Needs review"}
            </h2>
            {list.map((x) => (
              <article className={s.item} key={x.submissionId}>
                <Doc />
                <div className={s.grow}>
                  <strong>{x.taskTitle}</strong>
                  <p>
                    {x.studentName} · {x.batchCode} ·{" "}
                    {x.review
                      ? "Reviewed " + date(x.reviewedAt)
                      : (x.version > 1 ? "Resubmitted " : "Submitted ") + date(x.submittedAt)}{" "}
                    · v{x.version}
                  </p>
                </div>
                <span
                  className={
                    x.review ? s.green : x.draftReview ? s.yellow : x.version > 1 ? s.green : s.orange
                  }
                >
                  {status(x)}
                </span>
                <button className={link} onClick={() => open(x)}>
                  Open project <ArrowRight size={17} />
                </button>
              </article>
            ))}
            {!list.length && (
              <div className={s.empty}>
                <Doc />
                <strong>
                  {query
                    ? "No matching submissions"
                    : reviewed
                      ? "No reviewed submissions yet"
                      : admin
                        ? "No submissions yet"
                        : "No submissions awaiting review"}
                </strong>
                {reviewed && !query && <p>Submissions will appear here after you share feedback.</p>}
              </div>
            )}
          </section>
        </>
      )}
      {w && (
        <>
          {(page === "details" || page === "evaluate") && (
            <section className={card}>
              <small>Build task • &nbsp;V{w.version}</small>
              <h2>{w.taskTitle}</h2>
              <p style={{ marginTop: page === "evaluate" ? 16 : 8 }}>
                Submitted by {w.studentName} · {date(w.submittedAt)}
              </p>
              <div className={s.walk}>
                <small>Project walkthrough</small>
                {w.walkthroughTitle && <h2>{w.walkthroughTitle}</h2>}
                {w.note && <p>{w.note}</p>}
                {w.files.map((f) => (
                  <div key={f.id} className={s.file}>
                    <Doc />
                    <div className={s.grow}>
                      <strong>{f.name}</strong>
                      <p>
                        Student attachment · <FileMeta w={w} f={f} />
                      </p>
                    </div>
                    {f.url?.startsWith("https://") ? (
                      <a className={link} href={f.url} target="_blank" rel="noopener noreferrer">
                        Open link ↗
                      </a>
                    ) : (
                      <button
                        className={link}
                        onClick={() => {
                          navigate(w, "viewer", f);
                        }}
                      >
                        Open <ArrowRight size={17} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
          {page === "details" && (
            <section className={card}>
              <h2>Submission details</h2>
              <dl className={s.details}>
                <dt>Batch</dt>
                <dd>{w.batchCode}</dd>
                <dt>Version</dt>
                <dd>v{w.version}</dd>
                <dt>Status</dt>
                <dd>{status(w)}</dd>
              </dl>
              <strong>Learning goal</strong>
              <p>{w.goal}</p>
              {!w.files.some((f) => !f.url) && <div className={s.actions}>{evaluate}</div>}
            </section>
          )}
          {page === "viewer" && file && (
            <>
              <AttachmentViewer key={file.id} file={file} url={filePath(w, file)} />
              <div className={s.actions}>
                {evaluate || (
                  <button className={outline} onClick={() => go("details")}>
                    Submission details
                  </button>
                )}
              </div>
            </>
          )}
          {page === "evaluate" && (
            <section className={s.rubric}>
              <h2>Review rubric</h2>
              <p>Score each criterion out of 4.</p>
              {criteria.map((c, i) => (
                <div key={c} className={s.score}>
                  <span>{c}</span>
                  {[1, 2, 3, 4].map((n) => (
                    <button
                      key={n}
                      disabled={busy}
                      aria-label={c + " " + n}
                      aria-pressed={scores[i] === n}
                      onClick={() => update({ scores: scores.map((v, j) => (j === i ? n : v)) })}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              ))}
              <div className={s.total}>
                <p>Total score</p>
                <strong>{sum(scores)} / 12</strong>
              </div>
              <label>
                Feedback to student
                <textarea
                  disabled={busy}
                  value={feedback}
                  maxLength={3000}
                  onChange={(e) => update({ feedback: e.target.value })}
                />
              </label>
              <div className={s.actions}>
                <button disabled={busy} className={outline} onClick={() => save("draft")}>
                  Save draft
                </button>
                <button disabled={busy} className={s.primary} onClick={() => save("publish")}>
                  Submit feedback
                </button>
              </div>
            </section>
          )}
          {page === "history" && latest && (
            <div className={s.history}>
              <section className={card}>
                <h2>Submissions</h2>
                <p>Newest first. Open a version to read the file and your feedback.</p>
                {versions.map((v) => (
                  <article className={s.version} key={v.version}>
                    <strong>V{v.version}</strong>
                    <div className={s.grow}>
                      <strong>
                        Version {v.version} · Submitted {stamp(v.submittedAt)}
                      </strong>
                      <p>{v.changes || v.note}</p>
                      {v.files.map((f) => (
                        <div className={s.meta} key={f.id}>
                          <ClipboardList size={15} />
                          <span>
                            {f.name} · <FileMeta w={v} f={f} />
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className={s.state}>
                      <span className={v.review ? s.green : s.orange}>
                        {admin ? status(v) : historyButtonText(v)}
                      </span>
                      <button className={link} onClick={() => open(v)}>
                        Open <ArrowRight size={19} />
                      </button>
                    </div>
                  </article>
                ))}
              </section>
              <section className={card}>
                <h2>
                  {previous ? "What changed in" : "Submission"} V{latest.version}
                </h2>
                <ul>
                  {[
                    ...(latest.changes || latest.note).split(/\r?\n/),
                    ...latest.files
                      .filter((f) => !previous?.files.some((old) => old.name === f.name))
                      .map((f) => (previous ? "New attachment: " : "Attachment: ") + f.name),
                  ]
                    .filter(Boolean)
                    .map((line, i) => (
                      <li key={i}>
                        <CircleCheck size={16} />
                        {line}
                      </li>
                    ))}
                </ul>
                {previous?.review && (
                  <div className={s.prior}>
                    <strong>
                      {admin ? "Feedback" : "Your feedback"} on V{previous.version}
                      <span>{sum(previous.review.scores || [])} / 12</span>
                    </strong>
                    <p>{previous.review.feedback}</p>
                  </div>
                )}
                <button
                  className={s.primary}
                  onClick={() => {
                    navigate(latest, !admin && !latest.review ? "evaluate" : "details");
                  }}
                >
                  {admin || latest.review ? "Open" : "Review"} V{latest.version}
                  <ArrowRight size={19} />
                </button>
              </section>
            </div>
          )}
          {w.review && (page === "sent" || page === "details") && (
            <>
              <section className={s.sent}>
                <div className={s.success}>
                  <span>
                    <Check size={30} strokeWidth={3} />
                  </span>
                  <div>
                    <h2>Feedback sent to {first}</h2>
                    <p>
                      {w.taskTitle} · {w.batchCode}
                    </p>
                  </div>
                </div>
                <dl className={s.details}>
                  <dt>Rubric score</dt>
                  <dd>{sum(w.review.scores || [])} / 12</dd>
                  {page === "details" &&
                    w.review.scores?.map((n, i) => (
                      <Fragment key={i}>
                        <dt>{criteria[i]}</dt>
                        <dd>{n} / 4</dd>
                      </Fragment>
                    ))}
                  <dt>Reviewed by</dt>
                  <dd>{w.review.tutorName}</dd>
                  <dt>Submitted</dt>
                  <dd>{date(w.reviewedAt, true)}</dd>
                </dl>
                <div className={s.actions}>
                  {historyButton}
                  <button className={s.primary} onClick={() => open()}>
                    Back to projects
                  </button>
                </div>
              </section>
              <section className={s.shared}>
                <h2>Feedback shared</h2>
                <p>{w.review.feedback}</p>
              </section>
            </>
          )}
        </>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
