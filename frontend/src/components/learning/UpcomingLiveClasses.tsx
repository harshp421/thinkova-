"use client";
import {AdaptiveVideo} from "./AdaptiveVideo";
import { ClassFeedback } from "./ClassFeedback";

import { useEffect, useState } from "react";

const endpoint = "/api/learning/class-sessions";
type LearnerClass = {
  id: string; status: string; title: string; startsAt: string; endsAt: string; timezone: string; provider?: string;
};

export function UpcomingLiveClasses({ studentId }: { studentId: string }) {
  const [classes, setClasses] = useState<LearnerClass[]>([]);
  const [completedClasses, setCompletedClasses] = useState<LearnerClass[]>([]);
  const [replays, setReplays] = useState<
    Array<{ _id: string; title: string; courseTitle: string; weekNumber: number; videoUrl: string }>
  >([]);
  const [playing, setPlaying] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [joining, setJoining] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    let lastFull = 0;
    const load = () => {
      if (pending || document.hidden || !navigator.onLine) return;
      pending = true;
      const recordingsOnly = Date.now() - lastFull < 15000;
      return fetch(endpoint + "?studentId=" + encodeURIComponent(studentId) + (recordingsOnly ? "&recordings=1" : ""), { signal: controller.signal, cache: "no-store" })
        .then(async (res) => {
          const data = await res.json();
          if (!res.ok) throw new Error(data.error);
          if (!controller.signal.aborted) {
            if (!recordingsOnly) {
              lastFull = Date.now();
              setClasses(data.classes);
              setCompletedClasses(data.completedClasses ?? []);
            }
            setReplays(data.replays ?? []);
            setError("");
          }
        })
        .catch((err) => {
          if (!controller.signal.aborted) setError(err.message);
        })
        .finally(() => {
          pending = false;
          if (!controller.signal.aborted) setLoading(false);
        });
    };
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 5000);
    document.addEventListener("visibilitychange", load);
    window.addEventListener("online", load);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
      window.removeEventListener("online", load);
    };
  }, [studentId]);

  async function join(classId: string) {
    const tab = window.open("about:blank", "_blank");
    if (!tab) {
      setError("Allow pop-ups to open the meeting.");
      return;
    }
    tab.opener = null;
    setJoining(true);
    setError("");
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId, classId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      tab.location.replace(data.joinUrl);
    } catch (err) {
      tab.close();
      setError(err instanceof Error ? err.message : "Unable to open the meeting.");
    } finally {
      setJoining(false);
    }
  }

  return (
    <>
      <section className="rounded-3xl bg-[#0e1015] p-6 text-white sm:p-8">
        <h2 className="text-xl font-semibold">Upcoming live classes</h2>
        {error && (
          <p role="alert" className="mt-3 text-orange-200">
            {error}
          </p>
        )}
        {loading ? (
          <p role="status" className="mt-4">
            Loading classes…
          </p>
        ) : !classes.length && !error ? (
          <p className="mt-4">No upcoming classes for this student.</p>
        ) : (
          <ul className="mt-4 divide-y divide-white/15">
            {classes.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-4 py-4">
                <div>
                  <h3 className="font-semibold">{item.title}</h3>
                  <p className="text-sm text-white/70">
                    {new Date(item.startsAt).toLocaleString(undefined, { timeZone: item.timezone })} ·{" "}
                    {item.timezone} · {item.provider}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={joining || item.status !== "ONGOING" || Date.parse(item.endsAt) <= Date.now()}
                  onClick={() => void join(item.id)}
                  className="rounded-full bg-orange-700 px-4 py-2 text-sm font-semibold disabled:opacity-50"
                >
                  {item.status === "ONGOING" ? "Join class" : "Waiting for host"}
                </button>
              </li>
            ))}
          </ul>
        )}
        {classes.length > 0 && (
          <p className="mt-4 text-xs text-white/70">
            Join when the administrator opens the class, up to 10 minutes before the scheduled start.
          </p>
        )}
      </section>
      <section className="rounded-3xl border border-stone-200 bg-white p-6">
        <h2 className="text-xl font-semibold">Completed classes</h2>
        {!loading && !completedClasses.length && <p className="mt-3 text-sm">No completed classes to show.</p>}
        {!!completedClasses.length && <ul className="mt-3 divide-y divide-stone-200">
          {completedClasses.map(item => <li key={item.id} className="flex items-center justify-between gap-4 py-3">
            <div>
              <p className="font-semibold">{item.title}</p>
              <p className="text-sm text-stone-600">{new Date(item.startsAt).toLocaleString(undefined, { timeZone: item.timezone })}</p>
            </div>
            <span className="text-sm font-semibold text-green-800">Completed</span>
          </li>)}
        </ul>}
      </section>
      <ClassFeedback key={studentId} studentId={studentId} />
      <section className="rounded-3xl border border-stone-200 bg-white p-6">
        <h2 className="text-xl font-semibold">Class recordings</h2>
        {!loading && !replays.length && <p className="mt-3 text-sm">No recordings published yet.</p>}
        {replays.map((r) => (
          <article key={r._id} className="mt-4 border-t border-stone-200 pt-4">
            <button
              className="text-left font-semibold text-orange-700"
              onClick={() => setPlaying(playing === r._id ? "" : r._id)}
            >
              {playing === r._id ? "Close" : "Watch"} · {r.title}
            </button>
            <p className="text-sm">
              {r.courseTitle} · Week {r.weekNumber}
            </p>
            {playing === r._id && (
              <AdaptiveVideo controls playsInline className="mt-3 w-full rounded-xl bg-black" src={r.videoUrl+"?studentId="+encodeURIComponent(studentId)} />
            )}
          </article>
        ))}
      </section>
    </>
  );
}
