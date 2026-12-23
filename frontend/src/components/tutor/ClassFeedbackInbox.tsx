"use client";

import { useEffect, useState } from "react";
import type { FeedbackAnswer } from "@shared/lib/class-feedback";

type ResponseRow = Pick<FeedbackAnswer, "rating" | "positive" | "improvements" | "comment" | "recommend"> & {
  title: string; course: string; learner: string; createdAt: string; messages: { text: string; at: string }[];
};
export function ClassFeedbackInbox() {
  const [rows, setRows] = useState<ResponseRow[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const res = await fetch("/api/tutor/feedback", { signal: controller.signal, cache: "no-store" });
        const data = await res.json();
        if (!res.ok) throw Error(data.error);
        if (!controller.signal.aborted) { setRows(data); setError(""); }
      } catch (err) { if (!controller.signal.aborted) setError((err as Error).message || "Unable to load feedback."); }
    }
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 30000);
    return () => { controller.abort(); clearInterval(timer); };
  }, []);
  return <section className="rounded-3xl bg-white p-6">
    <h2 className="text-2xl font-semibold">Class feedback</h2>
    <p className="text-sm text-stone-600">Learner responses and follow-up messages from the admin team.</p>
    {error && <p role="alert">{error}</p>}
    {!rows && !error && <p>Loading feedback…</p>}
    {rows?.length === 0 && <p className="mt-4">No feedback received yet.</p>}
    {rows?.map((row, i) => <article className="mt-4 rounded-xl border border-stone-200 p-4" key={i}>
      <div className="flex flex-wrap justify-between gap-4"><div><h3 className="font-semibold">{row.title}</h3>
        <p className="text-sm text-stone-600">{row.course} · {row.learner} · {new Date(row.createdAt).toLocaleDateString("en-IN")}</p></div>
        <span className="font-semibold text-orange-700" aria-label={row.rating + " out of 5"}>{"★".repeat(row.rating)}{"☆".repeat(5-row.rating)} {row.rating}/5</span></div>
      {!!row.positive.length && <p className="mt-3">Went well: {row.positive.join(", ")}</p>}
      {!!row.improvements.length && <p>Could improve: {row.improvements.join(", ")}</p>}
      {row.comment && <p className="mt-2">{row.comment}</p>}
      {row.messages.map((message,j) => <div className="mt-3 rounded-xl bg-stone-100 p-3" key={j}><strong>Message from Admin</strong><p>{message.text}</p></div>)}
    </article>)}
  </section>;
}
