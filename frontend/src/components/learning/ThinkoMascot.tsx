"use client";

import React from "react";
import { cn } from "@/lib/utils";

export type ThinkoMood = "idle" | "happy" | "thinking" | "celebrate";

interface ThinkoMascotProps {
  mood?: ThinkoMood;
  size?: number;
  className?: string;
}

/**
 * Thinko — Thinkova's playful orange-and-ink robot mascot.
 * Drawn as a crisp, self-contained inline SVG matching the product design system.
 */
export function ThinkoMascot({
  mood = "idle",
  size = 84,
  className,
}: ThinkoMascotProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="Thinko robot mascot"
      className={cn("select-none shrink-0", className)}
    >
      {/* Celebration sparkles */}
      {mood === "celebrate" && (
        <g>
          <path
            d="M16 32L18.5 25L21 32L28 34.5L21 37L18.5 44L16 37L9 34.5L16 32Z"
            fill="#F59E0B"
          />
          <path
            d="M101 24L103 19L105 24L110 26L105 28L103 33L101 28L96 26L101 24Z"
            fill="#FF6B2C"
          />
          <circle cx="98" cy="52" r="3" fill="#FBBF24" />
          <circle cx="22" cy="58" r="2.5" fill="#FF8A4C" />
        </g>
      )}

      {/* Antenna */}
      <rect x="57" y="13" width="6" height="14" rx="3" fill="#0B0C0F" />
      <circle cx="60" cy="11" r="6" fill="#FF6B2C" />
      <circle cx="58" cy="9" r="2" fill="#FFD4BF" />

      {/* Left & Right Ear Pods */}
      <rect x="13" y="47" width="12" height="24" rx="6" fill="#FF6B2C" />
      <rect x="95" y="47" width="12" height="24" rx="6" fill="#FF6B2C" />
      <rect x="16" y="52" width="5" height="14" rx="2.5" fill="#FF9A68" opacity="0.55" />
      <rect x="99" y="52" width="5" height="14" rx="2.5" fill="#FF9A68" opacity="0.55" />

      {/* Head Shell */}
      <rect x="23" y="27" width="74" height="58" rx="20" fill="#FF6B2C" />
      {/* Top glossy highlight */}
      <rect
        x="33"
        y="32"
        width="54"
        height="7"
        rx="3.5"
        fill="#FFFFFF"
        opacity="0.22"
      />

      {/* Screen Face */}
      <rect x="33" y="39" width="54" height="36" rx="12" fill="#0B0C0F" />

      {/* Eyes based on mood */}
      {mood === "happy" || mood === "celebrate" ? (
        <g stroke="#FFFFFF" strokeWidth="4.5" strokeLinecap="round" fill="none">
          <path d="M44 55C45.5 50 51.5 50 53 55" />
          <path d="M67 55C68.5 50 74.5 50 76 55" />
        </g>
      ) : mood === "thinking" ? (
        <g>
          <circle cx="48" cy="54" r="5" fill="#FFFFFF" />
          <circle cx="49.5" cy="52.5" r="2" fill="#FF6B2C" />
          <rect x="65" y="51" width="12" height="4.5" rx="2.25" fill="#FFFFFF" />
        </g>
      ) : (
        <g>
          <circle cx="48" cy="54" r="5.5" fill="#FFFFFF" />
          <circle cx="72" cy="54" r="5.5" fill="#FFFFFF" />
          <circle cx="49.5" cy="52.5" r="2" fill="#FF8A4C" />
          <circle cx="73.5" cy="52.5" r="2" fill="#FF8A4C" />
        </g>
      )}

      {/* Cheeks */}
      <ellipse cx="41" cy="63" rx="3.5" ry="2" fill="#FF6B2C" opacity="0.65" />
      <ellipse cx="79" cy="63" rx="3.5" ry="2" fill="#FF6B2C" opacity="0.65" />

      {/* Smile */}
      {mood === "celebrate" ? (
        <path
          d="M52 63C54 69 66 69 68 63"
          fill="#FF6B2C"
          stroke="#FFFFFF"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      ) : mood === "thinking" ? (
        <path
          d="M55 64C58 62.5 62 64.5 65 63"
          stroke="#FFFFFF"
          strokeWidth="2.75"
          strokeLinecap="round"
        />
      ) : (
        <path
          d="M53 63C56 67 64 67 67 63"
          stroke="#FFFFFF"
          strokeWidth="2.75"
          strokeLinecap="round"
        />
      )}

      {/* Neck */}
      <rect x="50" y="84" width="20" height="7" rx="3.5" fill="#2A2D34" />

      {/* Body */}
      <path
        d="M36 93C36 90.2386 38.2386 88 41 88H79C81.7614 88 84 90.2386 84 93V109C84 111.761 81.7614 114 79 114H41C38.2386 114 36 111.761 36 109V93Z"
        fill="#0B0C0F"
      />
      {/* Chest badge */}
      <circle cx="60" cy="101" r="6" fill="#FF6B2C" />
      <circle cx="60" cy="101" r="2.5" fill="#FFFFFF" />
      {/* Shoulder dots */}
      <circle cx="44" cy="101" r="2.2" fill="#4B5563" />
      <circle cx="76" cy="101" r="2.2" fill="#4B5563" />
    </svg>
  );
}
