"use client";
import { useEffect, useState } from "react";

type Entry = { id: string; originalFileName: string; courseId: string; batchId?: string; weekNumber: number; status: string };
type Notice = { id: string; tutorName: string; courseTitle: string; batchId?: string; title: string; videoUrl: string; publishedAt: string };
const endpoint = "/api/admin/recordings";

export default function PublishedRecordings() {
  const [rows, setRows] = useState<Entry[]>([]);
  const [message, setMessage] = useState("Loading recordings…");
  const [notifications, setNotifications] = useState<Notice[]>([]);
  const [unpublishing, setUnpublishing] = useState<string>();
  async function unpublish(id: string) {
    setUnpublishing(id);
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "unpublish", id }) });
      if (!response.ok) throw new Error((await response.json()).error || "Could not unpublish the recording.");
      await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not unpublish the recording."); }
    finally { setUnpublishing(undefined); }
  }
  async function refresh() {
    try {
      const res = await fetch(endpoint, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setRows(data.recordings);
      setNotifications(data.notifications ?? []);
      setMessage(data.recordings.length ? "" : "No published recordings.");
    } catch (err) { setMessage(err instanceof Error ? err.message : "Could not load recordings."); }
  }
  useEffect(() => {
    let pending = false;
    async function poll() {
      if (document.hidden || !navigator.onLine || pending) return;
      pending = true;
      try { await refresh(); } finally { pending = false; }
    }
    void poll();
    const timer = setInterval(poll, 10_000);
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("online", poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
      window.removeEventListener("online", poll);
    };
  }, []);
  return <main className="mx-auto max-w-3xl space-y-5 p-8">
    <a className="text-sm font-semibold underline" href="/admin/schools">School approvals</a>
    <a href="/admin/calendar" className="ml-4 font-semibold underline">Host classes and upload recordings</a>
    <h1 className="text-3xl font-bold">Published recordings</h1>
    <button onClick={refresh}>Refresh recordings</button>
    <p role="status">{message}</p>
    {notifications.length > 0 && <section aria-label="Recording notifications" className="space-y-3" aria-live="polite">
      <h2 className="text-xl font-semibold">Recording notifications</h2>
      {notifications.map(notice => <article key={notice.id} className="rounded-xl border bg-white p-4">
        <p><strong>{notice.title}</strong> published for {notice.courseTitle} · {notice.tutorName}</p>
        <p className="text-sm text-stone-600">{notice.batchId || "Course-wide"} · {new Date(notice.publishedAt).toLocaleString()}</p>
        <a className="text-sm font-semibold underline" href={notice.videoUrl}>Play recording</a>
      </article>)}
    </section>}
    {rows.map(row => <article key={row.id} className="space-y-3 rounded-xl border bg-white p-5">
      <h2 className="font-semibold">{row.originalFileName}</h2>
      <p>{row.courseId} · Week {row.weekNumber} · {row.batchId || "Course-wide"}</p>
      <button type="button" disabled={Boolean(unpublishing)} className="text-sm font-semibold underline"
        onClick={() => void unpublish(row.id)}>{unpublishing === row.id ? "Unpublishing…" : "Unpublish recording"}</button>
      <video controls preload="none" className="w-full" src={"/api/learning/videos/blob/" + encodeURIComponent(row.id)} />
    </article>)}
  </main>;
}
