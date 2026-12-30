"use client";

import React, { useState, useMemo } from "react";
import Image from "next/image";
import Link from "next/link";
import {
  Check,
  Lock,
  Play,
  Trophy,
  BookOpen,
  Download,
  ChevronRight,
  ArrowRight,
  Video,
  Sparkles,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  ROADMAP_WEEKS,
  RoadmapModule,
  formatMinutesLabel,
} from "@shared/data/roadmap-modules";
import {
  firstIncompleteWeekBefore,
  isWeekUnlocked,
} from "@shared/lib/learning-progression";
import { ThinkoMascot } from "./ThinkoMascot";
import { ModulePreviewModal } from "./ModulePreviewModal";
import { ModuleGuideModal } from "./ModuleGuideModal";

export interface DynamicRoadmapLevel {
  levelNumber: number;
  title: string;
  weekTitle: string;
  status: "completed" | "in_progress" | "locked";
  lessons: Array<{
    id: string;
    lessonNumber: number;
    title: string;
    type: string;
    duration: string;
    status: string;
    videoUrl?: string;
  }>;
}

interface LevelFallbackInfo {
  taskId: string;
  taskTitle: string;
}

const LEVEL_TASK_MAP: Record<number, LevelFallbackInfo> = {
  1: { taskId: "level-1-problem-map", taskTitle: "Problem map and safety pledge" },
  2: { taskId: "level-2-prompts", taskTitle: "Five tested prompts" },
  3: { taskId: "level-3-story", taskTitle: "A story generator" },
  4: { taskId: "level-4-quiz", taskTitle: "Quiz flow for your class" },
  5: { taskId: "level-5-blueprint", taskTitle: "Agent blueprint" },
  6: { taskId: "level-6-memory", taskTitle: "Give your agent a memory" },
  7: { taskId: "level-7-polish", taskTitle: "Safety audit & peer test" },
  8: { taskId: "level-8-demo", taskTitle: "Demo Day Presentation" },
};

interface CourseRoadmapSectionProps {
  isLessonCompleted: boolean;
  completedLevels?: number;
  currentLevel?: number;
  courseTitle?: string;
  dynamicLevels?: DynamicRoadmapLevel[];
  completedModuleIds?: string[];
  completedVideoWeeks?: number[];
  totalXp?: number;
  verifiedXp?: number;
  selectedWeekNumber?: number;
  onSelectWeek?: (weekNumber: number) => void;
  onStartModule?: (module: RoadmapModule) => void;
  onNavigateLesson: (weekNumber?: number) => void;
  onNavigateQuiz: () => void;
  onNavigateBuildTask: (taskId?: string) => void;
}

/**
 * SVG path geometry in a 560 x 660 coordinate system.
 * Nodes & labels use matching percentages so layout stays locked across all screen sizes.
 */
const MAP_W = 560;
const MAP_H = 660;

const NODE_COORDS = [
  { x: 108, y: 66 },
  { x: 298, y: 176 },
  { x: 168, y: 304 },
  { x: 422, y: 414 },
  { x: 204, y: 528 },
];

const BADGE_COORD = { x: 448, y: 604 };

const PATH_SEGMENTS = [
  "M 108 66 C 248 66, 298 106, 298 176",
  "M 298 176 C 298 248, 168 232, 168 304",
  "M 168 304 C 168 378, 422 338, 422 414",
  "M 422 414 C 422 490, 204 452, 204 528",
  "M 204 528 C 204 602, 344 604, 448 604",
];

function pctX(x: number) {
  return `${(x / MAP_W) * 100}%`;
}

function pctY(y: number) {
  return `${(y / MAP_H) * 100}%`;
}

