"use client";
import { useEffect, useState } from "react";

type Entry = { id: string; originalFileName: string; courseId: string; batchId?: string; weekNumber: number; status: string };
const endpoint = "/api/admin/recordings";

export default function RecordingReview() {
  const [rows, setRows] = useState<Entry[]>([]);
  const [message, setMessage] = useState("Loading recordings…");
  const [busy, setBusy] = useState(false);
  async function refresh() {
    try {
      const res = await fetch(endpoint, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setRows(data.recordings);
      setMessage(data.recordings.length ? "" : "No recordings awaiting review.");
    } catch (err) { setMessage(err instanceof Error ? err.message : "Could not load recordings."); }
  }
  useEffect(() => { void refresh(); }, []);
  async function decide(id: string, decision: string) {
    setBusy(true);
    try {
      const res = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, decision }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      await refresh();
      setMessage(data.status === "READY" ? "Recording approved and stored in Azure." : "Recording rejected.");
    } catch (err) { setMessage(err instanceof Error ? err.message : "Review failed."); }
    finally { setBusy(false); }
  }
  return <main className="mx-auto max-w-3xl space-y-5 p-8">
    <h1 className="text-3xl font-bold">Recording approvals</h1>
    <button onClick={refresh} disabled={busy}>Refresh queue</button>
    <p role="status">{message}</p>
    {rows.map(row => <article key={row.id} className="space-y-3 rounded-xl border bg-white p-5">
      <h2 className="font-semibold">{row.originalFileName}</h2>
      <p>{row.courseId} · Week {row.weekNumber} · {row.batchId || "Course-wide"}</p>
      <video controls preload="none" className="w-full" src={endpoint + "?preview=" + encodeURIComponent(row.id)} />
      <div className="flex gap-5"><button disabled={busy} onClick={() => decide(row.id, "approve")}>
        {row.status === "APPROVED" ? "Retry Azure transfer" : "Approve and upload"}</button>
        {row.status === "PENDING_REVIEW" && <button disabled={busy} onClick={() => decide(row.id, "reject")}>Reject</button>}</div>
    </article>)}
  </main>;
}
