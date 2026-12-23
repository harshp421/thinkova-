"use client";

import { useEffect, useState } from "react";
import type { TutorCaptureSummary, TutorClassSession } from "@shared/lib/class-session-schema";

const deliveryLabels = { queued: "Queued", retrying: "Awaiting acknowledgment", delivered: "Delivered" };

function ClassHistory({ classId }: { classId: string }) {
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [rows, setRows] = useState<TutorCaptureSummary[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError("");
      try {
        const res = await fetch(`/api/tutor/class-sessions/${encodeURIComponent(classId)}/capture?offset=${offset}`, {
          cache: "no-store", signal: controller.signal,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Recording history is unavailable.");
        if (!controller.signal.aborted) { setRows(data.recordings); setMore(data.hasMore); }
      } catch (err) {
        if (!controller.signal.aborted) { setRows([]); setMore(false); setError(err instanceof Error ? err.message : "Could not load recordings."); }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [classId, offset, refresh]);
  return <div className="space-y-4">
    <div className="flex items-center justify-between gap-3">
      <h3 className="font-semibold">Recording completions</h3>
      <button type="button" disabled={loading} onClick={() => setRefresh(n => n + 1)} className="text-sm underline">Refresh events</button>
    </div>
    {loading ? <p role="status">Loading events…</p> : error ? <p role="alert">{error}</p> : rows.length === 0 ?
      <p className="rounded-xl bg-stone-50 p-5 text-sm">No completed recordings for this class yet.</p> :
      <ul className="divide-y divide-stone-200">{rows.map(row => <li key={row.eventId} className="flex flex-wrap items-center justify-between gap-3 py-4">
        <div><p className="font-medium">{new Date(row.createdAt).toLocaleString()}</p>
          <p className="text-sm text-stone-600">{row.mimeType.slice(6).toUpperCase()} · {Math.floor(row.durationSeconds / 60)}m {row.durationSeconds % 60}s · {(row.sizeBytes / 1048576).toFixed(1)} MiB</p></div>
        <span className="rounded-md bg-stone-100 px-3 py-1 text-xs font-medium">Webhook · {deliveryLabels[row.delivery]}</span>
      </li>)}</ul>}
    {(more || offset > 0) && <nav aria-label="Recording pages" className="flex gap-4 text-sm underline">
      <button disabled={loading || !offset} onClick={() => setOffset(n => n - 20)}>Previous events</button>
      <button disabled={loading || !more} onClick={() => setOffset(n => n + 20)}>Next events</button>
    </nav>}
  </div>;
}

export function RecordingHistory({ classes }: { classes: TutorClassSession[] }) {
  const [selected, setSelected] = useState("");
  const current = classes.find(item => item.id === selected) ?? classes[0];
  if (!current) return null;
  return <div className="space-y-5">
    <label className="block text-sm font-medium">Class session
      <select value={current.id} onChange={e => setSelected(e.target.value)} className="mt-1 block max-w-full rounded-lg border border-stone-300 bg-white p-2">
        {classes.map(item => <option key={item.id} value={item.id}>{item.title} · {new Date(item.startsAt).toLocaleDateString()} · {item.batchId}</option>)}
      </select>
    </label>
    <ClassHistory key={current.id} classId={current.id} />
  </div>;
}
