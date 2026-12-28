"use client";

import { useEffect, useState, type ComponentProps } from "react";
import { LearnPlaySection } from "./LearnPlaySection";
import { initialCheckpoint, type LearningAttempt, type LearningCheckpoint } from "@shared/lib/learning-checkpoint";
import type { RoadmapModule } from "@shared/data/roadmap-modules";

type Load = { enabled: boolean; attempt?: LearningAttempt | null; definition?: RoadmapModule; locked?: boolean; blockingWeek?: number };

export function ManagedLearnPlay({ studentId, courseId, onVerifiedComplete, ...props }: ComponentProps<typeof LearnPlaySection> & { studentId: string; courseId: string; onVerifiedComplete: (attempt: LearningAttempt) => void }) {
  const [data, setData] = useState<Load>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!courseId) { setData({ enabled: false }); return; }
    const controller = new AbortController();
    fetch("/api/learning/games?" + new URLSearchParams({ studentId, courseId, moduleId: props.module.id }), { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error);
        if (!controller.signal.aborted) setData(body);
      }).catch(() => { if (!controller.signal.aborted) setError("Could not load saved learning progress."); });
    return () => controller.abort();
  }, [studentId, courseId, props.module.id, retry]);

  if (error) return <p role="alert">{error} <button onClick={() => { setError(""); setRetry(value => value + 1); }}>Retry</button> <button onClick={props.onBackToMap}>Back to map</button></p>;
  if (!data) return <p role="status">Loading saved learning progress…</p>;
  if (!data.enabled) return <LearnPlaySection {...props} />;
  if (data.locked && !data.attempt?.completed) {
    return (
      <section className="rounded-[24px] border border-[#E5E2DA] bg-white p-8 text-center shadow-sm" role="status">
        <h2 className="font-display text-xl font-semibold text-[#0B0C0F]">Week {props.module.weekNumber} is locked</h2>
        <p className="mt-2 text-sm text-[#5A5F6B]">
          Complete all modules in Week {data.blockingWeek ?? Math.max(1, props.module.weekNumber - 1)} before starting this module.
        </p>
        <button
          type="button"
          onClick={props.onBackToMap}
          className="mt-5 inline-flex items-center justify-center rounded-full bg-[#0B0C0F] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#1E2028] transition cursor-pointer"
        >
          Back to road map
        </button>
      </section>
    );
  }

  async function save(checkpoint: LearningCheckpoint) {
    const response = await fetch("/api/learning/games", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ studentId, courseId, moduleId: props.module.id, revision: data?.attempt?.revision ?? 0, checkpoint }) });
    const result = await response.json();
    if (!response.ok || !result.attempt) {
      throw new Error(result.locked && result.error ? result.error : "Progress could not be saved. Go back to the map and reopen the module to recover the latest checkpoint.");
    }
    setData(previous => ({ ...previous, enabled: true, attempt: result.attempt }));
    if (result.attempt.completed) onVerifiedComplete(result.attempt);
    return result.attempt as LearningAttempt;
  }

  return <LearnPlaySection {...props} module={data.definition ?? props.module} currentTotalXp={data.attempt?.xp ?? 0} onCompleteModule={() => undefined} initialCheckpoint={data.attempt?.checkpoint ?? initialCheckpoint} managedXp={data.attempt?.xp ?? 0} onCheckpoint={save} />;
}
