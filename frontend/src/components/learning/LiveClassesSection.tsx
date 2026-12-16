"use client";

import React from "react";
import { UpcomingLiveClasses } from "./UpcomingLiveClasses";
import { Check, Play } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  CLASS_PLAN_ITEMS,
  WEEK_CALENDAR_DAYS,
  REPLAY_ITEMS,
  BeforeJoinCheckItem,
  ReplayItem,
} from "@shared/data/live-classes";

interface LiveClassesSectionProps {
  studentId: string;
  beforeJoinList: BeforeJoinCheckItem[];
  onToggleBeforeJoin: (id: string) => void;
  onOpenRecording: (replay: ReplayItem) => void;
}

export function LiveClassesSection({
  studentId,
  beforeJoinList,
  onToggleBeforeJoin,
  onOpenRecording,
}: LiveClassesSectionProps) {
  return (
    <div className="space-y-6 animate-fade-in">
      <UpcomingLiveClasses key={studentId} studentId={studentId} />

      {/* Week Calendar Strip Card */}
      <div className="rounded-[24px] bg-white border border-[#E3E0D9] p-4 sm:p-5 shadow-xs">
        <div className="grid grid-cols-7 gap-2 sm:gap-3 text-center">
          {WEEK_CALENDAR_DAYS.map((day) => {
            if (day.isHighlighted) {
              return (
                <div
                  key={day.dayNumber}
                  className="rounded-2xl border border-[#FF6026]/40 bg-[#FDF0EB] py-3.5 px-2 flex flex-col items-center justify-center transition"
                >
                  <span className="text-xs font-semibold text-[#B24514]">{day.dayName}</span>
                  <span className="text-2xl font-bold text-[#0B0C0F] my-0.5">{day.dayNumber}</span>
                  <span className="text-[11px] font-semibold text-[#FF6026] leading-tight">{day.sublabel}</span>
                </div>
              );
            }
            return (
              <div
                key={day.dayNumber}
                className="py-3.5 px-2 flex flex-col items-center justify-center transition hover:bg-[#FAF9F5] rounded-2xl"
              >
                <span className="text-xs font-medium text-[#5A5F6B]">{day.dayName}</span>
                <span className="text-2xl font-bold text-[#0B0C0F] my-0.5">{day.dayNumber}</span>
                <span className="text-[11px] text-[#5A5F6B] leading-tight">{day.sublabel}</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Bottom Two-Column Grid: Class plan (Left) & Before you join + Replays (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column (Class plan) - 65% width */}
        <div className="lg:col-span-8 rounded-[24px] bg-white border border-[#E3E0D9] p-7 sm:p-8 shadow-xs space-y-6">
          <div className="flex items-center justify-between border-b border-[#F0EDE6] pb-4">
            <h3 className="text-lg font-bold text-[#0B0C0F]">Class plan</h3>
            <span className="text-xs sm:text-sm font-medium text-[#5A5F6B]">90 minutes</span>
          </div>

          <div className="divide-y divide-[#F0EDE6]">
            {CLASS_PLAN_ITEMS.map((item) => (
              <div key={item.id} className="py-4 first:pt-0 last:pb-0 flex items-start justify-between gap-4">
                <div className="flex items-start gap-4">
                  <span className="w-12 text-xs font-mono font-medium text-[#FF6026] pt-0.5 shrink-0">
                    {item.timestamp}
                  </span>
                  <div className="space-y-0.5">
                    <h4 className="text-sm font-bold text-[#0B0C0F]">{item.title}</h4>
                    <p className="text-xs text-[#5A5F6B] leading-relaxed">{item.description}</p>
                  </div>
                </div>
                <span className="text-xs text-[#5A5F6B] font-medium shrink-0 pt-0.5">{item.duration}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Right Column (Before you join + Replays) - 35% width */}
        <div className="lg:col-span-4 space-y-6">
          {/* Card 1: Before you join */}
          <div className="rounded-[24px] bg-white border border-[#E3E0D9] p-6 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#0B0C0F]">Before you join</h3>
              <span className="text-xs font-medium text-[#5A5F6B]">
                {beforeJoinList.filter((i) => i.completed).length} of {beforeJoinList.length}
              </span>
            </div>

            <div className="space-y-3">
              {beforeJoinList.map((item) => (
                <div
                  key={item.id}
                  onClick={() => onToggleBeforeJoin(item.id)}
                  className="flex items-center gap-3 cursor-pointer select-none group"
                >
                  <div
                    className={cn(
                      "size-5 rounded-full flex items-center justify-center shrink-0 transition-colors",
                      item.completed
                        ? "bg-[#E3F5E8] text-[#1F9D55]"
                        : "border-2 border-[#D5D0C5] bg-transparent group-hover:border-[#FF6026]"
                    )}
                  >
                    {item.completed && <Check className="size-3.5 stroke-[3]" />}
                  </div>
                  <span
                    className={cn(
                      "text-xs sm:text-sm font-medium transition",
                      item.completed ? "text-[#0B0C0F]" : "text-[#5A5F6B]"
                    )}
                  >
                    {item.label}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Card 2: Replays */}
          <div className="rounded-[24px] bg-white border border-[#E3E0D9] p-6 shadow-xs space-y-4">
            <h3 className="text-base font-bold text-[#0B0C0F]">Replays</h3>

            <div className="space-y-3.5">
              {REPLAY_ITEMS.map((rep) => (
                <div
                  key={rep.id}
                  onClick={() => onOpenRecording(rep)}
                  className="flex items-start gap-3 cursor-pointer group"
                >
                  <div className="size-8 rounded-full bg-[#FDF0EB] text-[#FF6026] flex items-center justify-center shrink-0 mt-0.5 group-hover:bg-[#FF6026] group-hover:text-white transition">
                    <Play className="size-3.5 fill-current ml-0.5" />
                  </div>
                  <div className="space-y-0.5">
                    <h4 className="text-xs sm:text-[13px] font-semibold text-[#0B0C0F] group-hover:text-[#FF6026] transition leading-snug">
                      {rep.title}
                    </h4>
                    <p className="text-[11px] text-[#5A5F6B]">{rep.subtitle}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

