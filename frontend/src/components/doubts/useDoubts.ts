"use client";
import { useState, useEffect, useCallback, useRef } from "react";
import { activity, type TutorQuestion } from "@shared/lib/doubts";
const url = "/api/learning/tutor-question";
type Action = "reply" | "followup" | "resolve" | "reopen";
export function useDoubts(query: string, enabled = true, poll = true) {
  const [data, setData] = useState<{ query: string; items: TutorQuestion[] }>({ query: "", items: [] });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const saving = useRef(false);
  const add = useCallback(
    (q: TutorQuestion) => {
      generation.current++;
      setData((prev) => ({
        query,
        items: [q, ...(prev.query === query ? prev.items : []).filter((i) => i.id !== q.id)],
      }));
      setRefresh((n) => n + 1);
    },
    [query],
  );
  useEffect(() => {
    if (!query || !enabled) return;
    const controller = new AbortController();
    let loading = false;
    let version = "";
    let nextFullRead = 0;
    async function load() {
      if (document.hidden || loading || saving.current) return;
      loading = true;
      const token = generation.current;
      try {
        const items = new Map<string, TutorQuestion>();
        let offset = 0;
        let nextVersion = "";
        for (;;) {
          const res = await fetch(url + "?" + query + "&offset=" + offset + (offset ? "" : "&version=" + (Date.now() < nextFullRead ? version : "")), {
            signal: controller.signal,
            cache: "no-store",
          });
          const result = await res.json().catch(() => {
            throw new Error("Questions are temporarily unavailable. Try again later.");
          });
          if (!res.ok) throw new Error(result.error || "Could not load questions.");
          if (token !== generation.current || controller.signal.aborted) return;
          if (result.unchanged) { setError(""); return; }
          if (!offset) nextVersion = result.version ?? "";
          for (const q of result.questions) items.set(q.id, q);
          if (!result.hasMore || !result.questions.length) break;
          offset += result.questions.length;
        }
        version = nextVersion;
        nextFullRead = Date.now() + 5 * 60_000;
        setData({ query, items: [...items.values()].sort((a, b) => activity(b).localeCompare(activity(a))) });
        setError("");
      } catch (e) {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "Could not load questions.");
      } finally {
        loading = false;
      }
    }
    // Let initial hash navigation and React's development remount settle first.
    const initial = setTimeout(load, 100);
    const timer = poll ? setInterval(load, 20000) : undefined;
    window.addEventListener("online", load);
    document.addEventListener("visibilitychange", load);
    return () => {
      controller.abort();
      clearTimeout(initial);
      clearInterval(timer);
      window.removeEventListener("online", load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [query, enabled, refresh, poll]);
  async function act(q: TutorQuestion, action: Action, message?: string, resolve?: boolean) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          questionId: q.id,
          studentId: q.studentId,
          revision: q.revision ?? 0,
          action,
          message,
          resolve,
        }),
      });
      const result = await res.json();
      if (!res.ok) {
        if (res.status === 409) setRefresh((n) => n + 1);
        throw new Error(result.error || "Could not update question.");
      }
      add(result.question);
      return result.question as TutorQuestion;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return {
    items: data.query === query ? data.items : [],
    loading: !!query && data.query !== query && !error,
    error,
    retry: () => setRefresh((n) => n + 1),
    act,
    busy,
    add,
  };
}
export type Doubts = ReturnType<typeof useDoubts>;
