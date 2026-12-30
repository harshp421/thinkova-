"use client";

import { useEffect, useState } from "react";
import { learningCourseId, type LearningAttempt } from "@shared/lib/learning-checkpoint";
import { ROADMAP_WEEKS } from "@shared/data/roadmap-modules";

function moduleLabel(moduleId: string): string {
  for (const wk of ROADMAP_WEEKS) {
    const found = wk.modules.find((m) => m.id === moduleId);
    if (found) return `Week ${wk.weekNumber} · ${found.title}`;
  }
  return moduleId === "w1-m1" ? "Module 1" : moduleId;
}

export function GameProgress({ studentId, courseId = learningCourseId }: { studentId: string; courseId?: string }) {
  const [data, setData] = useState<{ enabled: boolean; attempts?: LearningAttempt[] }>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setData(undefined);
    setError(false);
    fetch("/api/learning/games?" + new URLSearchParams({ studentId, courseId, summary: "1" }), { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        const body = await response.json();
        if (!response.ok) throw new Error();
        if (!controller.signal.aborted) setData(body);
      }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [studentId, courseId]);
  if (error) return <p role="status">Learn &amp; Play progress unavailable.</p>;
  if (!data?.enabled) return null;
  const attempts = data.attempts ?? [];
  const badgeCount = attempts.reduce((sum, row) => sum + row.badges.length, 0);
  return <section className="rounded-2xl border border-stone-200 bg-white p-4 space-y-2">
    <h3 className="font-semibold">Learn &amp; Play progress</h3>
    <p>{attempts.reduce((sum, row) => sum + row.xp, 0)} XP · {badgeCount} {badgeCount === 1 ? "badge" : "badges"}</p>
    {!attempts.length && <p>Module 1 not started</p>}
    {attempts.map(attempt => <div key={attempt.id} className="border-t border-stone-100 pt-2">
      <p>{moduleLabel(attempt.moduleId)} {attempt.completed ? "completed" : `· ${attempt.checkpoint.step} of 5 checkpoints`}</p>
      <p>Game {attempt.gameCorrect}/{attempt.gameTotal} · Quiz {attempt.quizCorrect}/{attempt.quizTotal}</p>
      {!!attempt.badges.length && <p>{attempt.moduleId === "w1-m1" ? "Rule or AI completion badge" : "Module completion badge"}</p>}
    </div>)}
  </section>;
}
