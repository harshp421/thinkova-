"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { thread, type TutorQuestion } from "@shared/lib/doubts";
import type { Doubts } from "./useDoubts";
import s from "./Doubts.module.css";
const learnerReply = (message: string) => message.replace(/\bintellgence\b/gi, (word, offset: number) =>
  !offset || /[.!?]\s*$/.test(message.slice(0, offset)) ? "Intelligence" : "intelligence",
);
export const stamp = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
export function Messages({ q, student = false }: { q: TutorQuestion; student?: boolean }) {
  return (
    <div className={s.chat}>
      {thread(q).map((m, i) => {
        const own = m.role === (student ? "student" : "tutor");
        return (
          <article className={own ? s.mine : s.theirs} key={i}>
            <div className={s.author}>
              <span className={s.avatar}>{m.name?.[0]}</span>
              <div>
                <strong>{own ? "You" : m.name}</strong>
                <small>
                  {stamp(m.at)}
                  {!i && " · " + (q.batchCode || q.batchId)}
                </small>
              </div>
            </div>
            <p>{student && m.role === "tutor" ? learnerReply(m.message) : m.message}</p>
          </article>
        );
      })}
    </div>
  );
}
function StudentThread({ q, store }: { q: TutorQuestion; store: Doubts }) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  async function submit(action: "followup" | "resolve") {
    setError("");
    try {
      if (await store.act(q, action, action === "followup" ? draft : undefined)) setDraft("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Please try again.");
    }
  }
  return (
    <details
      className={s.student}
      open={
        typeof window !== "undefined" && new URLSearchParams(window.location.search).get("question") === q.id
      }
    >
      <summary>
        {q.subject || q.questionText}
        <span className={q.status === "answered" ? s.green : s.orange}>
          {q.status === "submitted" ? "Waiting for tutor" : q.status === "waiting" ? "Your turn" : "Resolved"}
        </span>
      </summary>
      <small>{[q.batchCode, q.lessonTitle].filter(Boolean).join(" · ")}</small>
      <Messages q={q} student />
      {q.status !== "submitted" && (
        <>
          <textarea
            aria-label="Follow-up question"
            placeholder="Ask a follow-up"
            maxLength={2000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className={s.actions}>
            {q.status === "waiting" && (
              <button disabled={store.busy} onClick={() => submit("resolve")}>
                Mark resolved
              </button>
            )}
            <button
              className={s.primary}
              disabled={store.busy || !draft.trim()}
              onClick={() => submit("followup")}
            >
              Send follow-up
            </button>
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
export function StudentDoubts({ store }: { store: Doubts }) {
  return (
    <div className={s.root}>
      {store.error && <p role="alert">{store.error}</p>}
      {store.loading
        ? "Loading questions…"
        : !store.items.length && !store.error
          ? "No questions yet."
          : null}
      {store.items.map((q) => (
        <StudentThread key={q.id} q={q} store={store} />
      ))}
    </div>
  );
}

export function DoubtShortcut({ studentId }: { studentId: string }) {
  const [latest, setLatest] =
    useState<Pick<TutorQuestion, "id" | "subject" | "questionText" | "status" | "tutorReply">>();
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    async function refresh() {
      if (document.hidden || pending) return;
      pending = true;
      try {
        const response = await fetch(
          "/api/learning/tutor-question?summary=true&studentId=" + encodeURIComponent(studentId),
          { cache: "no-store", signal: controller.signal },
        );
        const data = response.ok ? await response.json() : undefined;
        if (!controller.signal.aborted) setLatest(data?.latest);
      } catch {
        if (!controller.signal.aborted) setLatest(undefined);
      } finally {
        pending = false;
      }
    }
    void refresh();
    const timer = setInterval(refresh, 20000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [studentId]);
  return (
    <Link
      href={
        "/learning/" +
        encodeURIComponent(studentId) +
        "?tab=doubts" +
        (latest ? "&question=" + encodeURIComponent(latest.id) : "")
      }
      className="mt-6 flex items-center justify-between gap-4 rounded-3xl border border-[#e4e1d9] bg-white p-5 text-sm"
    >
      <div className="min-w-0">
        <strong>
          My doubts{" "}
          {latest &&
            (latest.status === "submitted"
              ? "· Waiting for tutor"
              : latest.status === "waiting"
                ? "· Your turn"
                : "· Resolved")}
        </strong>
        <p className="truncate text-stone-600">
          {latest
            ? latest.status === "submitted"
              ? latest.subject || latest.questionText
              : latest.tutorReply ? learnerReply(latest.tutorReply.message) : latest.subject || latest.questionText
            : "Ask a question or review tutor replies"}
        </p>
      </div>
      <span className="inline-flex min-h-10 shrink-0 items-center justify-center rounded-full bg-[#FF6026] px-4 text-sm font-semibold text-white transition hover:bg-[#E8531C]">View <span aria-hidden="true" className="ml-1">→</span></span>
    </Link>
  );
}
