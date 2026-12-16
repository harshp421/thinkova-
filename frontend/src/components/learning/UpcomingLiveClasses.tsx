"use client";

import { useEffect, useState } from "react";

const endpoint = "/api/learning/class-sessions";

export function UpcomingLiveClasses({ studentId }: { studentId: string }) {
  const [classes, setClasses] = useState<{ id: string; title: string; startsAt: string; timezone: string; provider: string }[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [joining, setJoining] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint + "?studentId=" + encodeURIComponent(studentId), { signal: controller.signal })
      .then(async res => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        if (!controller.signal.aborted) setClasses(data.classes);
      }).catch(err => { if (!controller.signal.aborted) setError(err.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [studentId]);

  async function join(classId: string) {
    const tab = window.open("about:blank", "_blank");
    if (!tab) { setError("Allow pop-ups to open the meeting."); return; }
    tab.opener = null;
    setJoining(true);
    setError("");
    try {
      const res = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ studentId, classId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      tab.location.replace(data.joinUrl);
    } catch (err) {
      tab.close();
      setError(err instanceof Error ? err.message : "Unable to open the meeting.");
    } finally { setJoining(false); }
  }

  return <section className="rounded-3xl bg-[#0e1015] p-6 text-white sm:p-8">
    <h2 className="text-xl font-semibold">Upcoming live classes</h2>
    {error && <p role="alert" className="mt-3 text-orange-200">{error}</p>}
    {loading ? <p role="status" className="mt-4">Loading classes…</p> :
      !classes.length && !error ? <p className="mt-4">No upcoming classes for this student.</p> :
      <ul className="mt-4 divide-y divide-white/15">
        {classes.map(item => <li key={item.id} className="flex flex-wrap items-center justify-between gap-4 py-4">
          <div><h3 className="font-semibold">{item.title}</h3>
            <p className="text-sm text-white/70">{new Date(item.startsAt).toLocaleString(undefined, { timeZone: item.timezone })} · {item.timezone} · {item.provider}</p></div>
          <button type="button" disabled={joining} onClick={() => void join(item.id)}
            className="rounded-full bg-orange-700 px-4 py-2 text-sm font-semibold disabled:opacity-50">Join class</button>
        </li>)}
      </ul>}
    {classes.length > 0 && <p className="mt-4 text-xs text-white/70">Joining opens 10 minutes before the scheduled start.</p>}
  </section>;
}
