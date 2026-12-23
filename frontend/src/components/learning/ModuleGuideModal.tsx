"use client";

import React, { useEffect } from "react";
import { X, Trophy, Sparkles } from "lucide-react";
import { MODULE_STEP_META } from "@shared/data/roadmap-modules";
import { ThinkoMascot } from "./ThinkoMascot";

interface ModuleGuideModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function ModuleGuideModal({ isOpen, onClose }: ModuleGuideModalProps) {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[2px] p-4 animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="module-guide-title"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-[500px] rounded-[28px] bg-white p-6 sm:p-7 shadow-[0_24px_64px_rgba(11,12,15,0.28)] border border-[#E6E3DC]"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close module guide"
          className="absolute right-5 top-5 flex size-8 items-center justify-center rounded-full border border-[#E6E3DC] text-[#5A5F6B] hover:bg-[#F5F3EE] hover:text-[#0B0C0F] transition cursor-pointer"
        >
          <X className="size-4" />
        </button>

        <div className="flex items-center gap-3.5 pr-8">
          <ThinkoMascot mood="happy" size={56} />
          <div>
            <span className="text-[11px] font-bold uppercase tracking-[0.66px] text-[#FF6B2C]">
              Module guide
            </span>
            <h3
              id="module-guide-title"
              className="font-display text-xl sm:text-2xl font-semibold text-[#0B0C0F] tracking-tight"
            >
              How your road map works
            </h3>
          </div>
        </div>

        <p className="mt-3 text-sm text-[#5A5F6B] leading-relaxed">
          Every module follows the same 6 short steps so you learn by doing — in about 15–20 minutes each.
        </p>

        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {MODULE_STEP_META.map((step) => (
            <div
              key={step.key}
              className="flex items-start gap-3 rounded-2xl border border-[#EAE7DF] bg-[#FAF9F5] p-3"
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded-lg bg-[#FF6B2C] text-[11px] font-bold text-white">
                {step.number}
              </span>
              <div>
                <div className="text-xs font-bold text-[#0B0C0F]">{step.title}</div>
                <div className="text-[11px] text-[#5A5F6B]">{step.subtitle}</div>
              </div>
            </div>
          ))}
        </div>

        <div className="mt-4 flex flex-col sm:flex-row gap-2.5">
          <div className="flex-1 flex items-center gap-2 rounded-2xl border border-[#F5DEAA] bg-[#FFF8E6] px-3.5 py-2.5 text-xs text-[#7C4F00]">
            <Sparkles className="size-4 text-[#D97706] shrink-0" />
            <span>Earn <strong>+50 XP</strong> for every completed module.</span>
          </div>
          <div className="flex-1 flex items-center gap-2 rounded-2xl border border-[#F7D7C7] bg-[#FFF4EE] px-3.5 py-2.5 text-xs text-[#7A2E0E]">
            <Trophy className="size-4 text-[#FF6B2C] shrink-0" />
            <span>Finish all 5 stops to unlock the <strong>Level badge</strong>.</span>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="mt-5 w-full rounded-full bg-[#0B0C0F] py-3 text-sm font-semibold text-white hover:bg-[#1E2028] transition cursor-pointer"
        >
          Got it, back to map
        </button>
      </div>
    </div>
  );
}
