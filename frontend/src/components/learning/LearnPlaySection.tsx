"use client";

import React, { useState, useMemo, useRef } from "react";
import {
  X,
  Check,
  ArrowRight,
  Lightbulb,
  Sparkles,
  FileText,
  Clock,
  Target,
  Map as MapIcon,
  ShieldCheck,
  AlertTriangle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  MODULE_STEP_META,
  RoadmapModule,
  RoadmapStepKey,
} from "@shared/data/roadmap-modules";
import { ThinkoMascot, ThinkoMood } from "./ThinkoMascot";
import type { LearningAttempt, LearningCheckpoint } from "@shared/lib/learning-checkpoint";

interface LearnPlaySectionProps {
  courseTitle: string;
  module: RoadmapModule;
  totalModulesInWeek: number;
  currentTotalXp: number;
  hasNextModule: boolean;
  onBackToMap: () => void;
  onCompleteModule: (module: RoadmapModule, earnedXp: number, firstTryPct: number) => void;
  onNextModule: () => void;
  initialCheckpoint?: LearningCheckpoint;
  managedXp?: number;
  onCheckpoint?: (checkpoint: LearningCheckpoint) => Promise<LearningAttempt>;
}

function ShapeIcon({ shape, size = 22 }: { shape: "triangle" | "circle" | "square" | "star"; size?: number }) {
  if (shape === "triangle") {
    return (
      <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden>
        <path
          d="M14 4L25 23H3L14 4Z"
          fill="#FF6B2C"
          stroke="#0B0C0F"
          strokeWidth="2"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (shape === "circle") {
    return (
      <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden>
        <circle cx="14" cy="14" r="10" fill="#3B82F6" stroke="#0B0C0F" strokeWidth="2" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden>
      <rect x="4" y="4" width="20" height="20" rx="4" fill="#FACC15" stroke="#0B0C0F" strokeWidth="2" />
    </svg>
  );
}

function renderHighlightedBody(body: string, terms: string[]) {
  if (!terms.length) return body;
  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const regex = new RegExp(`(${escaped.join("|")})`, "gi");
  const parts = body.split(regex);
  return parts.map((part, idx) => {
    const isMatch = terms.some((t) => t.toLowerCase() === part.toLowerCase());
    return isMatch ? (
      <span key={idx} className="font-semibold text-[#FF8A4C]">
        {part}
      </span>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    );
  });
}

const STEP_ORDER: RoadmapStepKey[] = ["hook", "learn", "see_it", "play", "check", "keep"];

export function LearnPlaySection({
  courseTitle,
  module,
  totalModulesInWeek,
  currentTotalXp,
  hasNextModule,
  onBackToMap,
  onCompleteModule,
  onNextModule,
  initialCheckpoint,
  managedXp,
  onCheckpoint,
}: LearnPlaySectionProps) {
  const [stepIndex, setStepIndex] = useState(initialCheckpoint?.step ?? 0);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [saveError, setSaveError] = useState("");
  const [hintShown, setHintShown] = useState(false);
  const startedAtRef = useRef<number | null>(null);
  const [elapsedMin, setElapsedMin] = useState<number>(() => Math.max(2, module.durationMin - 3));
  const reportedRef = useRef(false);

  // Step 1: Hook state
  const [hookChoice, setHookChoice] = useState<string | null>(initialCheckpoint?.hook ?? null);

  // Step 2: Learn carousel state
  const [learnCardIdx, setLearnCardIdx] = useState(initialCheckpoint?.learnCardIndex ?? 0);

  // Step 3: See it reveal state
  const [revealedCards, setRevealedCards] = useState<string[]>(initialCheckpoint?.revealedCards ?? []);

  // Step 4: Play mini-game states
  const [ruleChoices, setRuleChoices] = useState<Record<string, "rule" | "ai">>(() => Object.fromEntries(Object.entries(initialCheckpoint?.game ?? {}).filter((entry): entry is [string, "rule" | "ai"] => entry[1] === "rule" || entry[1] === "ai")));
  const [privacyChoices, setPrivacyChoices] = useState<Record<string, "safe" | "private">>(() => Object.fromEntries(Object.entries(initialCheckpoint?.game ?? {}).filter((entry): entry is [string, "safe" | "private"] => entry[1] === "safe" || entry[1] === "private")));
  const [problemChoices, setProblemChoices] = useState<Record<string, string>>(initialCheckpoint?.game ?? {});
  const [pledgeChecks, setPledgeChecks] = useState<Record<number, boolean>>(() => Object.fromEntries(Object.entries(initialCheckpoint?.game ?? {}).filter(([, value]) => value === "yes").map(([key]) => [Number(key), true])));
  // Train & test mini-game state
  const [trainingDeck, setTrainingDeck] = useState<Array<{ id: string; color: "orange" | "blue"; shape: "circle" | "triangle"; label: "Blip" | "Blop" }>>(() => {
    const saved = Object.entries(initialCheckpoint?.game ?? {}).filter(([key]) => key.startsWith("card-")).map(([id, value]) => {
      const [color, shape, label] = value.split(":") as ["orange" | "blue", "circle" | "triangle", "Blip" | "Blop"];
      return { id, color, shape, label };
    });
    return saved.length ? saved : [{ id: "init-1", color: "orange", shape: "circle", label: "Blip" }, { id: "init-2", color: "blue", shape: "triangle", label: "Blop" }];
  });
  const [testRunResult, setTestRunResult] = useState<"pass" | "fail" | null>(() => initialCheckpoint?.game.tested === "yes" ? (trainingDeck.some(card => card.color === "blue" && card.label === "Blip" || card.color === "orange" && card.label === "Blop") ? "pass" : "fail") : null);

  // Step 5: Check quiz state
  const [checkIdx, setCheckIdx] = useState(() => {
    const next = module.check.questions.findIndex(question => initialCheckpoint?.quiz[question.id] !== question.correctId);
    return next < 0 ? Math.max(0, module.check.questions.length - 1) : next;
  });
  const [checkSelections, setCheckSelections] = useState<Record<string, string>>(initialCheckpoint?.quiz ?? {});
  const [firstTryFlags, setFirstTryFlags] = useState<Record<string, boolean>>({});

  const activeStep = STEP_ORDER[stepIndex]!;
  const progressPct = Math.round(((stepIndex + 1) / STEP_ORDER.length) * 100);

  // Compute accuracy on first try
  const firstTryPct = useMemo(() => {
    const total = module.check.questions.length || 1;
    const correctFirst = Object.values(firstTryFlags).filter(Boolean).length;
    return Math.round((correctFirst / total) * 100);
  }, [firstTryFlags, module.check.questions.length]);

  // Determine completion bonus XP display
  const earnedXp = onCheckpoint ? managedXp || module.xpReward : module.xpReward + (firstTryPct === 100 ? 25 : 0);
  const displayXp = currentTotalXp;

  // Dynamic Thinko mood & message
  let thinkoMood: ThinkoMood = "idle";
  let thinkoMessage = module.hook.thinkoNote;

  if (activeStep === "hook") {
    thinkoMood = hookChoice === module.hook.correctId ? "happy" : "idle";
    thinkoMessage = hintShown ? module.hook.retryText : module.hook.thinkoNote;
  } else if (activeStep === "learn") {
    thinkoMood = "idle";
    thinkoMessage = module.learn.thinkoNote;
  } else if (activeStep === "see_it") {
    thinkoMood = revealedCards.length === module.seeIt.cards.length ? "happy" : "thinking";
    thinkoMessage = module.seeIt.thinkoNote;
  } else if (activeStep === "play") {
    thinkoMood = hintShown ? "happy" : "thinking";
    thinkoMessage = hintShown ? module.play.hint : module.play.thinkoNote;
  } else if (activeStep === "check") {
    thinkoMood = hintShown ? "happy" : "thinking";
    thinkoMessage = hintShown ? module.check.hint : module.check.thinkoNote;
  } else {
    thinkoMood = "celebrate";
    thinkoMessage = module.keep.thinkoQuote;
  }

  const goToStep = async (nextIdx: number) => {
    if (savingRef.current) return;
    if (onCheckpoint && nextIdx < stepIndex) return;
    if (onCheckpoint && nextIdx >= stepIndex) {
      savingRef.current = true;
      setSaving(true);
      setSaveError("");
      try {
        const game = module.gameType === "rule-or-ai" ? ruleChoices : module.gameType === "privacy-shield" ? privacyChoices : module.gameType === "problem-picker" ? problemChoices : module.gameType === "map-builder" ? Object.fromEntries(Object.entries(pledgeChecks).filter(([, checked]) => checked).map(([id]) => [id, "yes"])) : { ...Object.fromEntries(trainingDeck.map((card, index) => [`card-${index}`, `${card.color}:${card.shape}:${card.label}`])), ...(testRunResult ? { tested: "yes" } : {}) };
        const result = await onCheckpoint({ step: nextIdx, hook: hookChoice, game, quiz: checkSelections, learnCardIndex: learnCardIdx, revealedCards });
        if (result.completed) {
          reportedRef.current = true;
          onCompleteModule(module, result.xp, firstTryPct);
        }
      } catch (error) {
        setSaveError((error as Error).message);
        return;
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    }
    if (startedAtRef.current === null) {
      startedAtRef.current = Date.now();
    }
    setHintShown(false);
    setStepIndex(Math.min(STEP_ORDER.length - 1, Math.max(0, nextIdx)));
    if (STEP_ORDER[nextIdx] === "keep" && !reportedRef.current) {
      reportedRef.current = true;
      const mins = Math.max(1, Math.round((Date.now() - startedAtRef.current) / 60000));
      setElapsedMin(mins);
      onCompleteModule(module, earnedXp, firstTryPct);
    }
  };

  // Readiness checks for Play step
  const isPlayComplete = (() => {
    if (module.gameType === "rule-or-ai") {
      const items = module.play.ruleOrAiItems || [];
      return items.length > 0 && items.every((i) => ruleChoices[i.id] !== undefined);
    }
    if (module.gameType === "privacy-shield") {
      const items = module.play.privacyItems || [];
      return items.length > 0 && items.every((i) => privacyChoices[i.id] !== undefined);
    }
    if (module.gameType === "problem-picker") {
      const groups = module.play.problemGroups || [];
      return groups.length > 0 && groups.every((g) => Boolean(problemChoices[g.id]));
    }
    if (module.gameType === "map-builder") {
      const pledges = module.play.pledgeItems || [];
      return pledges.length > 0 && pledges.every((_, idx) => pledgeChecks[idx]);
    }
    // train-and-test
    return testRunResult !== null;
  })();

  const handleRunTrainTest = () => {
    const hasBlueBlip = trainingDeck.some((c) => c.color === "blue" && c.label === "Blip");
    const hasOrangeBlop = trainingDeck.some((c) => c.color === "orange" && c.label === "Blop");
    setTestRunResult(hasBlueBlip || hasOrangeBlop ? "pass" : "fail");
  };

  const activeLearnCard = module.learn.cards[learnCardIdx] || module.learn.cards[0]!;
  const activeQuestion = module.check.questions[checkIdx] || module.check.questions[0]!;
  const selectedCheckOption = checkSelections[activeQuestion.id];

  return (
    <div className="space-y-5 animate-fade-in">
      {saving && <p role="status">Saving checkpoint…</p>}
      {saveError && <p role="alert">{saveError}</p>}
      {onCheckpoint && stepIndex < 5 && <button type="button" disabled={saving} className="rounded-full border border-stone-300 bg-white px-4 py-2 text-sm font-medium" onClick={() => void goToStep(stepIndex)}>Save progress</button>}
      {/* Breadcrumb & Page Title */}
      <div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#6B707B]">
          <button
            type="button"
            onClick={onBackToMap}
            className="hover:text-[#0B0C0F] hover:underline cursor-pointer"
          >
            My learning
          </button>
          <span>/</span>
          <button
            type="button"
            onClick={onBackToMap}
            className="hover:text-[#0B0C0F] hover:underline cursor-pointer"
          >
            {courseTitle}
          </button>
          <span>/</span>
          <span className="font-semibold text-[#0B0C0F]">Week {module.weekNumber}</span>
        </div>
        <h1 className="mt-2 font-display text-[30px] sm:text-[34px] font-semibold tracking-tight text-[#0B0C0F]">
          Learn &amp; Play
        </h1>
      </div>

      {/* Main White Card Shell */}
      <div className="rounded-[28px] border border-[#E5E2DA] bg-white p-5 sm:p-8 shadow-[0_12px_36px_rgba(26,20,13,0.06)]">
        {/* Card Header */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <span className="text-[11px] font-bold uppercase tracking-[0.7px] text-[#FF6B2C]">
              LEVEL {module.weekNumber} · WEEK {module.weekNumber}
            </span>
            <h2 className="mt-1 font-display text-[22px] sm:text-[26px] font-semibold text-[#0B0C0F] tracking-tight">
              {module.title}
            </h2>
            <p className="mt-0.5 text-xs text-[#6B707B]">
              Module {module.moduleNumber} of {totalModulesInWeek} · {module.durationMin} min
            </p>
          </div>
        </div>

        {/* Progress Bar + Close + XP Pill */}
        <div className="mt-5 flex items-center gap-3">
          <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-[#EFECE5]">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#FF8A4C] to-[#FF6026] transition-all duration-500 ease-out"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <button
            type="button"
            onClick={onBackToMap}
            aria-label="Exit to road map"
            className="flex size-8 shrink-0 items-center justify-center rounded-full border border-[#E5E2DA] text-[#5A5F6B] hover:bg-[#F5F3EE] hover:text-[#0B0C0F] transition cursor-pointer"
          >
            <X className="size-4" />
          </button>
          <div className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#F5DEAA] bg-[#FFF8E6] px-3 py-1.5 text-xs font-bold text-[#9A6300]">
            <Sparkles className="size-3.5 text-[#D97706]" />
            <span>+ {displayXp} XP</span>
          </div>
        </div>

        {/* 3-Column Interactive Stage */}
        <div className="mt-7 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* LEFT: 6-step vertical stepper */}
          <aside className="lg:col-span-3 space-y-1.5">
            <div className="mb-3 px-1">
              <div className="text-[11px] font-bold text-[#FF6B2C]">
                Module {module.moduleNumber} of {totalModulesInWeek}
              </div>
              <div className="mt-0.5 text-sm font-semibold text-[#0B0C0F] leading-snug">
                {module.title}
              </div>
            </div>

            <div className="flex lg:flex-col gap-1.5 overflow-x-auto pb-1 lg:pb-0">
              {MODULE_STEP_META.map((s, idx) => {
                const isDone = idx < stepIndex || activeStep === "keep" && idx < 5;
                const isCurrent = idx === stepIndex;
                const canJump = onCheckpoint ? idx === stepIndex : idx <= stepIndex;
                return (
                  <button
                    key={s.key}
                    type="button"
                    disabled={!canJump}
                    onClick={() => canJump && goToStep(idx)}
                    className={cn(
                      "flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs transition",
                      isCurrent
                        ? "border border-[#E5E2DA] bg-white font-semibold text-[#0B0C0F] shadow-xs"
                        : isDone
                        ? "text-[#2B2E36] hover:bg-[#FAF9F5] cursor-pointer"
                        : "text-[#9A9FA9] cursor-default"
                    )}
                  >
                    <span
                      className={cn(
                        "flex size-6 shrink-0 items-center justify-center rounded-lg text-[11px] font-bold transition",
                        isDone
                          ? "bg-[#16A34A] text-white"
                          : isCurrent
                          ? "bg-[#FF6B2C] text-white shadow-xs"
                          : "bg-[#EFECE5] text-[#8A8F9A]"
                      )}
                    >
                      {isDone ? <Check className="size-3.5 stroke-[2.5]" /> : s.number}
                    </span>
                    <span className="truncate">
                      {s.key === "play" ? `Play · ${module.gameLabel}` : s.title}
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* CENTER: Active Step Content */}
          <div className="lg:col-span-6 min-h-[340px] flex flex-col">
            {/* STEP 1: HOOK */}
            {activeStep === "hook" && (
              <div className="flex flex-1 flex-col justify-between space-y-6">
                <div className="space-y-5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#FF6B2C]">
                    Hook · Thinko asks
                  </span>

                  {/* Mascot + Speech Bubble Question */}
                  <div className="flex flex-col sm:flex-row items-center gap-4">
                    <ThinkoMascot mood={thinkoMood} size={78} />
                    <div className="flex-1 rounded-2xl border-2 border-[#0B0C0F] bg-white px-5 py-4 text-sm sm:text-[15px] font-medium leading-snug text-[#0B0C0F] shadow-[3px_3px_0_#0B0C0F]">
                      {module.hook.question}
                    </div>
                  </div>

                  {/* Optional Pattern Sequence */}
                  {module.hook.sequence && (
                    <div className="flex items-center justify-center gap-3 pt-2">
                      {module.hook.sequence.map((shape, idx) => (
                        <div
                          key={idx}
                          className="flex size-11 items-center justify-center rounded-xl border border-[#E5E2DA] bg-[#FAF9F5]"
                        >
                          <ShapeIcon shape={shape} />
                        </div>
                      ))}
                      <div className="flex size-11 items-center justify-center rounded-xl border-2 border-dashed border-[#0B0C0F] bg-white text-lg font-bold text-[#0B0C0F]">
                        ?
                      </div>
                    </div>
                  )}

                  {/* 3 Selectable Answer Cards */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                    {module.hook.options.map((opt) => {
                      const isSelected = hookChoice === opt.id;
                      const isCorrect = opt.id === module.hook.correctId;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setHookChoice(opt.id)}
                          className={cn(
                            "flex flex-col items-center justify-center gap-2 rounded-2xl border-2 p-4 text-center text-xs font-semibold transition cursor-pointer",
                            isSelected && isCorrect
                              ? "border-[#16A34A] bg-[#ECFDF3] text-[#14532D]"
                              : isSelected && !isCorrect
                              ? "border-[#FF6B2C] bg-[#FFF4EE] text-[#7A2E0E]"
                              : "border-[#E5E2DA] bg-white text-[#0B0C0F] hover:border-[#0B0C0F]"
                          )}
                        >
                          {opt.shape ? (
                            <ShapeIcon shape={opt.shape} size={28} />
                          ) : (
                            <span className="text-2xl">{opt.emoji}</span>
                          )}
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Instant feedback */}
                  {hookChoice && (
                    <div
                      className={cn(
                        "rounded-2xl border px-4 py-3 text-xs leading-relaxed",
                        hookChoice === module.hook.correctId
                          ? "border-[#BBF7D0] bg-[#F0FDF4] text-[#166534]"
                          : "border-[#FED7AA] bg-[#FFF7ED] text-[#9A3412]"
                      )}
                    >
                      {hookChoice === module.hook.correctId
                        ? module.hook.successText
                        : module.hook.retryText}
                    </div>
                  )}
                </div>

                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    disabled={!hookChoice}
                    onClick={() => goToStep(1)}
                    className={cn(
                      "inline-flex min-w-[200px] items-center justify-center gap-2 rounded-full px-7 py-3.5 text-sm font-semibold transition",
                      hookChoice
                        ? "bg-gradient-to-b from-[#FF8144] to-[#F4581C] text-white shadow-[0_8px_24px_rgba(255,107,44,0.35)] hover:brightness-105 cursor-pointer"
                        : "bg-[#E9E6DE] text-[#8A8F9A] cursor-not-allowed"
                    )}
                  >
                    <span>Continue</span>
                    <ArrowRight className="size-4" />
                  </button>
                </div>
              </div>
            )}

            {/* STEP 2: LEARN */}
            {activeStep === "learn" && (
              <div className="flex flex-1 flex-col justify-between space-y-6">
                <div className="space-y-4">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#FF6B2C]">
                    Learn · {learnCardIdx + 1} of {module.learn.cards.length}
                  </span>

                  {/* Dark Featured Idea Card matching Figma Image 4 right */}
                  <div className="relative overflow-hidden rounded-[24px] bg-[#0B0C0F] p-6 sm:p-8 text-white shadow-md">
                    <div
                      aria-hidden
                      className="pointer-events-none absolute inset-0 bg-topo-dark opacity-30"
                    />
                    <div className="relative z-10">
                      <div className="flex items-start justify-between gap-4">
                        <span className="text-xs font-semibold text-[#FF8A4C]">
                          {activeLearnCard.eyebrow}
                        </span>
                        <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-white text-[#0B0C0F] shadow-sm">
                          <Lightbulb className="size-5 text-[#D97706]" />
                        </div>
                      </div>

                      <h3 className="mt-2 font-display text-xl sm:text-2xl font-semibold leading-snug text-white">
                        {activeLearnCard.title}
                      </h3>

                      <p className="mt-3 text-sm leading-relaxed text-white/80">
                        {renderHighlightedBody(
                          activeLearnCard.body,
                          activeLearnCard.highlightTerms
                        )}
                      </p>

                      <div className="mt-5 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3.5 py-1.5 text-xs">
                        <span className="font-bold text-[#FF8A4C]">
                          {activeLearnCard.pillLabel}
                        </span>
                        <span className="text-white/85">{activeLearnCard.pillText}</span>
                      </div>
                    </div>
                  </div>

                  {/* Pagination dots */}
                  <div className="flex items-center justify-center gap-2">
                    {module.learn.cards.map((_, idx) => (
                      <button
                        key={idx}
                        type="button"
                        aria-label={`View idea ${idx + 1}`}
                        onClick={() => setLearnCardIdx(idx)}
                        className={cn(
                          "h-2 rounded-full transition-all cursor-pointer",
                          idx === learnCardIdx
                            ? "w-6 bg-[#0B0C0F]"
                            : "w-2 bg-[#D6D3CB] hover:bg-[#A6A298]"
                        )}
                      />
                    ))}
                  </div>
                </div>

                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (learnCardIdx < module.learn.cards.length - 1) {
                        setLearnCardIdx((i) => i + 1);
                      } else {
                        goToStep(2);
                      }
                    }}
                    className="inline-flex min-w-[200px] items-center justify-center gap-2 rounded-full bg-gradient-to-b from-[#FF8144] to-[#F4581C] px-7 py-3.5 text-sm font-semibold text-white shadow-[0_8px_24px_rgba(255,107,44,0.35)] hover:brightness-105 cursor-pointer"
                  >
                    <span>
                      {learnCardIdx < module.learn.cards.length - 1
                        ? "Next idea"
                        : "See an example"}
                    </span>
                    <ArrowRight className="size-4" />
                  </button>
                </div>
              </div>
            )}

            {/* STEP 3: SEE IT */}
            {activeStep === "see_it" && (
              <div className="flex flex-1 flex-col justify-between space-y-6">
                <div className="space-y-4">
                  <div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#FF6B2C]">
                      See it · worked example
                    </span>
                    <h3 className="mt-1 font-display text-2xl font-semibold text-[#0B0C0F] tracking-tight">
                      {module.seeIt.title}
                    </h3>
                    <p className="mt-1 text-xs text-[#6B707B]">
                      {module.seeIt.subtitle}
                    </p>
                  </div>

                  {/* 3 Interactive Reveal Cards matching Figma Image 5 right */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {module.seeIt.cards.map((card) => {
                      const isOpen = revealedCards.includes(card.id);
                      const pillClasses =
                        card.pillColor === "pink"
                          ? "bg-[#FCE7F3] text-[#BE185D]"
                          : card.pillColor === "green"
                          ? "bg-[#DCFCE7] text-[#15803D]"
                          : card.pillColor === "blue"
                          ? "bg-[#DBEAFE] text-[#1D4ED8]"
                          : "bg-[#FFEDE4] text-[#C2410C]";

                      return (
                        <button
                          key={card.id}
                          type="button"
                          onClick={() =>
                            setRevealedCards((prev) =>
                              prev.includes(card.id) ? prev : [...prev, card.id]
                            )
                          }
                          className={cn(
                            "flex flex-col items-center justify-between rounded-2xl border-2 p-4 text-center transition min-h-[190px] cursor-pointer",
                            isOpen
                              ? "border-[#0B0C0F] bg-white shadow-[3px_3px_0_#0B0C0F]"
                              : "border-[#E5E2DA] bg-[#FAF9F5] hover:border-[#FF6B2C]"
                          )}
                        >
                          <div className="flex size-12 items-center justify-center rounded-2xl bg-[#F4F2EC] text-2xl">
                            {card.emoji}
                          </div>

                          <div className="mt-3 space-y-1.5">
                            <h4 className="text-xs font-bold text-[#0B0C0F]">
                              {card.title}
                            </h4>
                            <p className="text-[11px] leading-relaxed text-[#5A5F6B]">
                              {isOpen ? card.revealDetail : card.summary}
                            </p>
                          </div>

                          <span
                            className={cn(
                              "mt-3 inline-block rounded-full px-2.5 py-0.5 text-[10px] font-bold",
                              pillClasses
                            )}
                          >
                            {isOpen ? "Revealed ✓" : card.pill}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    onClick={() => goToStep(3)}
                    className="inline-flex min-w-[200px] items-center justify-center gap-2 rounded-full bg-gradient-to-b from-[#FF8144] to-[#F4581C] px-7 py-3.5 text-sm font-semibold text-white shadow-[0_8px_24px_rgba(255,107,44,0.35)] hover:brightness-105 cursor-pointer"
                  >
                    <span>Let us play</span>
                    <ArrowRight className="size-4" />
                  </button>
                </div>
              </div>
            )}

            {/* STEP 4: PLAY */}
            {activeStep === "play" && (
              <div className="flex flex-1 flex-col justify-between space-y-5">
                <div className="space-y-4">
                  <div className="overflow-hidden rounded-2xl border-2 border-[#0B0C0F] bg-white shadow-[4px_4px_0_#0B0C0F]">
                    {/* Mini-game Top Bar (matching Image 6 left) */}
                    <div className="flex items-center justify-between bg-[#0B0C0F] px-4 py-2.5 text-white">
                      <div className="flex items-center gap-2 text-xs font-semibold">
                        <span className="flex size-5 items-center justify-center rounded-md bg-[#FF6B2C] text-[10px] font-bold">
                          P
                        </span>
                        <span>{module.play.title}</span>
                      </div>
                      <span className="text-[11px] text-white/60">Mini game</span>
                    </div>

                    <div className="p-4 sm:p-5 space-y-4">
                      <p className="text-xs text-[#5A5F6B]">{module.play.instruction}</p>

                      {/* GAME A: Rule or AI */}
                      {module.gameType === "rule-or-ai" && (
                        <div className="space-y-2.5">
                          {(module.play.ruleOrAiItems || []).map((item) => {
                            const picked = ruleChoices[item.id];
                            const isRight = picked === item.answer;
                            return (
                              <div
                                key={item.id}
                                className="rounded-xl border border-[#E5E2DA] bg-[#FAF9F5] p-3"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-xs font-semibold text-[#0B0C0F]">
                                    {item.label}
                                  </span>
                                  <div className="flex items-center gap-1.5">
                                    {(["rule", "ai"] as const).map((choice) => (
                                      <button
                                        key={choice}
                                        type="button"
                                        onClick={() =>
                                          setRuleChoices((prev) => ({
                                            ...prev,
                                            [item.id]: choice,
                                          }))
                                        }
                                        className={cn(
                                          "rounded-full px-3 py-1 text-[11px] font-bold transition cursor-pointer",
                                          picked === choice
                                            ? picked === item.answer
                                              ? "bg-[#16A34A] text-white"
                                              : "bg-[#FF6B2C] text-white"
                                            : "border border-[#D8D4CC] bg-white text-[#2B2E36] hover:border-[#0B0C0F]"
                                        )}
                                      >
                                        {choice === "rule" ? "Rule" : "AI"}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                                {picked && (
                                  <p
                                    className={cn(
                                      "mt-2 text-[11px]",
                                      isRight ? "text-[#15803D]" : "text-[#C2410C]"
                                    )}
                                  >
                                    {isRight ? "✓ Nice! " : "Good try — "}
                                    {item.why}
                                  </p>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {/* GAME B: Train and Test (Blip vs Blop) */}
                      {module.gameType === "train-and-test" && (
                        <div className="space-y-4">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[11px] font-bold text-[#5A5F6B] mr-1">
                              Add training card:
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setTestRunResult(null);
                                setTrainingDeck((d) => [
                                  ...d,
                                  {
                                    id: `b-${d.length}`,
                                    color: "blue",
                                    shape: "circle",
                                    label: "Blip",
                                  },
                                ]);
                              }}
                              className="rounded-full border border-[#D8D4CC] bg-white px-3 py-1 text-[11px] font-semibold hover:border-[#0B0C0F] cursor-pointer"
                            >
                              + Blue Circle (Blip)
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setTestRunResult(null);
                                setTrainingDeck((d) => [
                                  ...d,
                                  {
                                    id: `o-${d.length}`,
                                    color: "orange",
                                    shape: "triangle",
                                    label: "Blop",
                                  },
                                ]);
                              }}
                              className="rounded-full border border-[#D8D4CC] bg-white px-3 py-1 text-[11px] font-semibold hover:border-[#0B0C0F] cursor-pointer"
                            >
                              + Orange Triangle (Blop)
                            </button>
                          </div>

                          <div className="flex flex-wrap gap-2">
                            {trainingDeck.map((c) => (
                              <div
                                key={c.id}
                                className="flex items-center gap-2 rounded-xl border border-[#E5E2DA] bg-[#FAF9F5] px-3 py-2 text-[11px] font-semibold"
                              >
                                <span
                                  className={cn(
                                    "size-3.5 inline-block",
                                    c.shape === "circle" ? "rounded-full" : "rotate-45 rounded-[2px]",
                                    c.color === "orange" ? "bg-[#FF6B2C]" : "bg-[#3B82F6]"
                                  )}
                                />
                                <span>{c.label}</span>
                              </div>
                            ))}
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-[#0B0C0F] bg-[#FFF8F4] p-3">
                            <div className="flex items-center gap-2.5 text-xs">
                              <span className="size-5 rounded-full bg-[#3B82F6] inline-block border border-[#0B0C0F]" />
                              <div>
                                <div className="font-bold text-[#0B0C0F]">
                                  Test card: Blue Circle
                                </div>
                                <div className="text-[11px] text-[#5A5F6B]">
                                  Rule: Circles are Blips!
                                </div>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={handleRunTrainTest}
                              className="rounded-full bg-[#0B0C0F] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#23252C] cursor-pointer"
                            >
                              Run test
                            </button>
                          </div>

                          {testRunResult && (
                            <div
                              className={cn(
                                "flex items-start gap-2 rounded-xl border p-3 text-xs",
                                testRunResult === "pass"
                                  ? "border-[#BBF7D0] bg-[#F0FDF4] text-[#166534]"
                                  : "border-[#FED7AA] bg-[#FFF7ED] text-[#9A3412]"
                              )}
                            >
                              {testRunResult === "pass" ? (
                                <ShieldCheck className="size-4 shrink-0 mt-0.5" />
                              ) : (
                                <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                              )}
                              <span>
                                {testRunResult === "pass"
                                  ? "Passed! Because you added balanced colour examples, your AI guessed Blip correctly."
                                  : "Oops — your AI got tricked! Because Blips were only orange before, it guessed Blop. Try adding a Blue Circle (Blip) and test again!"}
                              </span>
                            </div>
                          )}
                        </div>
                      )}

                      {/* GAME C: Problem Picker */}
                      {module.gameType === "problem-picker" && (
                        <div className="space-y-3">
                          {(module.play.problemGroups || []).map((group) => (
                            <div key={group.id} className="space-y-1.5">
                              <div className="text-[11px] font-bold text-[#0B0C0F]">
                                {group.label}
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                {group.choices.map((c) => {
                                  const selected = problemChoices[group.id] === c.id;
                                  return (
                                    <button
                                      key={c.id}
                                      type="button"
                                      onClick={() =>
                                        setProblemChoices((prev) => ({
                                          ...prev,
                                          [group.id]: c.id,
                                        }))
                                      }
                                      className={cn(
                                        "rounded-xl border px-3 py-2 text-left text-[11px] font-medium transition cursor-pointer",
                                        selected
                                          ? "border-[#FF6B2C] bg-[#FFF4EE] text-[#0B0C0F] font-semibold"
                                          : "border-[#E5E2DA] bg-[#FAF9F5] text-[#4B505C] hover:border-[#0B0C0F]"
                                      )}
                                    >
                                      {c.text}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* GAME D: Privacy Shield */}
                      {module.gameType === "privacy-shield" && (
                        <div className="space-y-2.5">
                          {(module.play.privacyItems || []).map((item) => {
                            const picked = privacyChoices[item.id];
                            const isRight = picked === item.answer;
                            return (
                              <div
                                key={item.id}
                                className="rounded-xl border border-[#E5E2DA] bg-[#FAF9F5] p-3"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-xs font-medium text-[#0B0C0F]">
                                    {item.prompt}
                                  </span>
                                  <div className="flex items-center gap-1.5">
                                    {(["safe", "private"] as const).map((choice) => (
                                      <button
                                        key={choice}
                                        type="button"
                                        onClick={() =>
                                          setPrivacyChoices((prev) => ({
                                            ...prev,
                                            [item.id]: choice,
                                          }))
                                        }
                                        className={cn(
                                          "rounded-full px-3 py-1 text-[11px] font-bold transition cursor-pointer",
                                          picked === choice
                                            ? picked === item.answer
                                              ? "bg-[#16A34A] text-white"
                                              : "bg-[#FF6B2C] text-white"
                                            : "border border-[#D8D4CC] bg-white text-[#2B2E36] hover:border-[#0B0C0F]"
                                        )}
                                      >
                                        {choice === "safe" ? "Safe" : "Private"}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                                {picked && (
                                  <p
                                    className={cn(
                                      "mt-2 text-[11px]",
                                      isRight ? "text-[#15803D]" : "text-[#C2410C]"
                                    )}
                                  >
                                    {isRight ? "✓ Right! " : "Watch out — "}
                                    {item.why}
                                  </p>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {/* GAME E: Safety Pledge / Map Builder */}
                      {module.gameType === "map-builder" && (
                        <div className="space-y-2.5">
                          {(module.play.pledgeItems || []).map((pledge, idx) => {
                            const checked = Boolean(pledgeChecks[idx]);
                            return (
                              <button
                                key={idx}
                                type="button"
                                onClick={() =>
                                  setPledgeChecks((prev) => ({ ...prev, [idx]: !prev[idx] }))
                                }
                                className={cn(
                                  "flex w-full items-start gap-3 rounded-xl border p-3 text-left text-xs transition cursor-pointer",
                                  checked
                                    ? "border-[#16A34A] bg-[#F0FDF4] text-[#14532D] font-medium"
                                    : "border-[#E5E2DA] bg-[#FAF9F5] text-[#2B2E36] hover:border-[#0B0C0F]"
                                )}
                              >
                                <span
                                  className={cn(
                                    "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border transition",
                                    checked
                                      ? "border-[#16A34A] bg-[#16A34A] text-white"
                                      : "border-[#C7C3BA] bg-white"
                                  )}
                                >
                                  {checked && <Check className="size-3.5 stroke-[3]" />}
                                </span>
                                <span>{pledge}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex justify-center pt-1">
                  <button
                    type="button"
                    disabled={!isPlayComplete}
                    onClick={() => goToStep(4)}
                    className={cn(
                      "inline-flex min-w-[200px] items-center justify-center gap-2 rounded-full px-7 py-3.5 text-sm font-semibold transition",
                      isPlayComplete
                        ? "bg-gradient-to-b from-[#FF8144] to-[#F4581C] text-white shadow-[0_8px_24px_rgba(255,107,44,0.35)] hover:brightness-105 cursor-pointer"
                        : "bg-[#E9E6DE] text-[#8A8F9A] cursor-not-allowed"
                    )}
                  >
                    <span>Quick check</span>
                    <ArrowRight className="size-4" />
                  </button>
                </div>
              </div>
            )}

            {/* STEP 5: CHECK */}
            {activeStep === "check" && (
              <div className="flex flex-1 flex-col justify-between space-y-5">
                <div className="space-y-4">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#FF6B2C]">
                    Check · Question {checkIdx + 1} of {module.check.questions.length}
                  </span>

                  <h3 className="font-display text-lg sm:text-xl font-semibold text-[#0B0C0F] leading-snug">
                    {activeQuestion.question}
                  </h3>

                  <div className="space-y-2.5">
                    {activeQuestion.options.map((opt) => {
                      const picked = selectedCheckOption === opt.id;
                      const isCorrect = opt.id === activeQuestion.correctId;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            if (firstTryFlags[activeQuestion.id] === undefined) {
                              setFirstTryFlags((prev) => ({
                                ...prev,
                                [activeQuestion.id]: opt.id === activeQuestion.correctId,
                              }));
                            }
                            setCheckSelections((prev) => ({
                              ...prev,
                              [activeQuestion.id]: opt.id,
                            }));
                          }}
                          className={cn(
                            "flex w-full items-center gap-3 rounded-2xl border-2 px-4 py-3.5 text-left text-xs sm:text-sm font-medium transition cursor-pointer",
                            picked && isCorrect
                              ? "border-[#16A34A] bg-[#F0FDF4] text-[#14532D]"
                              : picked && !isCorrect
                              ? "border-[#FF6B2C] bg-[#FFF4EE] text-[#7A2E0E]"
                              : "border-[#E5E2DA] bg-white text-[#0B0C0F] hover:border-[#0B0C0F]"
                          )}
                        >
                          <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-current text-[11px] font-bold uppercase">
                            {opt.id}
                          </span>
                          <span>{opt.text}</span>
                        </button>
                      );
                    })}
                  </div>

                  {selectedCheckOption && (
                    <div
                      className={cn(
                        "rounded-2xl border px-4 py-3 text-xs leading-relaxed",
                        selectedCheckOption === activeQuestion.correctId
                          ? "border-[#BBF7D0] bg-[#F0FDF4] text-[#166534]"
                          : "border-[#FED7AA] bg-[#FFF7ED] text-[#9A3412]"
                      )}
                    >
                      <strong>
                        {selectedCheckOption === activeQuestion.correctId
                          ? "Spot on! "
                          : "Not quite — "}
                      </strong>
                      {activeQuestion.explanation}
                    </div>
                  )}
                </div>

                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    disabled={selectedCheckOption !== activeQuestion.correctId}
                    onClick={() => {
                      if (checkIdx < module.check.questions.length - 1) {
                        setCheckIdx((i) => i + 1);
                      } else {
                        goToStep(5);
                      }
                    }}
                    className={cn(
                      "inline-flex min-w-[200px] items-center justify-center gap-2 rounded-full px-7 py-3.5 text-sm font-semibold transition",
                      selectedCheckOption === activeQuestion.correctId
                        ? "bg-gradient-to-b from-[#FF8144] to-[#F4581C] text-white shadow-[0_8px_24px_rgba(255,107,44,0.35)] hover:brightness-105 cursor-pointer"
                        : "bg-[#E9E6DE] text-[#8A8F9A] cursor-not-allowed"
                    )}
                  >
                    <span>
                      {checkIdx < module.check.questions.length - 1
                        ? "Next question"
                        : "Save & finish"}
                    </span>
                    <ArrowRight className="size-4" />
                  </button>
                </div>
              </div>
            )}

            {/* STEP 6: KEEP (Completion Celebration matching Image 6 right) */}
            {activeStep === "keep" && (
              <div className="flex flex-1 flex-col items-center justify-between space-y-5 text-center">
                <div className="flex flex-col items-center">
                  <ThinkoMascot mood="celebrate" size={96} />
                  <span className="mt-1 text-[11px] font-bold uppercase tracking-wider text-[#FF6B2C]">
                    Module {module.moduleNumber} complete
                  </span>
                  <h3 className="mt-1 font-display text-2xl sm:text-[28px] font-bold text-[#0B0C0F] tracking-tight">
                    {module.keep.headline}
                  </h3>
                </div>

                {/* 3 Stat Cards */}
                <div className="grid w-full grid-cols-3 gap-2.5">
                  <div className="overflow-hidden rounded-2xl border border-[#F2C94C] bg-[#FFFBEB]">
                    <div className="bg-[#F59E0B] py-1 text-[10px] font-bold text-white">
                      XP earned
                    </div>
                    <div className="flex items-center justify-center gap-1 py-2.5 text-sm font-bold text-[#9A6300]">
                      <Sparkles className="size-3.5" />+{earnedXp}
                    </div>
                  </div>
                  <div className="overflow-hidden rounded-2xl border border-[#86EFAC] bg-[#F0FDF4]">
                    <div className="bg-[#16A34A] py-1 text-[10px] font-bold text-white">
                      {onCheckpoint ? "Quiz verified" : "First try"}
                    </div>
                    <div className="flex items-center justify-center gap-1 py-2.5 text-sm font-bold text-[#166534]">
                      <Target className="size-3.5" />
                      {onCheckpoint ? "Passed" : `${firstTryPct}%`}
                    </div>
                  </div>
                  <div className="overflow-hidden rounded-2xl border border-[#93C5FD] bg-[#EFF6FF]">
                    <div className="bg-[#2563EB] py-1 text-[10px] font-bold text-white">
                      Module time
                    </div>
                    <div className="flex items-center justify-center gap-1 py-2.5 text-sm font-bold text-[#1D4ED8]">
                      <Clock className="size-3.5" />
                      {elapsedMin} min
                    </div>
                  </div>
                </div>

                {/* Work to keep Card */}
                <div className="w-full rounded-2xl border border-[#E5E2DA] bg-[#FAF9F5] p-4 text-left space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="flex size-7 items-center justify-center rounded-lg bg-[#FFEDE4] text-[#FF6B2C]">
                      <FileText className="size-4" />
                    </span>
                    <div>
                      <div className="text-xs font-bold text-[#0B0C0F]">Work to keep</div>
                      <div className="text-[11px] text-[#6B707B]">
                        {module.artifactName}{onCheckpoint ? " · module checkpoint saved" : " · saved to My work"}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1.5 pt-1">
                    {module.keep.summaryItems.map((item, idx) => (
                      <div
                        key={idx}
                        className="rounded-xl bg-[#EFECE5] px-3 py-2 text-[11px] text-[#2B2E36]"
                      >
                        <strong
                          className={cn(
                            "mr-1 font-bold",
                            item.tone === "red"
                              ? "text-[#DC2626]"
                              : item.tone === "green"
                              ? "text-[#15803D]"
                              : "text-[#C2410C]"
                          )}
                        >
                          {item.label}:
                        </strong>
                        {item.value}
                      </div>
                    ))}
                  </div>
                </div>

                <p className="text-xs text-[#5A5F6B] italic">
                  Thinko: &ldquo;{module.keep.thinkoQuote}&rdquo;
                </p>

                {/* Bottom Action Row */}
                <div className="flex w-full items-center justify-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={onBackToMap}
                    className="inline-flex items-center gap-2 rounded-full border border-[#E5E2DA] bg-white px-5 py-3 text-xs font-semibold text-[#0B0C0F] hover:bg-[#F5F3EE] transition cursor-pointer"
                  >
                    <MapIcon className="size-4" />
                    <span>Map</span>
                  </button>

                  <button
                    type="button"
                    onClick={hasNextModule ? onNextModule : onBackToMap}
                    className="inline-flex flex-1 max-w-[240px] items-center justify-center gap-2 rounded-full bg-gradient-to-b from-[#FF8144] to-[#F4581C] px-6 py-3 text-xs sm:text-sm font-semibold text-white shadow-[0_8px_24px_rgba(255,107,44,0.35)] hover:brightness-105 cursor-pointer"
                  >
                    <span>{hasNextModule ? "Next module" : "Back to road map"}</span>
                    <ArrowRight className="size-4" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* RIGHT: Thinko Coach Sidebar */}
          <aside className="lg:col-span-3 flex flex-col items-center space-y-3">
            <ThinkoMascot mood={thinkoMood} size={74} />

            <div className="w-full rounded-2xl border-2 border-[#0B0C0F] bg-white p-3.5 text-xs leading-relaxed text-[#0B0C0F] shadow-[3px_3px_0_#0B0C0F]">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[#FF6B2C] mb-1">
                Thinko
              </div>
              {thinkoMessage}
            </div>

            {(activeStep === "play" || activeStep === "check") && !hintShown && (
              <button
                type="button"
                onClick={() => setHintShown(true)}
                className="flex w-full items-center justify-center gap-1.5 rounded-full bg-[#0B0C0F] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#23252C] transition cursor-pointer"
              >
                <Lightbulb className="size-3.5 text-[#FBBF24]" />
                <span>Stuck? Get a hint</span>
              </button>
            )}

            <div className="w-full rounded-2xl border border-[#E5E2DA] bg-[#FAF9F5] p-3.5 text-xs">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8A8F9A]">
                You will make
              </div>
              <div className="mt-1 font-semibold text-[#0B0C0F]">
                {module.artifactName}
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
