"use client";

import { useEffect, useState } from "react";
import { improvementFeedback, positiveFeedback, type FeedbackOpportunity } from "@shared/lib/class-feedback";

export function ClassFeedback({ studentId }: { studentId: string }) {
  const [items, setItems] = useState<FeedbackOpportunity[]>([]);
  const [selected, select] = useState<FeedbackOpportunity>();
  const [rating, setRating] = useState(0);
  const [positive, setPositive] = useState<string[]>([]);
  const [improvements, setImprovements] = useState<string[]>([]);
  const [comment, setComment] = useState("");
  const [recommend, setRecommend] = useState<boolean>();
  const [shareName, setShareName] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (location.hash === "#class-feedback") document.getElementById("class-feedback")?.scrollIntoView({ block: "start" });
    const controller = new AbortController();
    let pending = false;
    const load = async () => {
      if (pending) return;
      pending = true;
      try {
        const res = await fetch("/api/learning/feedback?" + new URLSearchParams({ studentId }), { signal: controller.signal, cache: "no-store" });
        const data = await res.json();
        if (!res.ok) throw Error(data.error);
        if (!controller.signal.aborted) { setItems(data); setError(""); }
      } catch (err) {
        if (!controller.signal.aborted) setError((err as Error).message || "Feedback unavailable.");
      } finally { pending = false; }
    };
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 60000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [studentId]);
  function open(item: FeedbackOpportunity) {
    select(item); setRating(0); setPositive([]); setImprovements([]); setComment(""); setRecommend(undefined);
    setShareName(false); setError(""); setNotice("");
  }
  async function submit() {
    if (!selected || !rating || recommend === undefined || busy) return;
    setBusy(true); setError("");
    try {
      const res = await fetch("/api/learning/feedback", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId, classId: selected.id, rating, positive, improvements, comment, recommend, shareName }) });
      const data = await res.json();
      if (!res.ok) throw Error(data.error);
      setItems(previous => previous.map(item => item.id === selected.id ? { ...item, submitted: true } : item));
      select(undefined); setNotice("Thank you. Your feedback has been submitted.");
    } catch (err) { setError((err as Error).message || "Could not submit feedback."); }
    finally { setBusy(false); }
  }
  function options(values: readonly string[], chosen: string[], update: (items: string[]) => void) {
    return <div className="flex flex-wrap gap-2">{values.map(value => <button type="button" key={value} aria-pressed={chosen.includes(value)}
      onClick={() => update(chosen.includes(value) ? chosen.filter(item => item !== value) : [...chosen, value])}
      className={"rounded-full border border-stone-300 px-3 py-2 " + (chosen.includes(value) ? "bg-black text-white" : "")}>{value}</button>)}</div>;
  }
  return <section id="class-feedback" className="rounded-3xl border border-stone-200 bg-white p-6">
    <h2 className="text-xl font-semibold">Class feedback</h2>
    <p className="mt-1 text-sm text-stone-600">Tell us how your attended classes went. You can respond once per class.</p>
    {error && <p role="alert" className="mt-2 text-red-700">{error}</p>}
    {notice && <p role="status" className="mt-2 text-green-700">{notice}</p>}
    {!items.length && <p className="mt-3 text-sm">Feedback will be available after an attended class is completed.</p>}
    <ul className="mt-3 divide-y divide-stone-200">{items.map(item => <li key={item.id} className="flex items-center justify-between gap-3 py-3">
      <div><strong>{item.title}</strong><p className="text-sm text-stone-600">{new Date(item.startsAt).toLocaleDateString("en-IN")}</p></div>
      {item.submitted ? <span className="text-sm text-green-800">Submitted</span> :
        <button className="rounded-full bg-orange-600 px-4 py-2 text-white" onClick={() => open(item)}>Rate class</button>}
    </li>)}</ul>
    {selected && <dialog ref={node => { if (node && !node.open) node.showModal(); }} onCancel={event => { event.preventDefault(); if (!busy) select(undefined); }}
      aria-label="Rate class" className="m-auto max-h-[90vh] w-[min(520px,94vw)] overflow-auto rounded-3xl bg-white p-6 shadow-xl backdrop:bg-black/50">
      <h2 className="text-2xl font-semibold">How was your class?</h2>
      <p className="text-stone-600">{selected.title}</p>
      <form className="mt-4 grid gap-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <fieldset><legend>Rating <span className="text-orange-600">*</span></legend><div className="flex gap-2">{[1,2,3,4,5].map(value =>
          <button type="button" key={value} aria-label={value + " out of 5"} aria-pressed={rating === value}
            className={"text-3xl " + (rating >= value ? "text-orange-600" : "text-stone-300")} onClick={() => setRating(value)}>★</button>)}</div></fieldset>
        <fieldset><legend className="mb-2">What went well?</legend>{options(positiveFeedback, positive, setPositive)}</fieldset>
        <fieldset><legend className="mb-2">What could be better?</legend>{options(improvementFeedback, improvements, setImprovements)}</fieldset>
        <label>Comment (optional)<textarea className="mt-1 block w-full rounded-xl border border-stone-300 p-3" maxLength={1500} value={comment} onChange={event => setComment(event.target.value)} /></label>
        <fieldset><legend>Would you recommend this class? <span className="text-orange-600">*</span></legend><div className="flex gap-4">{[true,false].map(value =>
          <label key={String(value)}><input type="radio" name="recommend" checked={recommend === value} onChange={() => setRecommend(value)} /> {value ? "Yes" : "No"}</label>)}</div></fieldset>
        <label><input type="checkbox" checked={shareName} onChange={event => setShareName(event.target.checked)} /> Share my name with the tutor</label>
        <p className="text-xs text-stone-600">The admin team can see your identity. Your tutor sees anonymous feedback unless you share your name.</p>
        {error && <p role="alert" className="text-red-700">{error}</p>}
        <div className="flex justify-end gap-3"><button type="button" disabled={busy} onClick={() => select(undefined)}>Cancel</button>
          <button disabled={busy || !rating || recommend === undefined} className="rounded-full bg-orange-600 px-4 py-2 text-white disabled:opacity-50">Submit feedback</button></div>
      </form>
    </dialog>}
  </section>;
}
