"use client";

import { useAdminFormat } from "../AdminPreferences";

import { useEffect, useState } from "react";
import { Check, Download, Search, X } from "lucide-react";
import { feedbackStatus, positiveFeedback, improvementFeedback, type FeedbackResponse } from "@shared/lib/class-feedback";
import { AdminDashboard } from "../AdminDashboard";
import s from "./feedback.module.css";

type Directory = {
  rows: FeedbackResponse[]; total: number; all: number; needsAttention: number; reviewedCount: number;
  metrics: { average: number; count: number; recommended: number } | null;
  courses: { _id: string; name: string }[]; tutors: { _id: string; name: string }[];
};
const endpoint = "/api/admin/feedback";
function Stars({ rating, detail = false }: { rating: number; detail?: boolean }) {
  return <span className={s.rating}><span className={s.stars} aria-hidden="true">{[1,2,3,4,5].map(n =>
    <span key={n} data-filled={rating >= n}>★</span>)}</span><strong>{detail ? rating + " out of 5" : rating.toFixed(1)}</strong></span>;
}
function FeedbackDrawer({ row, close, update }: { row: FeedbackResponse; close: () => void; update: () => void }) {
  const { date: formatDate } = useAdminFormat();
  const dateTime = (value: string) => formatDate(value, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const [message, setMessage] = useState("");
  const [composing, compose] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function save(action: "review" | "message") {
    setBusy(true); setError("");
    try {
      const res = await fetch(endpoint, { method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: row.id, action, ...(action === "message" && { text: message }) }) });
      const result = await res.json();
      if (!res.ok) throw Error(result.error);
      if (action === "review") { update(); close(); }
      else { compose(false); setMessage(""); setNotice("Message added to the tutor’s Feedback dashboard."); update(); }
    } catch (err) { setError((err as Error).message || "Unable to save."); }
    finally { setBusy(false); }
  }
  function tags(values: readonly string[], chosen: string[]) {
    return <div className={s.tags}>{values.map(value => <span key={value} data-selected={chosen.includes(value)}>
      {chosen.includes(value) && <Check size={14} />}{value}</span>)}</div>;
  }
  return <dialog className={s.drawer} aria-label="Class feedback" ref={node => { if (node && !node.open) node.showModal(); }}
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <div className={s.drawerHeading}><h2>Class feedback</h2><button aria-label="Close feedback" disabled={busy} onClick={close}><X /></button></div>
    <p className={s.muted}>{row.learner} · Grade {row.grade} · {row.course}</p>
    <dl className={s.details}>{[
      ["Class", "Level " + row.weekNumber + " · " + row.title], ["Tutor", row.tutor], ["Batch", row.batch],
      ["Attended", dateTime(row.startsAt) + " · " + Math.round((Date.parse(row.endsAt) - Date.parse(row.startsAt)) / 60000) + " min"],
      ["Sent", dateTime(row.createdAt)],
    ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <section><h3>Rating</h3><Stars rating={row.rating} detail /></section>
    <section><h3>What went well</h3>{tags(positiveFeedback, row.positive)}</section>
    <section><h3>What could be better</h3>{tags(improvementFeedback, row.improvements)}</section>
    <section><h3>Comment</h3><p className={s.comment}>{row.comment || "No comment provided."}</p></section>
    <p className={s.muted}>Would recommend: {row.recommend ? "Yes" : "No"}</p>
    <p className={s.privacy}>{row.shareName ? "The learner chose to share their name with the tutor." : "The learner chose to remain anonymous to the tutor."}</p>
    {!!row.messages?.length && <section><h3>Messages to tutor</h3>{row.messages.map((item, i) =>
      <p className={s.comment} key={i}>{item.text}<small>{dateTime(item.at)}</small></p>)}</section>}
    {composing && <form onSubmit={event => { event.preventDefault(); void save("message"); }}>
      <label>Message to tutor<textarea maxLength={1500} required value={message} onChange={event => setMessage(event.target.value)} /></label>
      <p className={s.muted}>Keep the learner anonymous if they chose privacy.</p>
      <div className={s.actions}><button type="button" disabled={busy} onClick={() => compose(false)}>Cancel</button>
        <button className={s.primary} disabled={busy || !message.trim()}>Send message</button></div>
    </form>}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    <div className={s.drawerFooter}><button disabled={busy} onClick={() => compose(true)}>Message tutor</button>
      <button className={s.primary} disabled={busy || !!row.reviewedAt} onClick={() => void save("review")}>{row.reviewedAt ? "Reviewed" : "Mark as reviewed"}</button></div>
  </dialog>;
}
export default function FeedbackPage() {
  const { date: formatDate } = useAdminFormat();
  const date = (value: string) => formatDate(value, { day: "numeric", month: "short" });
  const [data, setData] = useState<Directory>();
  const [q, setQuery] = useState("");
  const [course, setCourse] = useState("");
  const [tutor, setTutor] = useState("");
  const [rating, setRating] = useState("");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [selected, select] = useState<FeedbackResponse>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const query = new URLSearchParams({ q, course, tutor, rating, status, page: String(page) }).toString();
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const res = await fetch(endpoint + "?" + query, { signal: controller.signal, cache: "no-store" });
        const result = await res.json();
        if (!res.ok) throw Error(result.error);
        if (!controller.signal.aborted) {
          setData(result); setError("");
          select(previous => previous && (result.rows.find((row: FeedbackResponse) => row.id === previous.id) || previous));
        }
      } catch (err) { if (!controller.signal.aborted) setError((err as Error).message || "Feedback unavailable."); }
    }
    const debounce = setTimeout(() => void load(), 180);
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 30000);
    return () => { controller.abort(); clearTimeout(debounce); clearInterval(timer); };
  }, [query, refresh]);
  const change = (setter: (value: string) => void, value: string) => { setter(value); setPage(1); };
  const refreshList = () => setRefresh(value => value + 1);
  const metrics = data?.metrics;
  return <AdminDashboard activePath="/admin/feedback" module={<main id="main" className={s.page}>
    <header className={s.heading}><div><div className={s.crumb}>Feedback / <strong>All responses</strong></div><h1>Feedback</h1>
      <p className={s.muted}>See how learners rate classes and tutors, and follow up on low ratings.</p></div>
      <a className={s.button} href={endpoint + "?" + query + "&export=csv"}><Download size={18} /> Export CSV</a></header>
    <div className={s.stats}>{[
      [metrics ? metrics.average.toFixed(1) : "—", "Average class rating"],
      [metrics?.count ?? 0, "Responses this month"],
      [metrics?.count ? Math.round(metrics.recommended * 100 / metrics.count) + "%" : "—", "Would recommend"],
      [data?.needsAttention ?? 0, "Need attention (3 stars or less)"],
    ].map(([value, label]) => <section key={label}><strong>{value}</strong><small>{label}</small></section>)}</div>
    <section className={s.card}>
      <div className={s.filters}><label className={s.search}><Search size={18} /><input value={q} maxLength={150} aria-label="Search feedback" placeholder="Search by learner, class or comment" onChange={e => change(setQuery, e.target.value)} /></label>
        <select aria-label="Course" value={course} onChange={e => change(setCourse, e.target.value)}><option value="">Course</option>{data?.courses.map(item => <option key={item._id} value={item._id}>{item.name}</option>)}</select>
        <select aria-label="Tutor" value={tutor} onChange={e => change(setTutor, e.target.value)}><option value="">Tutor</option>{data?.tutors.map(item => <option key={item._id} value={item._id}>{item.name}</option>)}</select>
        <select aria-label="Rating" value={rating} onChange={e => change(setRating,e.target.value)}><option value="">Rating</option>{[5,4,3,2,1].map(n => <option key={n} value={n}>{n === 1 ? "1 star" : n + " stars"}</option>)}</select>
      </div>
      <nav className={s.tabs} aria-label="Feedback status">{[["all","All",data?.all],["attention","Needs attention",data?.needsAttention],["reviewed","Reviewed",data?.reviewedCount]].map(([value,label,count]) =>
        <button key={value} aria-pressed={status === value} onClick={() => change(setStatus, String(value))}>{label} <span>{count ?? 0}</span></button>)}</nav>
      {error && <p role="alert">{error} <button onClick={refreshList}>Retry</button></p>}
      <div className={s.tableWrap}><table><thead><tr>{["Learner","Class","Tutor","Rating","Comment","Status","Action"].map(label => <th key={label}>{label === "Action" ? <span className="sr-only">Action</span> : label}</th>)}</tr></thead>
        <tbody>{data?.rows.map(row => <tr key={row.id}>
          <td data-label="Learner"><div className={s.learner}><span>{row.learner[0]?.toUpperCase()}</span><div><strong>{row.learner}</strong><small>Grade {row.grade} · {date(row.createdAt)}</small></div></div></td>
          <td data-label="Class"><strong className={s.ellipsis}>Level {row.weekNumber} · {row.title}</strong><small className={s.ellipsis}>{row.course}</small></td>
          <td data-label="Tutor">{row.tutor}</td><td data-label="Rating"><Stars rating={row.rating} /></td><td data-label="Comment" className={s.ellipsis}>{row.comment || "—"}</td>
          <td data-label="Status"><span className={s.badge} data-status={feedbackStatus(row)}>{feedbackStatus(row)}</span></td>
          <td data-label="Action"><button className={s.link} onClick={() => select(row)}>View →</button></td>
        </tr>)}</tbody></table></div>
      {!data && !error && <p role="status">Loading feedback…</p>}
      {data && !data.rows.length && <p className={s.empty}>No responses match these filters.</p>}
      <div className={s.footer}><p className={s.muted}>{data?.total ? "Showing " + ((page - 1) * 7 + 1) + "–" + Math.min(page * 7, data.total) + " of " + data.total + " responses" : "Showing 0 responses"}</p>
        <div className={s.actions}><button disabled={page === 1} onClick={() => setPage(p => p - 1)}>Previous</button><button className={s.primary} disabled={!data || page * 7 >= data.total} onClick={() => setPage(p => p + 1)}>Next</button></div></div>
    </section>
    {selected && <FeedbackDrawer key={selected.id} row={selected} close={() => select(undefined)} update={refreshList} />}
  </main>} />;
}