export function CourseRoadmapSection({
  isLessonCompleted: _isLessonCompleted,
  completedLevels = 0,
  currentLevel: propCurrentLevel,
  courseTitle = "AI for Young Creators",
  dynamicLevels,
  completedModuleIds = [],
  completedVideoWeeks = [],
  totalXp = 0,
  verifiedXp,
  selectedWeekNumber,
  onSelectWeek,
  onStartModule,
  onNavigateLesson,
  onNavigateQuiz,
  onNavigateBuildTask,
}: CourseRoadmapSectionProps) {
  const [internalWeek, setInternalWeek] = useState<number>(propCurrentLevel || 1);
  const [previewModule, setPreviewModule] = useState<{
    module: RoadmapModule;
    status: "completed" | "active" | "locked";
  } | null>(null);
  const [isGuideOpen, setIsGuideOpen] = useState(false);

  const activeWeekNum = selectedWeekNumber ?? internalWeek;
  const setWeekNum = (wk: number) => {
    setInternalWeek(wk);
    onSelectWeek?.(wk);
  };

  // Build week tabs combining our 8-week roadmap with any real dynamic course titles
  const totalCourseLevels = dynamicLevels && dynamicLevels.length > 0 ? dynamicLevels.length : 8;
  const heroLevelNumber =
    propCurrentLevel !== undefined ? propCurrentLevel : Math.min(totalCourseLevels, completedLevels + 1);

  const currentWeek = useMemo(() => {
    const base = ROADMAP_WEEKS.find((w) => w.weekNumber === activeWeekNum) || ROADMAP_WEEKS[0]!;
    return base;
  }, [activeWeekNum]);

  const completedSet = useMemo(() => new Set(completedModuleIds), [completedModuleIds]);
  const blockingWeek = useMemo(
    () => firstIncompleteWeekBefore(activeWeekNum, completedSet, completedLevels),
    [activeWeekNum, completedSet, completedLevels]
  );
  const isActiveWeekUnlocked = blockingWeek === null;

  // Determine status of each module in the selected week
  const weekModuleStates = useMemo(() => {
    const isWeekDoneFromBackend = activeWeekNum <= completedLevels;
    if (!isActiveWeekUnlocked) {
      return currentWeek.modules.map((mod) => ({
        module: mod,
        status: "locked" as const,
      }));
    }
    let assignedActive = false;
    return currentWeek.modules.map((mod, idx) => {
      const isDone = isWeekDoneFromBackend || completedSet.has(mod.id);
      if (isDone) {
        return { module: mod, status: "completed" as const };
      }
      if (!assignedActive) {
        assignedActive = true;
        const prevDone = idx === 0 || currentWeek.modules[idx - 1] && (isWeekDoneFromBackend || completedSet.has(currentWeek.modules[idx - 1]!.id));
        return {
          module: mod,
          status: prevDone ? ("active" as const) : ("locked" as const),
        };
      }
      return { module: mod, status: "locked" as const };
    });
  }, [activeWeekNum, completedLevels, completedSet, currentWeek.modules, isActiveWeekUnlocked]);

  const doneCount = weekModuleStates.filter((s) => s.status === "completed").length;
  const allWeekModulesDone = doneCount === currentWeek.modules.length;
  const totalWeekMinutes = currentWeek.modules.reduce((acc, m) => acc + m.durationMin, 0);
  const activeModuleEntry =
    weekModuleStates.find((s) => s.status === "active") || weekModuleStates[0]!;

  // Overall progress percent (blend backend levels + current week module progress)
  const overallProgressPercent = useMemo(() => {
    const backendRatio = completedLevels / Math.max(1, totalCourseLevels);
    const partialRatio = (doneCount / Math.max(1, currentWeek.modules.length)) / Math.max(1, totalCourseLevels);
    if (activeWeekNum <= completedLevels) return Math.round(backendRatio * 100);
    return Math.min(100, Math.round((backendRatio + partialRatio) * 100));
  }, [completedLevels, totalCourseLevels, doneCount, currentWeek.modules.length, activeWeekNum]);

  // Real dynamic lesson video check for the selected week
  const dynamicWeekData = dynamicLevels?.find((dl) => dl.levelNumber === activeWeekNum);
  const hasUploadedVideo = Boolean(dynamicWeekData?.lessons.some((l) => l.videoUrl));

  const taskInfo = LEVEL_TASK_MAP[activeWeekNum] || {
    taskId: `level-${activeWeekNum}-build`,
    taskTitle: `${currentWeek.fullTitle} build`,
  };

  const hasWatchedCurrentWeekVideo = completedVideoWeeks.includes(activeWeekNum);

  const handleHeroResume = () => {
    if (!isActiveWeekUnlocked && blockingWeek !== null) {
      setWeekNum(blockingWeek);
      return;
    }
    if (activeModuleEntry.module.moduleNumber === 1 && hasUploadedVideo && !hasWatchedCurrentWeekVideo) {
      onNavigateLesson(activeWeekNum);
    } else if (onStartModule && activeModuleEntry.status !== "locked") {
      onStartModule(activeModuleEntry.module);
    } else {
      onNavigateLesson(activeWeekNum);
    }
  };

  const handleNodeClick = (module: RoadmapModule, status: "completed" | "active" | "locked") => {
    // Always open Module Preview so the learner can start Learn & Play (including Module 1)
    // or jump to the Week's video lesson directly from the modal.
    setPreviewModule({ module, status });
  };

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Course Hero Card */}
      <div className="relative overflow-hidden rounded-[24px] bg-[#0B0C0F] p-7 sm:p-9 text-white shadow-md">
        <div
          aria-hidden
          className="pointer-events-none absolute -left-20 top-0 h-96 w-96 rounded-full bg-[#FF6B2C]/15 blur-[100px]"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-topo-dark opacity-25"
        />

        <div className="relative z-10 grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
          <div className="md:col-span-7 space-y-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-[11px] font-bold uppercase tracking-[0.7px] text-[#FF6B2C]">
                AI &amp; AGENTS · GRADES 5–7
              </span>
              {totalXp > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#F59E0B]/40 bg-[#F59E0B]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[#FCD34D]">
                  <Sparkles className="size-3" />
                  {totalXp} {verifiedXp === undefined ? "XP" : "local XP"}
                </span>
              )}
              {verifiedXp !== undefined && <span className="inline-flex items-center gap-1 rounded-full border border-[#86EFAC]/40 bg-[#16A34A]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[#86EFAC]">{verifiedXp} verified XP</span>}
            </div>

            <h2 className="font-display text-[30px] sm:text-[34px] font-semibold leading-tight text-white tracking-[-0.6px]">
              {courseTitle}
            </h2>

            {/* Dynamic Progress Bar */}
            <div className="flex items-center gap-3 pt-0.5">
              <div className="h-1.5 w-48 sm:w-64 rounded-full bg-[#3A3C44] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#FF6B2C] transition-all duration-500"
                  style={{ width: `${Math.max(4, overallProgressPercent)}%` }}
                />
              </div>
              <span className="text-xs sm:text-[13px] font-medium text-white/75">
                Level {heroLevelNumber} of {totalCourseLevels} · {overallProgressPercent}%
              </span>
            </div>

            {/* Resume CTA */}
            <div className="flex flex-wrap items-center gap-4 pt-2">
              <button
                type="button"
                onClick={handleHeroResume}
                className="inline-flex items-center justify-center rounded-full bg-gradient-to-b from-[#FF8144] to-[#F4581C] px-6 py-3 text-sm font-semibold text-white shadow-[0_8px_24px_rgba(255,107,44,0.38)] transition-all hover:brightness-105 active:scale-95 cursor-pointer"
              >
                {!isActiveWeekUnlocked && blockingWeek !== null
                  ? `Go to Week ${blockingWeek}`
                  : allWeekModulesDone
                  ? `Review: ${activeModuleEntry.module.title}`
                  : doneCount === 0
                  ? `Start: ${activeModuleEntry.module.title}`
                  : `Resume: ${activeModuleEntry.module.title}`}
              </button>
              <span className="text-xs sm:text-[13px] font-medium text-white/60">
                {!isActiveWeekUnlocked && blockingWeek !== null
                  ? `Complete Week ${blockingWeek} to unlock Week ${activeWeekNum}`
                  : `${activeModuleEntry.module.durationMin} min left`}
              </span>
            </div>
          </div>

          {/* Course Visual */}
          <div className="md:col-span-5 relative h-[160px] sm:h-[205px] flex items-center justify-center select-none">
            <div className="relative h-full w-full">
              <Image
                src="/images/tracks-ai.png"
                alt={courseTitle}
                fill
                className="object-contain object-right"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Main 2-Column Workspace: Winding Road map + Right Side Panels */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN: Interactive Winding Road Map Card */}
        <section className="lg:col-span-7 xl:col-span-8 rounded-[24px] bg-white p-5 sm:p-7 shadow-[0_8px_28px_rgba(26,20,13,0.06)] border border-[#E5E2DA]">
          {/* Header Row */}
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <span className="text-[11px] font-bold uppercase tracking-[0.7px] text-[#FF6B2C]">
                LEVEL {currentWeek.weekNumber} · WEEK {currentWeek.weekNumber}
              </span>
              <h3 className="mt-0.5 font-display text-[24px] sm:text-[28px] font-semibold tracking-tight text-[#0B0C0F]">
                Road map
              </h3>
              <p className="mt-0.5 text-xs text-[#6B707B]">
                {currentWeek.modules.length} modules · about {formatMinutesLabel(totalWeekMinutes)} ·{" "}
                {doneCount} of {currentWeek.modules.length} done
              </p>
            </div>

            <button
              type="button"
              onClick={() => setIsGuideOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E2DA] bg-white px-4 py-2 text-xs font-semibold text-[#0B0C0F] hover:bg-[#FAF9F5] hover:border-[#D0CCC2] transition cursor-pointer"
            >
              <BookOpen className="size-3.5 text-[#5A5F6B]" />
              <span>Module guide</span>
            </button>
          </div>

          {/* Horizontal Week Selector Pills (Weeks 01–08) */}
          <div className="mt-5 flex items-stretch gap-2 overflow-x-auto pb-2 -mx-1 px-1">
            {ROADMAP_WEEKS.map((wk) => {
              const isSelected = wk.weekNumber === activeWeekNum;
              const isWkDone =
                wk.weekNumber <= completedLevels ||
                wk.modules.every((m) => completedSet.has(m.id));
              const isWkUnlocked = isWeekUnlocked(wk.weekNumber, completedSet, completedLevels);
              return (
                <button
                  key={wk.weekNumber}
                  type="button"
                  onClick={() => setWeekNum(wk.weekNumber)}
                  aria-label={`${wk.code}: ${wk.shortTitle}${!isWkUnlocked ? " (locked)" : isWkDone ? " (completed)" : ""}`}
                  className={cn(
                    "group flex min-w-[78px] shrink-0 flex-col items-start rounded-xl border px-2.5 py-2 text-left transition cursor-pointer",
                    isSelected
                      ? "border-[#FFCCBA] bg-[#FFF2EB] shadow-xs"
                      : isWkDone
                      ? "border-[#BBF7D0] bg-[#F0FDF4] hover:border-[#86EFAC]"
                      : !isWkUnlocked
                      ? "border-[#EAE7DF] bg-[#F2F1EC] opacity-75 hover:opacity-100"
                      : "border-[#EAE7DF] bg-[#F7F6F2] hover:border-[#D6D2C9] hover:bg-[#F2F0EA]"
                  )}
                >
                  <div className="flex w-full items-center justify-between gap-1">
                    <span
                      className={cn(
                        "text-[10px] font-bold whitespace-nowrap",
                        isSelected
                          ? "text-[#FF6B2C]"
                          : isWkDone
                          ? "text-[#15803D]"
                          : "text-[#8A8F9A]"
                      )}
                    >
                      {wk.code}
                    </span>
                    {isWkDone ? (
                      <span className="size-1.5 rounded-full bg-[#16A34A]" />
                    ) : !isWkUnlocked ? (
                      <Lock className="size-3 text-[#8A8F9A]" />
                    ) : null}
                  </div>
                  <span
                    className={cn(
                      "mt-0.5 text-[11px] font-semibold leading-tight",
                      isSelected ? "text-[#0B0C0F]" : "text-[#5A5F6B]"
                    )}
                  >
                    {wk.shortTitle}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Locked week notice */}
          {!isActiveWeekUnlocked && blockingWeek !== null && (
            <div
              role="status"
              className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E5E2DA] bg-[#FAF9F5] px-4 py-3 text-xs text-[#4A4E59]"
            >
              <div className="flex items-center gap-2">
                <Lock className="size-4 shrink-0 text-[#8A8F9A]" />
                <span>
                  <strong className="font-semibold text-[#0B0C0F]">Week {activeWeekNum} is locked.</strong>{" "}
                  Complete all modules in Week {blockingWeek} to unlock it.
                </span>
              </div>
              <button
                type="button"
                onClick={() => setWeekNum(blockingWeek)}
                className="inline-flex items-center gap-1 rounded-full bg-[#0B0C0F] px-3.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#1E2028] transition cursor-pointer"
              >
                <span>Go to Week {blockingWeek}</span>
                <ArrowRight className="size-3" />
              </button>
            </div>
          )}

          {/* Mobile Vertical Roadmap List (< 640px) */}
          <div className="mt-4 space-y-3 sm:hidden">
            {weekModuleStates.map(({ module, status }) => (
              <button
                key={module.id}
                type="button"
                onClick={() => handleNodeClick(module, status)}
                className={cn(
                  "flex w-full items-center gap-3.5 rounded-2xl border p-3.5 text-left transition",
                  status === "active"
                    ? "border-[#FF6B2C] bg-[#FFF5EF]"
                    : status === "completed"
                      ? "border-[#E5E2DA] bg-white"
                      : "border-[#E5E2DA] bg-[#F9F8F5] opacity-80"
                )}
              >
                <span
                  className={cn(
                    "flex size-10 shrink-0 items-center justify-center rounded-full text-white",
                    status === "active"
                      ? "bg-[#FF6B2C]"
                      : status === "completed"
                        ? "bg-[#16A34A]"
                        : "bg-[#DCD8CF] text-[#6B707B]"
                  )}
                >
                  {status === "active" ? (
                    <Play className="size-4 fill-white translate-x-0.5" />
                  ) : status === "completed" ? (
                    <Check className="size-4 stroke-[3]" />
                  ) : (
                    <Lock className="size-4" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-[#0B0C0F] truncate">{module.title}</span>
                    {status === "completed" && (
                      <span className="shrink-0 rounded-full bg-[#FFF2EB] px-2 py-0.5 text-[10px] font-bold text-[#FF6B2C]">
                        +{module.xpReward} XP
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[#6B707B]">
                    Module {module.moduleNumber} · {module.shortTag} · {module.durationMin} min
                  </p>
                </div>
              </button>
            ))}
            <button
              type="button"
              onClick={() => setIsGuideOpen(true)}
              className="flex w-full items-center gap-3.5 rounded-2xl border border-[#FFD1BE] bg-[#FFF5EF] p-3.5 text-left"
            >
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[#FF6B2C] text-white">
                <Trophy className="size-5" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-bold text-[#0B0C0F]">{currentWeek.badgeTitle}</div>
                <div className="text-xs text-[#6B707B]">
                  {allWeekModulesDone ? "Badge unlocked!" : currentWeek.badgeSubtitle}
                </div>
              </div>
            </button>
          </div>

          {/* Winding S-Curve Roadmap Canvas (>= 640px) */}
          <div className="hidden sm:block relative mx-auto mt-4 w-full max-w-[560px] aspect-[560/660] select-none">
            {/* Dashed SVG Path Layer */}
            <svg
              viewBox={`0 0 ${MAP_W} ${MAP_H}`}
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              className="absolute inset-0 h-full w-full pointer-events-none"
              aria-hidden
            >
              {/* Soft outer halo behind active curve */}
              {PATH_SEGMENTS.map((d, idx) => (
                <path
                  key={`base-${idx}`}
                  d={d}
                  stroke="#E8E4DC"
                  strokeWidth="12"
                  strokeLinecap="round"
                  fill="none"
                />
              ))}
              {/* Base dashed road line */}
              {PATH_SEGMENTS.map((d, idx) => (
                <path
                  key={`dash-${idx}`}
                  d={d}
                  stroke="#C9C4B9"
                  strokeWidth="4.5"
                  strokeDasharray="10 10"
                  strokeLinecap="round"
                  fill="none"
                />
              ))}
              {/* Orange progress segments for completed stops */}
              {PATH_SEGMENTS.map((d, idx) => {
                const segCompleted = weekModuleStates[idx]?.status === "completed";
                if (!segCompleted) return null;
                return (
                  <path
                    key={`prog-${idx}`}
                    d={d}
                    stroke="#FF6B2C"
                    strokeWidth="5.5"
                    strokeDasharray="10 10"
                    strokeLinecap="round"
                    fill="none"
                  />
                );
              })}
            </svg>

            {/* Thinko Mascot standing beside the path */}
            <div
              className="absolute z-10 -translate-x-1/2 -translate-y-1/2 hidden sm:flex flex-col items-center"
              style={{ left: pctX(64), top: pctY(300) }}
            >
              <div className="rounded-2xl border border-[#EAE7DF] bg-white p-1.5 shadow-[0_6px_18px_rgba(26,20,13,0.08)] -rotate-6 hover:rotate-0 transition-transform duration-300">
                <ThinkoMascot
                  mood={allWeekModulesDone ? "celebrate" : doneCount > 0 ? "happy" : "idle"}
                  size={64}
                />
              </div>
            </div>

            {/* 5 Module Nodes + Labels */}
            {(() => {
              const lastCompletedIdx = weekModuleStates.reduce(
                (last, s, i) => (s.status === "completed" ? i : last),
                -1
              );
              return weekModuleStates.map(({ module, status }, idx) => {
                const coord = NODE_COORDS[idx]!;
                // Keep only the most recently completed stage green; earlier completed stages turn black
                const isOlderCompleted = status === "completed" && idx < lastCompletedIdx;
                const isRecentCompleted = status === "completed" && idx === lastCompletedIdx;

              // Careful label placement per stop to ensure zero overlap with curve segments
              const labelPositionStyle: React.CSSProperties =
                idx === 0
                  ? { left: pctX(18), top: pctY(118), width: "33%", textAlign: "left" }
                  : idx === 1
                  ? { left: pctX(356), top: pctY(150), width: "34%", textAlign: "left" }
                  : idx === 2
                  ? { left: pctX(224), top: pctY(282), width: "36%", textAlign: "left" }
                  : idx === 3
                  ? { left: pctX(148), top: pctY(394), width: "39%", textAlign: "right" }
                  : { left: pctX(12), top: pctY(502), width: "26%", textAlign: "right" };

              return (
                <React.Fragment key={module.id}>
                  {/* Circular Node Button */}
                  <div
                    className="absolute z-20 -translate-x-1/2 -translate-y-1/2"
                    style={{ left: pctX(coord.x), top: pctY(coord.y) }}
                  >
                    {/* Floating "Start · 15 min" badge above active node */}
                    {status === "active" && (
                      <div className="absolute left-1/2 -top-9 -translate-x-1/2 whitespace-nowrap rounded-full border border-[#FFD1BE] bg-white px-2.5 py-0.5 text-[10px] font-bold text-[#FF6B2C] shadow-sm">
                        Start · {module.durationMin} min
                      </div>
                    )}

                    {/* Pulse ring on active node */}
                    {status === "active" && (
                      <span
                        aria-hidden
                        className="absolute inset-0 -m-2 rounded-full bg-[#FF6B2C]/20 animate-ping"
                      />
                    )}

                    <button
                      type="button"
                      onClick={() => handleNodeClick(module, status)}
                      aria-label={`Module ${module.moduleNumber}: ${module.title} (${status})`}
                      className={cn(
                        "relative flex items-center justify-center rounded-full border-4 border-white shadow-[0_8px_20px_rgba(26,20,13,0.14)] transition-transform duration-200 hover:scale-105 active:scale-95 cursor-pointer",
                        status === "active"
                          ? "size-[58px] sm:size-[66px] bg-gradient-to-b from-[#FF8144] to-[#F4581C] text-white shadow-[0_10px_28px_rgba(255,107,44,0.45)]"
                          : isOlderCompleted
                          ? "size-[50px] sm:size-[56px] bg-[#0B0C0F] text-white"
                          : isRecentCompleted
                          ? "size-[50px] sm:size-[56px] bg-[#16A34A] text-white"
                          : "size-[46px] sm:size-[52px] bg-[#EAE7E0] text-[#9A9FA9] hover:bg-[#DFDBD1]"
                      )}
                    >
                      {status === "active" && (
                        <Play className="size-5 sm:size-6 fill-white translate-x-0.5" />
                      )}
                      {status === "completed" && (
                        <Check className="size-5 sm:size-6 stroke-[3]" />
                      )}
                      {status === "locked" && (
                        <Lock className="size-4 sm:size-4.5" />
                      )}
                    </button>

                    {/* Small +50 XP badge on completed nodes */}
                    {status === "completed" && (
                      <span className="absolute -bottom-1.5 -right-1 sm:-bottom-1 sm:-right-2 rounded-full bg-[#FF6B2C] px-1 sm:px-1.5 py-0.5 text-[8px] sm:text-[9px] font-bold text-white shadow-xs ring-2 ring-white">
                        +{module.xpReward}
                      </span>
                    )}
                  </div>

                  {/* Clickable Text Label */}
                  <button
                    type="button"
                    onClick={() => handleNodeClick(module, status)}
                    style={labelPositionStyle}
                    className="absolute z-20 cursor-pointer group focus:outline-none rounded-lg bg-[#F4F3EE]/90 px-1.5 py-0.5 sm:bg-transparent sm:p-0"
                  >
                    <div
                      className={cn(
                        "text-[12px] sm:text-[13px] font-semibold leading-snug transition-colors",
                        status === "locked"
                          ? "text-[#4A4E59] group-hover:text-[#0B0C0F]"
                          : "text-[#0B0C0F] group-hover:text-[#FF6B2C]"
                      )}
                    >
                      {module.title}
                    </div>
                    <div className="mt-0.5 text-[10px] sm:text-[11px] text-[#7D828D] leading-tight">
                      Module {module.moduleNumber} · {module.shortTag}
                    </div>
                  </button>
                </React.Fragment>
              );
              });
            })()}

            {/* Level Badge Diamond Trophy Node at bottom-right */}
            <div
              className="absolute z-10 text-center pointer-events-none"
              style={{ left: pctX(368), top: pctY(516), width: "28%" }}
            >
              <div className="text-[12px] sm:text-[13px] font-bold text-[#0B0C0F]">
                {currentWeek.badgeTitle}
              </div>
              <div className="text-[10px] sm:text-[11px] text-[#7D828D]">
                {allWeekModulesDone ? "Badge unlocked!" : currentWeek.badgeSubtitle}
              </div>
            </div>

            <div
              className="absolute z-20 -translate-x-1/2 -translate-y-1/2"
              style={{ left: pctX(BADGE_COORD.x), top: pctY(BADGE_COORD.y) }}
            >
              <button
                type="button"
                onClick={() => setIsGuideOpen(true)}
                aria-label={`${currentWeek.badgeTitle}: ${currentWeek.badgeSubtitle}`}
                className={cn(
                  "flex size-[58px] sm:size-[64px] rotate-45 items-center justify-center rounded-[18px] border-4 border-white shadow-[0_10px_24px_rgba(255,107,44,0.28)] transition-transform hover:scale-105 cursor-pointer",
                  allWeekModulesDone
                    ? "bg-gradient-to-br from-[#FF8A4C] to-[#F4581C] text-white"
                    : "bg-[#FFE2D4] text-[#FF6B2C]"
                )}
              >
                <Trophy className="-rotate-45 size-6 sm:size-7" />
              </button>
            </div>
          </div>
        </section>

        {/* RIGHT COLUMN: Build Task + Level Test + Materials + Secondary Course */}
        <aside className="lg:col-span-5 xl:col-span-4 space-y-5">
          {/* Card 1: Build Task Due */}
          <div className="rounded-[24px] bg-white p-6 shadow-[0_8px_24px_rgba(26,20,13,0.06)] border border-[#E5E2DA]">
            <span className="text-[10px] font-bold uppercase tracking-[0.7px] text-[#FF6B2C]">
              BUILD TASK · DUE FRI 9:00 PM
            </span>
            <h3 className="mt-1.5 font-display text-xl font-semibold text-[#0B0C0F] tracking-tight">
              {taskInfo.taskTitle}
            </h3>
            <p className="mt-1 text-xs text-[#6B707B]">
              {completedLevels === 0
                ? "New assignment ready · open to begin"
                : "1 of 3 checks done · draft saved"}
            </p>

            <button
              type="button"
              onClick={() => onNavigateBuildTask(taskInfo.taskId)}
              className="mt-5 flex w-full items-center justify-center gap-2 rounded-full bg-[#0B0C0F] px-5 py-3 text-xs sm:text-sm font-semibold text-white hover:bg-[#1E2028] active:scale-[0.98] transition cursor-pointer"
            >
              <span>Open build task</span>
              <ArrowRight className="size-4" />
            </button>
          </div>

          {/* Card 2: Level Test */}
          <div className="rounded-[24px] bg-white p-6 shadow-[0_8px_24px_rgba(26,20,13,0.06)] border border-[#E5E2DA]">
            <span className="text-[10px] font-bold uppercase tracking-[0.7px] text-[#8A8F9A]">
              LEVEL {activeWeekNum} TEST
            </span>
            <h3 className="mt-1.5 font-display text-lg font-semibold text-[#0B0C0F]">
              10 questions · 15 min
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-[#6B707B]">
              {allWeekModulesDone
                ? "Unlocked! Score 6 or more to pass. Retakes allowed."
                : "Opens after completing all 5 modules. Pass with 6 or more. You can retry."}
            </p>

            {allWeekModulesDone && (
              <button
                type="button"
                onClick={onNavigateQuiz}
                className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-[#FF6B2C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#E8531C] transition cursor-pointer"
              >
                <span>Start level test</span>
                <ArrowRight className="size-3.5" />
              </button>
            )}
          </div>

          {/* Card 3: Materials */}
          <div className="rounded-[24px] bg-white p-6 shadow-[0_8px_24px_rgba(26,20,13,0.06)] border border-[#E5E2DA] space-y-3">
            <h3 className="font-display text-base font-semibold text-[#0B0C0F]">
              Materials
            </h3>

            <div className="divide-y divide-[#EFECE5]">
              {hasUploadedVideo && (
                <button
                  type="button"
                  onClick={() => onNavigateLesson(activeWeekNum)}
                  className="flex w-full items-center justify-between py-2.5 text-left hover:text-[#FF6B2C] transition cursor-pointer"
                >
                  <div>
                    <div className="text-xs font-semibold text-[#0B0C0F]">
                      Recorded Week {activeWeekNum} lesson
                    </div>
                    <div className="text-[11px] text-[#7D828D]">Video walkthrough</div>
                  </div>
                  <Video className="size-4 text-[#FF6B2C] shrink-0" />
                </button>
              )}

              <a
                href="/downloads/ThinkOva-Eight-Week-Curriculum.pdf"
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-between py-2.5 group"
              >
                <div>
                  <div className="text-xs font-semibold text-[#0B0C0F] group-hover:text-[#FF6B2C] transition">
                    Level {activeWeekNum} worksheet
                  </div>
                  <div className="text-[11px] text-[#7D828D]">PDF · 2 pages</div>
                </div>
                <Download className="size-4 text-[#FF6B2C] shrink-0" />
              </a>

              <button
                type="button"
                onClick={() => onNavigateBuildTask(taskInfo.taskId)}
                className="flex w-full items-center justify-between py-2.5 text-left group cursor-pointer"
              >
                <div>
                  <div className="text-xs font-semibold text-[#0B0C0F] group-hover:text-[#FF6B2C] transition">
                    Agent template
                  </div>
                  <div className="text-[11px] text-[#7D828D]">Opens in the builder</div>
                </div>
                <Download className="size-4 text-[#FF6B2C] shrink-0" />
              </button>

              <a
                href="/downloads/ThinkOva-Eight-Week-Curriculum.pdf"
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-between py-2.5 group"
              >
                <div>
                  <div className="text-xs font-semibold text-[#0B0C0F] group-hover:text-[#FF6B2C] transition">
                    Safety checklist
                  </div>
                  <div className="text-[11px] text-[#7D828D]">PDF · 1 page</div>
                </div>
                <Download className="size-4 text-[#FF6B2C] shrink-0" />
              </a>
            </div>
          </div>

          {/* Card 4: Secondary Track Promo */}
          <Link
            href="/courses/robotics-starter"
            className="flex items-center justify-between gap-3 rounded-[24px] bg-white p-4 shadow-[0_8px_24px_rgba(26,20,13,0.06)] border border-[#E5E2DA] hover:border-[#D0CCC2] transition"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="relative size-12 shrink-0 overflow-hidden rounded-xl bg-[#F4F3EE]">
                <Image
                  src="/images/tracks-rover.png"
                  alt="Robotics Starter"
                  fill
                  className="object-contain p-1"
                />
              </div>
              <div className="min-w-0">
                <div className="truncate text-xs font-bold text-[#0B0C0F]">
                  Robotics Starter
                </div>
                <div className="truncate text-[11px] text-[#7D828D]">
                  Starts Sat 6 Dec
                </div>
              </div>
            </div>
            <ChevronRight className="size-4 text-[#5A5F6B] shrink-0" />
          </Link>
        </aside>
      </div>

      {/* Module Preview Modal */}
      <ModulePreviewModal
        module={previewModule?.module || null}
        totalModulesInWeek={currentWeek.modules.length}
        status={previewModule?.status || "active"}
        lockedReason={
          !isActiveWeekUnlocked && blockingWeek !== null
            ? `Complete all modules in Week ${blockingWeek} first to unlock Week ${activeWeekNum}.`
            : undefined
        }
        onClose={() => setPreviewModule(null)}
        onStart={(mod) => {
          setPreviewModule(null);
          if (!isActiveWeekUnlocked) return;
          if (onStartModule) {
            onStartModule(mod);
          } else {
            onNavigateLesson(mod.weekNumber);
          }
        }}
        onWatchVideo={
          isActiveWeekUnlocked && previewModule?.module.moduleNumber === 1
            ? () => {
                const wk = previewModule.module.weekNumber;
                setPreviewModule(null);
                onNavigateLesson(wk);
              }
            : undefined
        }
        videoActionLabel={
          previewModule?.module.moduleNumber === 1
            ? completedVideoWeeks.includes(previewModule.module.weekNumber)
              ? `Rewatch Week ${previewModule.module.weekNumber} lesson video`
              : `Watch Week ${previewModule.module.weekNumber} lesson video`
            : undefined
        }
      />

      {/* Module Guide Modal */}
      <ModuleGuideModal
        isOpen={isGuideOpen}
        onClose={() => setIsGuideOpen(false)}
      />
    </div>
  );
}
