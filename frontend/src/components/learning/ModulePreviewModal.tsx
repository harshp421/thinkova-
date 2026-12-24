"use client";

import React, { useEffect } from "react";
import { X, Clock, Gamepad2, Sparkles, FileText, ArrowRight, Lock, RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import { MODULE_STEP_META, RoadmapModule } from "@shared/data/roadmap-modules";

interface ModulePreviewModalProps {
  module: RoadmapModule | null;
  totalModulesInWeek: number;
  status: "completed" | "active" | "locked";
  onClose: () => void;
  onStart: (module: RoadmapModule) => void;
  videoActionLabel?: string;
  onWatchVideo?: () => void;
}

export function ModulePreviewModal({
  module,
  totalModulesInWeek,
  status,
  onClose,
  onStart,
  videoActionLabel,
  onWatchVideo,
}: ModulePreviewModalProps) {
  useEffect(() => {
    if (!module) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [module, onClose]);

  if (!module) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[2px] p-4 animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="module-preview-title"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-[460px] rounded-[28px] bg-white p-6 sm:p-7 shadow-[0_24px_64px_rgba(11,12,15,0.28)] border border-[#E6E3DC]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Close button */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close module preview"
          className="absolute right-5 top-5 flex size-8 items-center justify-center rounded-full border border-[#E6E3DC] text-[#5A5F6B] hover:bg-[#F5F3EE] hover:text-[#0B0C0F] transition cursor-pointer"
        >
          <X className="size-4" />
        </button>

        {/* Eyebrow & Title */}
        <div className="pr-10">
          <span className="text-[11px] font-bold uppercase tracking-[0.66px] text-[#FF6B2C]">
            Module {module.moduleNumber} of {totalModulesInWeek}
          </span>
          <h3
            id="module-preview-title"
            className="mt-1 font-display text-[22px] sm:text-[24px] font-semibold leading-tight text-[#0B0C0F] tracking-tight"
          >
            {module.title}
          </h3>
        </div>

        {/* Meta chips */}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E6E3DC] bg-[#FAF9F5] px-3 py-1 text-xs font-medium text-[#3F434D]">
            <Clock className="size-3.5 text-[#5A5F6B]" />
            {module.durationMin} min
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E6E3DC] bg-[#FAF9F5] px-3 py-1 text-xs font-medium text-[#3F434D]">
            <Gamepad2 className="size-3.5 text-[#FF6B2C]" />
            Game: {module.gameLabel}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#F5DEAA] bg-[#FFF8E6] px-3 py-1 text-xs font-semibold text-[#9A6300]">
            <Sparkles className="size-3.5 text-[#D97706]" />
            +{module.xpReward} XP
          </span>
        </div>

        {/* 6-step grid (Play highlighted in dark ink like Figma) */}
        <div className="mt-5 grid grid-cols-2 sm:grid-cols-3 gap-2.5">
          {MODULE_STEP_META.map((step) => {
            const isPlay = step.key === "play";
            return (
              <div
                key={step.key}
                className={cn(
                  "rounded-2xl border p-3 transition",
                  isPlay
                    ? "bg-[#0B0C0F] border-[#0B0C0F] text-white shadow-sm"
                    : "bg-white border-[#E6E3DC] text-[#0B0C0F]"
                )}
              >
                <div
                  className={cn(
                    "text-[10px] font-bold",
                    isPlay ? "text-white/55" : "text-[#8A8F9A]"
                  )}
                >
                  {step.number}
                </div>
                <div className="mt-0.5 text-[13px] font-semibold leading-snug">
                  {step.title}
                </div>
                <div
                  className={cn(
                    "mt-0.5 text-[11px] leading-tight",
                    isPlay ? "text-white/70" : "text-[#6B707B]"
                  )}
                >
                  {isPlay ? module.gameLabel : step.subtitle}
                </div>
              </div>
            );
          })}
        </div>

        {/* You will make banner */}
        <div className="mt-4 flex items-center gap-2.5 rounded-2xl border border-[#F7D7C7] bg-[#FFF4EE] px-4 py-3 text-xs text-[#2B2E36]">
          <FileText className="size-4 text-[#FF6B2C] shrink-0" />
          <span>
            You will make:{" "}
            <strong className="font-semibold text-[#0B0C0F]">
              {module.artifactName}
            </strong>
          </span>
        </div>

        {/* Locked notice if not yet unlocked */}
        {status === "locked" && (
          <div className="mt-3 flex items-center gap-2 rounded-xl bg-[#F4F3EE] px-3.5 py-2.5 text-xs text-[#5A5F6B]">
            <Lock className="size-3.5 shrink-0 text-[#8A8F9A]" />
            <span>
              Complete Module {Math.max(1, module.moduleNumber - 1)} first to unlock this stop on the road map.
            </span>
          </div>
        )}

        {/* Primary CTA */}
        <button
          type="button"
          onClick={() => {
            if (status !== "locked") onStart(module);
          }}
          disabled={status === "locked"}
          className={cn(
            "mt-5 flex w-full items-center justify-center gap-2 rounded-full py-3.5 text-sm font-semibold transition",
            status === "locked"
              ? "bg-[#E9E6DE] text-[#8A8F9A] cursor-not-allowed"
              : "bg-gradient-to-b from-[#FF8144] to-[#F4581C] text-white shadow-[0_8px_24px_rgba(255,107,44,0.35)] hover:brightness-105 active:scale-[0.98] cursor-pointer"
          )}
        >
          {status === "completed" ? (
            <>
              <RotateCcw className="size-4" />
              <span>Replay module</span>
            </>
          ) : status === "locked" ? (
            <>
              <Lock className="size-4" />
              <span>Locked module</span>
            </>
          ) : (
            <>
              <span>Start module</span>
              <ArrowRight className="size-4" />
            </>
          )}
        </button>

        {onWatchVideo && (
          <button
            type="button"
            onClick={onWatchVideo}
            className="mt-2.5 flex w-full items-center justify-center gap-2 rounded-full border border-[#E6E3DC] bg-[#FAF9F5] py-3 text-xs font-semibold text-[#3F434D] hover:bg-[#F1EFE9] transition cursor-pointer"
          >
            <span>{videoActionLabel || "Watch lesson video"}</span>
          </button>
        )}
      </div>
    </div>
  );
}
