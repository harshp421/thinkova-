"use client";
import {AdaptiveVideo} from "./AdaptiveVideo";

import type { RecordingMetadata } from "@shared/types/recording-metadata";

import React, { useState, useEffect, useRef, useCallback } from "react";
import Image from "next/image";
import {
  Check,
  RotateCcw,
  Pause,
  Play,
  Maximize2,
  CheckCircle2,
  MessageSquare,
  Volume2,
  VolumeX,
  Video,
  RefreshCw,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { LessonSubTab, NoteItem, BuildCheckItem } from "@shared/components/learning/types";

function getEmbedUrl(url?: string): { isEmbed: boolean; src: string } | null {
  if (!url) return null;
  const trimmed = url.trim();
  const ytMatch = trimmed.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  if (ytMatch && ytMatch[1]) {
    return {
      isEmbed: true,
      src: `https://www.youtube.com/embed/${ytMatch[1]}?autoplay=1&rel=0&modestbranding=1`,
    };
  }
  const vimeoMatch = trimmed.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  if (vimeoMatch && vimeoMatch[1]) {
    return {
      isEmbed: true,
      src: `https://player.vimeo.com/video/${vimeoMatch[1]}?autoplay=1`,
    };
  }
  return {
    isEmbed: false,
    src: trimmed,
  };
}

function resolveProtectedVideoSrc(rawUrl: string, studentId: string, nonce: number): string {
  if (!rawUrl.startsWith("/api/learning/videos/blob/")) return rawUrl;
  const [basePath, existingQuery] = rawUrl.split("?");
  const qs = new URLSearchParams(existingQuery || "");
  if (studentId) qs.set("studentId", studentId);
  if (nonce > 0) qs.set("r", String(nonce));
  const query = qs.toString();
  return query ? `${basePath}?${query}` : basePath!;
}

export interface LessonPlayerSectionProps {
  onNavigateRoadmap: () => void;
  onNavigateQuiz: () => void;
  onNavigateBuildTask: (taskId?: string) => void;
  onOpenAskModal: () => void;
  onNextLesson?: () => void;
  onVideoEnded?: (info: { weekNumber: number; lessonTitle?: string }) => void;
  nextLabel?: string;
  nextSubtitle?: string;
  conversation: React.ReactNode;
  isLessonCompleted: boolean;
  setIsLessonCompleted: React.Dispatch<React.SetStateAction<boolean>>;
  studentId?: string;
  courseId?: string;
  courseTitle?: string;
  weekNumber?: number;
  onSelectWeek?: (week: number) => void;
}

const TOTAL_LESSON_DURATION = 1125; // 18 min 45 sec

const CHAPTERS = [
  { id: 0, title: "Why order matters", startSec: 0, endSec: 250, startDisplay: "00:00" },
  { id: 1, title: "Connecting two steps", startSec: 250, endSec: 690, startDisplay: "04:10" },
  { id: 2, title: "Test it with a real question", startSec: 690, endSec: 1125, startDisplay: "11:30" },
];

function formatTime(totalSeconds: number) {
  const m = Math.floor(totalSeconds / 60);
  const s = Math.floor(totalSeconds % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function LessonPlayerSection({
  onNavigateRoadmap,
  onNavigateQuiz,
  onNavigateBuildTask,
  onOpenAskModal,
  onNextLesson,
  onVideoEnded,
  nextLabel,
  nextSubtitle,
  conversation,
  isLessonCompleted,
  setIsLessonCompleted,
  studentId = "aarav",
  courseId,
  courseTitle: propCourseTitle,
  weekNumber = 1,
  onSelectWeek,
}: LessonPlayerSectionProps) {
  const [lessonSubTab, setLessonSubTab] = useState<LessonSubTab>("overview");
  const [isPlaying, setIsPlaying] = useState(true);
  const [currentTimeSeconds, setCurrentTimeSeconds] = useState(272); // Starts at 04:32 (matches Figma & notes active pill)
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);
  const [countdown, setCountdown] = useState(8);
  const [isPausedCountdown, setIsPausedCountdown] = useState(false);

  // Notes state matching Image 3
  const [noteInputText, setNoteInputText] = useState("");
  const [savedNotes, setSavedNotes] = useState<NoteItem[]>([
    { id: "n1", timeSec: 108, timeDisplay: "01:48", text: "Steps run from top to bottom, one at a time." },
    { id: "n2", timeSec: 185, timeDisplay: "03:05", text: "If a step gets no answer, the agent should ask again, not guess." },
  ]);

  // Build task preview state matching Image 2
  const [buildChecks, setBuildChecks] = useState<BuildCheckItem[]>([
    { id: "c1", label: "The three steps run in order", passed: true },
    { id: "c2", label: "Two questions answered", passed: false },
    { id: "c3", label: "Safety step checks every reply", passed: false },
  ]);

  const playerContainerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const pendingSeekRef = useRef<{ time: number; shouldPlay: boolean } | null>(null);
  const reportedVideoRef = useRef<string | null>(null);
  const [playbackNonce, setPlaybackNonce] = useState(0);
  const [playbackRetryCount, setPlaybackRetryCount] = useState(0);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [tutorVideo, setTutorVideo] = useState<{
    id?: string;
    title?: string;
    videoUrl?: string;
    duration?: string;
    tutorName?: string;
    notes?: string;
    metadata?: RecordingMetadata;
  } | null>(null);
  const [availableRecordings, setAvailableRecordings] = useState<{
    id: string; title: string; videoUrl: string; tutorName?: string; metadata?: RecordingMetadata;
  }[]>([]);
  const [playbackDetails, setPlaybackDetails] = useState<{
    url: string;
    durationSeconds?: number;
    width: number;
    height: number;
  } | null>(null);
  const metadata = tutorVideo?.metadata ??
    (playbackDetails && playbackDetails.url === tutorVideo?.videoUrl ? playbackDetails : undefined);
  const [resolvedCourseTitle, setResolvedCourseTitle] = useState<string>(propCourseTitle || "ThinkOva Lab Studio");
  const [weeklyPlan, setWeeklyPlan] = useState<Array<{
    week: number;
    title: string;
    subtitle: string;
    videoUrl?: string;
    recordingDuration?: string;
  }>>([]);
  const [isVideoLoading, setIsVideoLoading] = useState(false);

  const videoRequest = useRef<AbortController | null>(null);
  const fetchTutorVideo = useCallback(async (background = false) => {
    if (videoRequest.current) return;
    const controller = new AbortController();
    videoRequest.current = controller;
    if (!background) setIsVideoLoading(true);
    try {
      const qs = new URLSearchParams({
        studentId,
        weekNumber: String(weekNumber),
      });
      if (courseId) qs.set("courseId", courseId);
      const res = await fetch(`/api/learning/videos?${qs.toString()}`, { cache: "no-store", signal: controller.signal });
      if (res.ok) {
        const data = await res.json();
        if (controller.signal.aborted) return;
        if (data?.courseTitle) setResolvedCourseTitle(data.courseTitle);
        if (Array.isArray(data?.weeklyPlan)) setWeeklyPlan(data.weeklyPlan);
        setAvailableRecordings(Array.isArray(data.recordings) ? data.recordings : []);
        setTutorVideo(previous => {
          const stillAvailable = previous && (data.video?.videoUrl === previous.videoUrl ||
            data.recordings?.some((recording: { videoUrl: string }) => recording.videoUrl === previous.videoUrl));
          return stillAvailable ? previous : data.video?.videoUrl ? data.video : null;
        });
      }
    } catch {
      // Non-fatal
    } finally {
      if (videoRequest.current === controller) {
        videoRequest.current = null;
        if (!controller.signal.aborted) setIsVideoLoading(false);
      }
    }
  }, [studentId, weekNumber, courseId]);

  useEffect(() => {
    void fetchTutorVideo();
    function poll() { if (!document.hidden && navigator.onLine) void fetchTutorVideo(true); }
    const timer = setInterval(poll, 5000);
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("online", poll);
    return () => {
      videoRequest.current?.abort();
      videoRequest.current = null;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
      window.removeEventListener("online", poll);
    };
  }, [fetchTutorVideo]);

  useEffect(() => {
    pendingSeekRef.current = null;
    setPlaybackError(null);
    setPlaybackRetryCount(0);
    setPlaybackNonce(0);
    if (tutorVideo?.videoUrl) {
      setCurrentTimeSeconds(0);
      setIsPlaying(false);
    }
  }, [tutorVideo?.videoUrl]);

  // Dynamic video timeline advancement (only when no real video is loaded)
  useEffect(() => {
    if (tutorVideo?.videoUrl || !isPlaying || isLessonCompleted) return;
    const interval = setInterval(() => {
      setCurrentTimeSeconds((prev) => {
        const next = prev + playbackSpeed;
        if (next >= TOTAL_LESSON_DURATION) {
          setIsLessonCompleted(true);
          setIsPlaying(false);
          return TOTAL_LESSON_DURATION;
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [tutorVideo?.videoUrl, isPlaying, isLessonCompleted, playbackSpeed, setIsLessonCompleted]);

  // Auto countdown upon completion & report video completion once per week
  useEffect(() => {
    if (!isLessonCompleted) return;
    const key = `${weekNumber}:${tutorVideo?.title || ""}`;
    if (reportedVideoRef.current !== key) {
      reportedVideoRef.current = key;
      onVideoEnded?.({ weekNumber, lessonTitle: tutorVideo?.title });
    }
  }, [isLessonCompleted, weekNumber, tutorVideo?.title, onVideoEnded]);

  useEffect(() => {
    if (!isLessonCompleted || isPausedCountdown) return;
    if (countdown <= 0) {
      if (onNextLesson) {
        onNextLesson();
      } else {
        onNavigateQuiz();
      }
      return;
    }
    const timer = setInterval(() => {
      setCountdown((prev) => prev - 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [isLessonCompleted, isPausedCountdown, countdown, onNextLesson, onNavigateQuiz]);

  const seekVideoTo = useCallback((seconds: number) => {
    setCurrentTimeSeconds(seconds);
    setIsPlaying(true);
    const el = videoRef.current;
    if (el) {
      el.currentTime = seconds;
      void el.play().catch(() => undefined);
    }
  }, []);

  const handleVideoError = useCallback(async (currentTarget: HTMLVideoElement) => {
    const rawUrl = tutorVideo?.videoUrl;
    if (!rawUrl || !rawUrl.startsWith("/api/learning/videos/blob/") || playbackRetryCount >= 2) {
      setPlaybackError("Unable to load this recording right now. Check your connection or reload.");
      return;
    }

    const resumeTime = Number.isFinite(currentTarget.currentTime) ? currentTarget.currentTime : 0;
    const shouldPlay = !currentTarget.paused;

    try {
      const probeUrl = resolveProtectedVideoSrc(rawUrl, studentId, playbackNonce + 1);
      const authRes = await fetch(probeUrl, {
        method: "HEAD",
        credentials: "include",
        redirect: "manual",
        cache: "no-store",
      });
      if ([401, 403, 404].includes(authRes.status)) {
        setPlaybackError(
          "Your session or enrollment access to this recording is no longer active. Refresh or sign in again."
        );
        return;
      }
    } catch {
      // Allow bounded reauthorization retry when HEAD probe fails transiently.
    }

    pendingSeekRef.current = { time: resumeTime, shouldPlay };
    setPlaybackRetryCount((count) => count + 1);
    setPlaybackNonce((nonce) => nonce + 1);
  }, [tutorVideo?.videoUrl, playbackRetryCount, playbackNonce, studentId]);

  const handleWatchAgain = () => {
    reportedVideoRef.current = null;
    setCurrentTimeSeconds(0);
    setIsLessonCompleted(false);
    setIsPlaying(true);
    setCountdown(8);
    setIsPausedCountdown(false);
    if (videoRef.current) {
      videoRef.current.currentTime = 0;
      void videoRef.current.play().catch(() => undefined);
    }
  };

  const handleSkipToEnd = () => {
    setCurrentTimeSeconds(TOTAL_LESSON_DURATION);
    setIsLessonCompleted(true);
    setIsPlaying(false);
    setCountdown(8);
  };

  const handleSaveNote = () => {
    if (!noteInputText.trim()) return;
    const newNote: NoteItem = {
      id: `note-${Date.now()}`,
      timeSec: currentTimeSeconds,
      timeDisplay: formatTime(currentTimeSeconds),
      text: noteInputText.trim(),
    };
    setSavedNotes((prev) => [newNote, ...prev]);
    setNoteInputText("");
  };

  const handleToggleCheck = async (index: number) => {
    const updated = [...buildChecks];
    const item = updated[index];
    if (!item) return;

    item.passed = !item.passed;
    setBuildChecks(updated);

  };

  const currentChapter =
    CHAPTERS.find(
      (c) => currentTimeSeconds >= c.startSec && currentTimeSeconds < c.endSec
    ) || CHAPTERS[CHAPTERS.length - 1]!;

  const currentWeekItem = weeklyPlan.find((w) => w.week === weekNumber);
  const displayCourseTitle = propCourseTitle || resolvedCourseTitle;
  const displayLessonTitle = tutorVideo?.title || currentWeekItem?.title || `Level ${weekNumber} Studio Lesson`;
  const displayDuration = tutorVideo?.duration || currentWeekItem?.recordingDuration || "18 min";
  const displayTutorName = tutorVideo?.tutorName || "ThinkOva Lab Mentor";
  const displaySubtitle = tutorVideo?.notes || currentWeekItem?.subtitle || "Watch your mentor walkthrough, review the safety steps, and complete this week's build milestone.";

  return (
    <div className="space-y-6">
      {/* Breadcrumb Navigation */}
      <div className="flex items-center gap-2 text-xs text-[#5A5F6B]">
        <button
          type="button"
          onClick={onNavigateRoadmap}
          className="hover:text-[#0B0C0F] transition cursor-pointer"
        >
          My learning
        </button>
        <span className="text-[#A7ACB8]">/</span>
        <span>{displayCourseTitle}</span>
        <span className="text-[#A7ACB8]">/</span>
        <span className="font-semibold text-[#0B0C0F]">Level {weekNumber}</span>
      </div>

      {/* Lesson Title & Controls Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-[28px] sm:text-[32px] font-semibold text-[#0B0C0F]">
            {displayLessonTitle}
          </h1>
          <p className="text-xs sm:text-sm text-[#5A5F6B]">
            Week {weekNumber}{weeklyPlan.length > 0 ? ` of ${weeklyPlan.length}` : ""} · {displayDuration} · {displayTutorName}
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onNavigateRoadmap}
            className="rounded-full border border-[#E3E0D9] bg-white px-4 py-2 text-xs font-semibold text-[#5A5F6B] hover:text-[#0B0C0F] hover:bg-[#FAF9F5] transition cursor-pointer"
          >
            ‹ Previous
          </button>
        </div>
      </div>

      {/* Main Lesson Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left 8 Cols: Video Player & Subtabs */}
        <div className="lg:col-span-8 space-y-5">
          {/* Video Player Card */}
          <div
            ref={playerContainerRef}
            className="relative overflow-hidden rounded-[24px] bg-[#0B0C0F] shadow-lg aspect-video flex flex-col justify-between p-6 select-none"
          >
            {isLessonCompleted ? (
              /* Lesson Complete Overlay matching Image 5 */
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center p-6 text-center bg-black/85 backdrop-blur-md">
                {/* Background Graphic */}
                <div className="absolute inset-0 -z-10 opacity-25">
                  <Image
                    src="/images/auth-lab.jpg"
                    alt="Lab Completed"
                    fill
                    className="object-cover"
                  />
                </div>

                {/* Green Check Circle Badge */}
                <div className="size-16 sm:size-20 rounded-full bg-[#1F9D55] text-white flex items-center justify-center shadow-lg mb-4">
                  <Check className="size-8 sm:size-10 stroke-[3]" />
                </div>

                {/* Heading */}
                <h2 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
                  Lesson complete
                </h2>

                {/* Subtitle */}
                <p className="mt-1.5 text-xs sm:text-sm text-white/80">
                  {nextSubtitle || "Up next: Interactive Learn & Play"}
                </p>

                {/* Action Buttons */}
                <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={onNextLesson || onNavigateQuiz}
                    className="rounded-full bg-[#FF6026] hover:bg-[#E8531C] px-7 py-3 text-xs sm:text-sm font-semibold text-white shadow-lg transition active:scale-95 cursor-pointer flex items-center gap-1.5"
                  >
                    <span>{nextLabel || (onNextLesson ? "Start Learn & Play" : "Start quiz")}</span>
                    <span className="leading-none">→</span>
                  </button>

                  {onNextLesson && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsLessonCompleted(false);
                        onNavigateRoadmap();
                      }}
                      className="rounded-full border border-white/30 bg-white/10 hover:bg-white/20 px-5 py-3 text-xs sm:text-sm font-semibold text-white transition active:scale-95 cursor-pointer"
                    >
                      Back to road map
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleWatchAgain}
                    className="rounded-full border border-white/30 bg-white/10 hover:bg-white/20 px-6 py-3 text-xs sm:text-sm font-semibold text-white transition active:scale-95 cursor-pointer flex items-center gap-1.5"
                  >
                    <RotateCcw className="size-3.5" />
                    <span>Watch again</span>
                  </button>
                </div>

                {/* Countdown text */}
                <div className="mt-4 flex items-center gap-2 text-xs text-white/60">
                  <span>Starts in {countdown} seconds</span>
                  <button
                    type="button"
                    onClick={() => setIsPausedCountdown((prev) => !prev)}
                    className="underline hover:text-white transition cursor-pointer"
                  >
                    {isPausedCountdown ? "Resume" : "Pause"}
                  </button>
                </div>
              </div>
            ) : tutorVideo?.videoUrl ? (
              /* REAL-TIME TUTOR UPLOADED VIDEO */
              (() => {
                const embedInfo = getEmbedUrl(tutorVideo.videoUrl);
                return (
                  <div className="absolute inset-0 bg-black flex items-center justify-center">
                    {embedInfo?.isEmbed ? (
                      <iframe
                        src={embedInfo.src}
                        title={tutorVideo.title || "Lesson Video"}
                        className="w-full h-full border-0"
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                        allowFullScreen
                      />
                    ) : (
                      <>
                        <AdaptiveVideo
                          ref={videoRef}
                          src={resolveProtectedVideoSrc(tutorVideo.videoUrl, studentId, playbackNonce)}
                          onLoadedMetadata={({ currentTarget }) => {
                            setPlaybackError(null);
                            setPlaybackDetails({
                              url: tutorVideo.videoUrl!,
                              durationSeconds: Number.isFinite(currentTarget.duration) ? currentTarget.duration : undefined,
                              width: currentTarget.videoWidth,
                              height: currentTarget.videoHeight,
                            });
                            const pending = pendingSeekRef.current;
                            if (pending) {
                              pendingSeekRef.current = null;
                              const targetTime =
                                Number.isFinite(currentTarget.duration) && currentTarget.duration > 0
                                  ? Math.min(pending.time, currentTarget.duration)
                                  : pending.time;
                              currentTarget.currentTime = targetTime;
                              if (pending.shouldPlay) {
                                void currentTarget.play().catch(() => undefined);
                              }
                            }
                          }}
                          onTimeUpdate={({ currentTarget }) => setCurrentTimeSeconds(currentTarget.currentTime)}
                          onPlay={() => setIsPlaying(true)}
                          onPause={() => setIsPlaying(false)}
                          onEnded={() => {
                            setIsPlaying(false);
                            setIsLessonCompleted(true);
                          }}
                          onError={({ currentTarget }) => {
                            void handleVideoError(currentTarget);
                          }}
                          controls
                          playsInline
                          preload="metadata"
                          controlsList="nodownload"
                          className="w-full h-full object-contain"
                        />
                        {playbackError && (
                          <div
                            role="alert"
                            className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-black/85 p-6 text-center text-white"
                          >
                            <p className="max-w-md text-xs sm:text-sm text-white/90">{playbackError}</p>
                            <button
                              type="button"
                              onClick={() => {
                                setPlaybackError(null);
                                setPlaybackRetryCount(0);
                                setPlaybackNonce((nonce) => nonce + 1);
                              }}
                              className="mt-4 inline-flex items-center gap-2 rounded-full bg-[#FF6026] hover:bg-[#E8531C] px-5 py-2 text-xs font-semibold text-white transition cursor-pointer"
                            >
                              <RefreshCw className="size-3.5" />
                              <span>Reload video</span>
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })()
            ) : (
              /* REAL-TIME AWAITING TUTOR UPLOAD CARD */
              <div className="absolute inset-0 flex flex-col items-center justify-center p-8 text-center bg-[#0E1015]/95">
                <div className="size-16 rounded-2xl bg-[#FF6026]/10 border border-[#FF6026]/20 text-[#FF6026] flex items-center justify-center shadow-lg mb-4">
                  <Video className="size-8 stroke-[2.2]" />
                </div>
                <div className="inline-flex items-center gap-2 rounded-full bg-amber-500/10 border border-amber-500/20 px-3 py-1 text-xs font-semibold text-amber-400 mb-3">
                  <span className="size-1.5 rounded-full bg-amber-400 animate-pulse" />
                  In-School Studio Session
                </div>
                <h3 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                  Awaiting Tutor Video Upload
                </h3>
                <p className="mt-2 max-w-md text-xs sm:text-sm text-white/70 leading-relaxed">
                  Your tutor uploads hands-on lab recordings and studio project walkthroughs directly from their portal after each weekly session.
                </p>
                <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => void fetchTutorVideo()}
                    disabled={isVideoLoading}
                    className="inline-flex items-center gap-2 rounded-full bg-[#FF6026] hover:bg-[#E8531C] px-5 py-2.5 text-xs sm:text-sm font-semibold text-white shadow-md transition active:scale-95 cursor-pointer"
                  >
                    <RefreshCw className={cn("size-3.5", isVideoLoading && "animate-spin")} />
                    <span>{isVideoLoading ? "Checking..." : "Check for video updates"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={onOpenAskModal}
                    className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/5 hover:bg-white/10 px-5 py-2.5 text-xs sm:text-sm font-medium text-white transition active:scale-95 cursor-pointer"
                  >
                    <MessageSquare className="size-3.5 text-[#FF8B4E]" />
                    <span>Ask Tutor a Question</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {availableRecordings.length > 0 && (
            <section aria-label="Lesson recordings" className="rounded-2xl border border-[#E3E0D9] bg-white p-4">
              <h2 className="font-semibold">Lesson recordings</h2>
              <ul className="mt-2 space-y-1">
                {availableRecordings.map(recording => (
                  <li key={recording.id}>
                    <button type="button" aria-pressed={tutorVideo?.videoUrl === recording.videoUrl}
                      onClick={() => {
                        setIsLessonCompleted(false);
                        setTutorVideo(recording);
                      }} className="text-left text-sm font-medium underline">
                      {recording.title}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {metadata && (
            <section className="rounded-2xl border border-[#E3E0D9] bg-white p-4 sm:p-5">
              <h2 className="font-semibold text-[#0B0C0F]">What you get from the video</h2>
              <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-[#5A5F6B]">
                {metadata.durationSeconds !== undefined && <li>{formatTime(metadata.durationSeconds)} runtime</li>}
                {Boolean(metadata.width && metadata.height) && <li>{metadata.width} × {metadata.height} resolution</li>}
                {"hasAudio" in metadata && <li>{metadata.hasAudio ? "Audio included" : "Silent recording"}</li>}
              </ul>
              {"chapters" in metadata && metadata.chapters.length > 0 && (
                <ul className="mt-3 space-y-1 text-sm">
                  {metadata.chapters.map((chapter, index) => (
                    <li key={index}>
                      <button
                        type="button"
                        onClick={() => seekVideoTo(chapter.startsAtSeconds)}
                        className="text-left hover:text-[#FF6026] transition cursor-pointer"
                      >
                        <span className="mr-2 tabular-nums text-[#5A5F6B]">{formatTime(chapter.startsAtSeconds)}</span>
                        {chapter.title}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {/* Sub-tabs below Video */}
          <div className="flex items-center gap-6 border-b border-[#E3E0D9]">
            <button
              type="button"
              onClick={() => setLessonSubTab("overview")}
              className={cn(
                "pb-2.5 text-xs sm:text-sm font-semibold transition cursor-pointer relative",
                lessonSubTab === "overview"
                  ? "text-[#0B0C0F] after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-[#0B0C0F]"
                  : "text-[#5A5F6B] hover:text-[#0B0C0F]"
              )}
            >
              Overview
            </button>
            <button
              type="button"
              onClick={() => setLessonSubTab("notes")}
              className={cn(
                "pb-2.5 text-xs sm:text-sm font-semibold transition cursor-pointer relative",
                lessonSubTab === "notes"
                  ? "text-[#0B0C0F] after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-[#0B0C0F]"
                  : "text-[#5A5F6B] hover:text-[#0B0C0F]"
              )}
            >
              Notes
            </button>
            <button
              type="button"
              onClick={() => setLessonSubTab("materials")}
              className={cn(
                "pb-2.5 text-xs sm:text-sm font-semibold transition cursor-pointer relative",
                lessonSubTab === "materials"
                  ? "text-[#0B0C0F] after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-[#0B0C0F]"
                  : "text-[#5A5F6B] hover:text-[#0B0C0F]"
              )}
            >
              Materials
            </button>
            <button
              type="button"
              onClick={() => setLessonSubTab("build-task")}
              className={cn(
                "pb-2.5 text-xs sm:text-sm font-semibold transition cursor-pointer relative",
                lessonSubTab === "build-task"
                  ? "text-[#0B0C0F] after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-[#0B0C0F]"
                  : "text-[#5A5F6B] hover:text-[#0B0C0F]"
              )}
            >
              Build task
            </button>
          </div>

          {/* Subtab 1: Overview Tab Content with Dynamic Chapters */}
          {lessonSubTab === "overview" && (
            <div className="space-y-4">
              <p className="text-xs sm:text-sm text-[#5A5F6B] leading-relaxed">
                {displaySubtitle}
              </p>

              {/* Video Chapters List dynamically updating with video playback */}
              <div className="rounded-2xl border border-[#E3E0D9] bg-white divide-y divide-[#E3E0D9] overflow-hidden">
                {CHAPTERS.map((ch) => {
                  const isWatched = currentTimeSeconds >= ch.endSec;
                  const isCurrentPlaying =
                    currentTimeSeconds >= ch.startSec && currentTimeSeconds < ch.endSec;
                  const isUpcoming = currentTimeSeconds < ch.startSec;

                  return (
                    <div
                      key={ch.id}
                      onClick={() => seekVideoTo(ch.startSec)}
                      className={cn(
                        "flex items-center justify-between p-3.5 text-xs transition cursor-pointer",
                        isCurrentPlaying ? "bg-[#FFF8F5]" : "hover:bg-[#FAF9F5]"
                      )}
                    >
                      <div className="flex items-center gap-3">
                        <span className="font-mono text-[#5A5F6B]">{ch.startDisplay}</span>
                        <span
                          className={cn(
                            "font-semibold",
                            isCurrentPlaying ? "text-[#0B0C0F]" : "text-[#15171C]"
                          )}
                        >
                          {ch.title}
                        </span>
                      </div>
                      {isWatched && (
                        <span className="font-medium text-[#1F9D55]">✓ Watched</span>
                      )}
                      {isCurrentPlaying && (
                        <span className="font-bold text-[#FF6B2C]">▶ Playing</span>
                      )}
                      {isUpcoming && <span className="text-[#A7ACB8]">Upcoming</span>}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Subtab 2: Notes Tab Content matching Image 3 */}
          {lessonSubTab === "notes" && (
            <div className="space-y-4">
              {/* Active timestamp note box with orange border */}
              <div className="rounded-[20px] border-2 border-[#FF6B2C] bg-white p-5 space-y-3 shadow-xs">
                <div className="flex items-center">
                  <span className="inline-flex items-center px-3 py-0.5 rounded-full text-xs font-semibold bg-[#FDF0EB] text-[#B24514]">
                    {formatTime(currentTimeSeconds)}
                  </span>
                </div>

                <textarea
                  rows={2}
                  value={noteInputText}
                  onChange={(e) => setNoteInputText(e.target.value)}
                  placeholder="Write a note for this moment..."
                  className="w-full bg-transparent text-xs sm:text-sm text-[#0B0C0F] placeholder-[#A7ACB8] resize-none outline-none leading-relaxed"
                />

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={handleSaveNote}
                    className="rounded-full bg-[#0B0C0F] hover:bg-[#202228] px-5 py-2 text-xs font-semibold text-white transition active:scale-95 cursor-pointer"
                  >
                    Save note
                  </button>
                </div>
              </div>

              {/* Saved Notes Section */}
              <div className="space-y-3 pt-1">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs sm:text-sm font-bold text-[#0B0C0F]">Your notes</h4>
                  <span className="text-xs text-[#5A5F6B]">Only you can see these</span>
                </div>

                <div className="space-y-2.5">
                  {savedNotes.map((note) => (
                    <div
                      key={note.id}
                      onClick={() => seekVideoTo(note.timeSec)}
                      className="flex items-center gap-3.5 rounded-full border border-[#E3E0D9] bg-white px-5 py-3 text-xs sm:text-[13px] shadow-xs hover:border-[#FF6026] transition cursor-pointer"
                      title="Click to jump to this moment in the video"
                    >
                      <span className="font-semibold text-[#FF6B2C] shrink-0">
                        {note.timeDisplay}
                      </span>
                      <span className="text-[#15171C]">{note.text}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Subtab 3: Materials Tab Content matching Image 4 */}
          {lessonSubTab === "materials" && (
            <div className="space-y-3.5">
              <div className="flex items-center justify-between pb-1">
                <h4 className="text-xs sm:text-sm font-bold text-[#0B0C0F]">
                  For this lesson
                </h4>
                <span className="text-xs text-[#5A5F6B]">3 files</span>
              </div>

              {/* File Card 1: Steps worksheet */}
              <div className="flex items-center justify-between rounded-[20px] border border-[#E3E0D9] bg-white p-4 sm:p-5 shadow-xs">
                <div className="flex items-center gap-3.5">
                  <div className="flex size-10 items-center justify-center rounded-full bg-[#FDF0EB] text-[#B24514] font-bold text-sm">
                    s
                  </div>
                  <div>
                    <h5 className="text-xs sm:text-sm font-bold text-[#0B0C0F]">
                      Steps worksheet
                    </h5>
                    <p className="text-[11px] sm:text-xs text-[#5A5F6B]">
                      PDF · 2 pages · print or fill on screen
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => alert("Downloading Steps worksheet (PDF)...")}
                  className="rounded-full border border-[#E3E0D9] bg-white px-5 py-1.5 text-xs font-semibold text-[#0B0C0F] hover:bg-[#F4F3EE] hover:border-[#D5D0C5] transition active:scale-95 cursor-pointer"
                >
                  Download
                </button>
              </div>

              {/* File Card 2: Starter agent template */}
              <div className="flex items-center justify-between rounded-[20px] border border-[#E3E0D9] bg-white p-4 sm:p-5 shadow-xs">
                <div className="flex items-center gap-3.5">
                  <div className="flex size-10 items-center justify-center rounded-full bg-[#FDF0EB] text-[#B24514] font-bold text-sm">
                    s
                  </div>
                  <div>
                    <h5 className="text-xs sm:text-sm font-bold text-[#0B0C0F]">
                      Starter agent template
                    </h5>
                    <p className="text-[11px] sm:text-xs text-[#5A5F6B]">
                      Opens in the builder
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigateBuildTask("level-6-memory")}
                  className="rounded-full border border-[#E3E0D9] bg-white px-5 py-1.5 text-xs font-semibold text-[#0B0C0F] hover:bg-[#F4F3EE] hover:border-[#D5D0C5] transition active:scale-95 cursor-pointer"
                >
                  Open
                </button>
              </div>

              {/* File Card 3: Safety checklist */}
              <div className="flex items-center justify-between rounded-[20px] border border-[#E3E0D9] bg-white p-4 sm:p-5 shadow-xs">
                <div className="flex items-center gap-3.5">
                  <div className="flex size-10 items-center justify-center rounded-full bg-[#FDF0EB] text-[#B24514] font-bold text-sm">
                    s
                  </div>
                  <div>
                    <h5 className="text-xs sm:text-sm font-bold text-[#0B0C0F]">
                      Safety checklist
                    </h5>
                    <p className="text-[11px] sm:text-xs text-[#5A5F6B]">
                      PDF · 1 page · use before you share
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => alert("Downloading Safety checklist (PDF)...")}
                  className="rounded-full border border-[#E3E0D9] bg-white px-5 py-1.5 text-xs font-semibold text-[#0B0C0F] hover:bg-[#F4F3EE] hover:border-[#D5D0C5] transition active:scale-95 cursor-pointer"
                >
                  Download
                </button>
              </div>
            </div>
          )}

          {/* Subtab 4: Build Task Tab Content matching Image 2 */}
          {lessonSubTab === "build-task" && (
            <div className="rounded-[24px] border border-[#E3E0D9] bg-white p-6 sm:p-7 shadow-xs space-y-4">
              {/* Badges */}
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="inline-flex items-center rounded-full bg-[#FDF0EB] px-3 py-1 text-xs font-semibold text-[#B24514]">
                  Due Friday, 9:00 PM
                </span>
                <span className="inline-flex items-center rounded-full bg-[#EFECE6] px-3 py-1 text-xs font-semibold text-[#5A5F6B]">
                  Part of your level 6 build
                </span>
              </div>

              {/* Heading & Subtitle */}
              <div>
                <h3 className="text-[22px] sm:text-[24px] font-semibold text-[#0B0C0F] tracking-tight">
                  Connect three steps and test them
                </h3>
                <p className="mt-2 text-xs sm:text-[13px] text-[#5A5F6B] leading-relaxed max-w-2xl">
                  Join the read, pick and reply steps in your agent. Ask it two different
                  questions and check the safety step runs on every reply.
                </p>
              </div>

              {/* 3 Checklist Items matching Image 2 */}
              <div className="space-y-3 pt-1">
                {buildChecks.map((check, idx) => (
                  <div
                    key={check.id}
                    onClick={() => handleToggleCheck(idx)}
                    className="flex items-center gap-3 transition cursor-pointer select-none group"
                  >
                    {check.passed ? (
                      <div className="flex size-5 items-center justify-center rounded-full bg-[#E3F5E8] text-[#1F9D55] shrink-0">
                        <Check className="size-3 stroke-[3]" />
                      </div>
                    ) : (
                      <div className="size-5 rounded-full bg-[#EFEDE6] group-hover:bg-[#E3E0D9] shrink-0 transition" />
                    )}
                    <span className="text-xs sm:text-[13px] font-medium text-[#15171C]">
                      {check.label}
                    </span>
                  </div>
                ))}
              </div>

              {/* Action Bar */}
              <div className="pt-3 flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  onClick={() => onNavigateBuildTask("level-6-memory")}
                  className="rounded-full bg-[#FF6026] hover:bg-[#E8531C] px-6 py-3 text-xs sm:text-sm font-semibold text-white shadow-xs transition active:scale-95 cursor-pointer flex items-center gap-1.5"
                >
                  <span>Open build task</span>
                  <span className="leading-none">→</span>
                </button>

                <span className="text-xs text-[#5A5F6B]">
                  {buildChecks.filter((c) => c.passed).length} of 3 done · draft saved
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Right 4 Cols: Lesson Progress List & Tutor Help Card */}
        <div className="lg:col-span-4 space-y-5">
          <div className="rounded-[24px] bg-white p-5 shadow-[0px_8px_24px_0px_rgba(26,20,13,0.07)] border border-[#E3E0D9]">
            <div className="flex items-center justify-between border-b border-[#E3E0D9] pb-3 text-xs">
              <span className="font-bold text-[#0B0C0F]">
                {weeklyPlan.length > 0 ? "Course weekly videos" : `Level ${weekNumber} lessons`}
              </span>
              <span className="text-[#5A5F6B]">
                {weeklyPlan.length > 0
                  ? `${weeklyPlan.filter((w) => Boolean(w.videoUrl)).length} of ${weeklyPlan.length} uploaded`
                  : isLessonCompleted
                  ? "Completed"
                  : "In progress"}
              </span>
            </div>

            {weeklyPlan.length > 0 ? (
              <div className="mt-3 space-y-2 max-h-[340px] overflow-y-auto pr-1">
                {weeklyPlan.map((wp) => {
                  const isCurrent = wp.week === weekNumber;
                  const hasVideo = Boolean(wp.videoUrl);
                  return (
                    <button
                      type="button"
                      key={wp.week}
                      onClick={() => onSelectWeek?.(wp.week)}
                      className={cn(
                        "w-full text-left flex items-center justify-between p-2.5 rounded-xl transition cursor-pointer",
                        isCurrent
                          ? "bg-[#FFEDE4] border border-[#FF6B2C]/25"
                          : "bg-[#FAF9F5] hover:bg-[#F3F0E8]"
                      )}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={cn(
                            "flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                            isCurrent
                              ? "bg-[#FF6B2C] text-white"
                              : hasVideo
                              ? "bg-[#E3F5E8] text-[#1F9D55]"
                              : "bg-[#EFEDE6] text-[#5A5F6B]"
                          )}
                        >
                          {wp.week}
                        </div>
                        <div className="text-xs min-w-0">
                          <p className="font-semibold text-[#0B0C0F] truncate">{wp.title}</p>
                          <p className="text-[11px] text-[#5A5F6B]">
                            {wp.recordingDuration || "18 min"} · {hasVideo ? "Video ready" : "Awaiting upload"}
                          </p>
                        </div>
                      </div>
                      {isCurrent && <span className="text-[11px] font-bold text-[#FF6B2C] shrink-0">▶</span>}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="mt-3 space-y-2">
                <div className="flex items-center justify-between p-2 rounded-xl bg-[#FFEDE4] border border-[#FF6B2C]/20">
                  <div className="flex items-center gap-3">
                    <div className="flex size-6 items-center justify-center rounded-full bg-[#FF6B2C] text-white text-xs font-bold">
                      {weekNumber}
                    </div>
                    <div className="text-xs">
                      <p className="font-bold text-[#0B0C0F]">{displayLessonTitle}</p>
                      <p className="text-[11px] text-[#B24514]">{displayDuration} · Playing</p>
                    </div>
                  </div>
                  <span className="text-[11px] font-bold text-[#FF6B2C]">▶ Playing</span>
                </div>
                <div
                  onClick={onNavigateQuiz}
                  className="flex items-center justify-between p-2 rounded-xl hover:bg-[#FAF9F5] transition cursor-pointer"
                >
                  <div className="flex items-center gap-3">
                    <div className="flex size-6 items-center justify-center rounded-full bg-[#EFEDE6] text-[#5A5F6B] text-xs font-bold">
                      Q
                    </div>
                    <div className="text-xs">
                      <p className="font-semibold text-[#0B0C0F]">Level {weekNumber} Checkpoint Quiz</p>
                      <p className="text-[11px] text-[#5A5F6B]">14 min</p>
                    </div>
                  </div>
                  <span className="text-xs text-[#5A5F6B]">Take quiz</span>
                </div>
              </div>
            )}
          </div>

          {/* Tutor Help & Real-time Q&A Card (Figma Node 731:2027) */}
          <div className="rounded-[24px] bg-white p-5 shadow-[0px_8px_24px_0px_rgba(26,20,13,0.07)] border border-[#E3E0D9] space-y-3.5">
            <h4 className="text-sm font-bold">Questions for your tutor</h4>

            {/* Live Tutor Conversation Thread */}
            {conversation}
            <button
              type="button"
              onClick={onOpenAskModal}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#E3E0D9] bg-[#FBFBFA] px-4 py-2.5 text-xs font-semibold text-[#0B0C0F] hover:border-[#FF6026] hover:bg-[#FFF8F5] transition cursor-pointer"
            >
              <MessageSquare className="size-3.5 text-[#FF6B2C]" />
              <span>Ask a question</span>
            </button>
          </div>

          {/* Bottom Next lesson bar */}
          <div className="flex items-center justify-end gap-3 pt-1">
            <button
              type="button"
              onClick={onNextLesson || onNavigateQuiz}
              className="rounded-full bg-[#0B0C0F] px-5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-[#FF6B2C] transition cursor-pointer"
            >
              Next lesson →
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

