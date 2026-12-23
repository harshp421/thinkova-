"use client";

import React from "react";
import { UpcomingLiveClasses } from "./UpcomingLiveClasses";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { BeforeJoinCheckItem } from "@shared/data/live-classes";

interface LiveClassesSectionProps {
  studentId: string;
  beforeJoinList: BeforeJoinCheckItem[];
  onToggleBeforeJoin: (id: string) => void;
}

export function LiveClassesSection({
  studentId,
  beforeJoinList,
  onToggleBeforeJoin,
}: LiveClassesSectionProps) {
  return (
    <div className="space-y-6 animate-fade-in">
      <UpcomingLiveClasses key={studentId} studentId={studentId} />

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
                    : "border-2 border-[#D5D0C5] bg-transparent group-hover:border-[#FF6026]",
                )}
              >
                {item.completed && <Check className="size-3.5 stroke-[3]" />}
              </div>
              <span
                className={cn(
                  "text-xs sm:text-sm font-medium transition",
                  item.completed ? "text-[#0B0C0F]" : "text-[#5A5F6B]",
                )}
              >
                {item.label}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
