"use client";
import {AdaptiveVideo} from "./AdaptiveVideo";
import { ClassFeedback } from "./ClassFeedback";
import { onClassCompletion } from "@/lib/class-completion-events";

import { useEffect, useRef, useState } from "react";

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
  const [endedNotice, setEndedNotice] = useState("");
  const openTabsRef = useRef<Map<string, Window>>(new Map());
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    let refreshQueued = false;
    let hasLiveClass = false;
    let lastFull = 0;
    let nextClassStartsAt = Infinity;
    let classStatuses = "";
    const load = (forceFull = false) => {
      const hasOpenMeeting = openTabsRef.current.size > 0;
      if (controller.signal.aborted || (!hasOpenMeeting && document.hidden) || !navigator.onLine) return;
      if (pending) {
        if (forceFull) refreshQueued = true;
        return;
      }
      pending = true;
      const activeOnly = !forceFull && Date.now() - lastFull < 60_000;
      const params = new URLSearchParams({ studentId, ...(activeOnly && { activeOnly: "1" }) });
      return fetch(endpoint + "?" + params, { signal: controller.signal, cache: "no-store" })
        .then(async (res) => {
          const data = await res.json();
          if (!res.ok) throw new Error(data.error);
          if (!controller.signal.aborted) {
            if (!activeOnly) lastFull = Date.now();
            const nextClasses = data.classes as LearnerClass[];
            const statuses = nextClasses.map(item => item.id + ":" + item.status).sort().join(",");
            if (activeOnly && statuses !== classStatuses) refreshQueued = true;
            classStatuses = statuses;
            hasLiveClass = nextClasses.some((item) => item.status === "ONGOING");
            const nowMs = Date.now();
            nextClassStartsAt = nextClasses.reduce((soonest, item) => {
              const start = Date.parse(item.startsAt);
              return item.status === "SCHEDULED" && start > nowMs ? Math.min(soonest, start) : soonest;
            }, Infinity);
            let closedAny = false;
            for (const [classIdKey, win] of Array.from(openTabsRef.current.entries())) {
              if (win.closed) {
                openTabsRef.current.delete(classIdKey);
                continue;
              }
              const match = nextClasses.find((item) => item.id === classIdKey);
              const stillLive = match && match.status === "ONGOING" && Date.parse(match.endsAt) > nowMs;
              if (!stillLive) {
                try { win.close(); } catch { /* ignore cross-origin close restrictions */ }
                openTabsRef.current.delete(classIdKey);
                closedAny = true;
              }
            }
            if (closedAny) {
              setEndedNotice("This class was ended by the host. The meeting link has expired.");
            }
            setClasses(nextClasses);
            if (!activeOnly) {
              setCompletedClasses(data.completedClasses ?? []);
              setReplays(data.replays ?? []);
            }
            setError("");
          }
        })
        .catch((err) => {
          if (!controller.signal.aborted) setError(err.message);
        })
        .finally(() => {
          pending = false;
          if (!controller.signal.aborted) setLoading(false);
          if (refreshQueued) {
            refreshQueued = false;
            void load(true);
          }
        });
    };
    void load();
    const timer = setInterval(() => {
      const needsFastUpdates = openTabsRef.current.size > 0 || hasLiveClass || nextClassStartsAt <= Date.now() + 60_000;
      if (needsFastUpdates || Date.now() - lastFull >= 60_000) void load();
    }, 5000);
    const refresh = () => void load(true);
    const unsubscribe = onClassCompletion(refresh);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    return () => {
      controller.abort();
      clearInterval(timer);
      unsubscribe();
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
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
    setEndedNotice("");
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId, classId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      tab.location.replace(data.joinUrl);
      openTabsRef.current.set(classId, tab);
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
        {endedNotice && (
          <p role="status" className="mt-3 text-emerald-200">
            {endedNotice}
          </p>
        )}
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
