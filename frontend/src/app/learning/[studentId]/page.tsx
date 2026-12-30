"use client";
import { CourseRelease } from "@/components/learning/CourseRelease";

import { useDoubts } from "@/components/doubts/useDoubts";
import { StudentDoubts } from "@/components/doubts/Conversation";
import React, { useState, useEffect } from "react";
import { useParams, useSearchParams, useRouter } from "next/navigation";
import { BookOpen, ArrowRight, ChevronDown, Shuffle } from "lucide-react";
import { AppSidebar } from "@/components/layout/AppSidebar";
import { useAuth } from "@/lib/auth-context";
import { cn } from "@/lib/utils";
import { finalPortfolioTaskId, TASK_DEFINITIONS } from "@shared/data/learning-tasks";
import {
  BEFORE_YOU_JOIN_ITEMS,
  BeforeJoinCheckItem,
} from "@shared/data/live-classes";
import { ROADMAP_WEEKS, RoadmapModule } from "@shared/data/roadmap-modules";
import {
  ActiveTab,
  CourseSubTab,

  CourseRoadmapSection,
  LiveClassesSection,
  ProgressCertificatesSection,
  LessonPlayerSection,
  QuizSection,
  BuildTaskSection,
  AskTutorModal,
} from "@/components/learning";
import { LoadingSessionOverlay } from "@/components/ui/LoadingSessionOverlay";
import { ClassFeedback } from "@/components/learning/ClassFeedback";
import { ManagedLearnPlay } from "@/components/learning/ManagedLearnPlay";
import { GameProgress } from "@/components/learning/GameProgress";
import type { LearningAttempt } from "@shared/lib/learning-checkpoint";
import { firstIncompleteWeekBefore, isWeekUnlocked } from "@shared/lib/learning-progression";

export default function MyLearningPage() {
  const router = useRouter();
  const params = useParams();
  const searchParams = useSearchParams();
  const { user, activeStudent, students, isLoading: authLoading, sessionError, retrySession } = useAuth();

  // Authentication Guard: require login to view learning content
  useEffect(() => {
    if (!authLoading && !user && !sessionError) {
      router.replace("/login?" + new URLSearchParams({ redirect: location.pathname + location.search + location.hash }));
    }
  }, [authLoading, user, router, sessionError]);

  const studentId = String(params?.studentId || activeStudent?.id || "");
  const studentName = activeStudent?.fullName || user?.fullName || "Learner";
  const studentFirstName = studentName.split(" ")[0] || "Learner";
  const studentGrade = activeStudent?.currentGrade || 6;
  const requestedCourse = searchParams.get("courseId");

  const [completedLevels, setCompletedLevels] = useState<number>(0);
  const [completedVideoWeeks, setCompletedVideoWeeks] = useState<number[]>([]);
  const [isEnrolled, setIsEnrolled] = useState<boolean>(Boolean(activeStudent?.isEnrolled));
  const [activeCourseId, setActiveCourseId] = useState<string>("");
  const [activeCourseTitle, setActiveCourseTitle] = useState<string>("");
  const [progressRetry, setProgressRetry] = useState(0);
  const [progressUnavailable, setProgressUnavailable] = useState(false);
  const [progressLoading, setProgressLoading] = useState(true);
  const [isSwitchCourseOpen, setIsSwitchCourseOpen] = useState<boolean>(false);
  const [otherCourses, setOtherCourses] = useState<Array<{ id: string; title: string; batchDate?: string; image?: string }>>([]);
  const [dynamicLevels, setDynamicLevels] = useState<Array<{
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
  }>>([]);

  useEffect(() => {
    const controller = new AbortController();
    setProgressLoading(Boolean(studentId));
    setProgressUnavailable(false);
    setIsEnrolled(false);
    setActiveCourseId("");
    setActiveCourseTitle("");
    setCompletedLevels(0);
    setDynamicLevels([]);
    setCompletedVideoWeeks([]);
    setOtherCourses([]);
    async function load(path: string) {
      for (const timeout of [12_000, 30_000]) {
        try {
          const response = await fetch(path, { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)]) });
          if (response.ok || response.status < 500) return response;
        } catch { if (controller.signal.aborted) throw new Error("Request cancelled"); }
      }
      throw new Error("Learning service unavailable");
    }
    async function fetchStudentProgress() {
      if (!studentId) return;
      try {
        const course = requestedCourse ? "&courseId=" + encodeURIComponent(requestedCourse) : "";
        const [progress, studentDetail] = await Promise.allSettled([
          load(`/api/learning/progress?studentId=${encodeURIComponent(studentId)}${course}`),
          load(`/api/learning/student/${encodeURIComponent(studentId)}?${course.slice(1)}`),
        ]);
        if (controller.signal.aborted) return;
        const progressRes = progress.status === "fulfilled" ? progress.value : undefined;
        const studentDetailRes = studentDetail.status === "fulfilled" ? studentDetail.value : undefined;
        if (!progressRes?.ok && !studentDetailRes?.ok) setProgressUnavailable(true);

        if (progressRes?.ok) {
          const data = await progressRes.json();
          const hasEnrolment = Boolean(data.isEnrolled);
          if (hasEnrolment) setIsEnrolled(true);
          if (data.progress?.courseId) {
            setActiveCourseId(data.progress.courseId);
          } else if (data.activeEnrollments?.[0]?.courseId) {
            setActiveCourseId(data.activeEnrollments[0].courseId);
          }
          if (data.progress?.courseTitle) {
            setActiveCourseTitle(data.progress.courseTitle);
          } else if (data.activeEnrollments?.[0]?.courseTitle) {
            setActiveCourseTitle(data.activeEnrollments[0].courseTitle);
          }
          if (data.progress?.milestones) {
            const done = data.progress.milestones.filter((m: { completed: boolean }) => m.completed).length;
            setCompletedLevels(done);
          } else if (data.detailedProgress) {
            setCompletedLevels(data.detailedProgress.levelsDone || 0);
          }
          const videoWeeks = Array.isArray(data.completedVideoWeeks)
            ? data.completedVideoWeeks
            : Array.isArray(data.progress?.completedVideoWeeks)
              ? data.progress.completedVideoWeeks
              : [];
          setCompletedVideoWeeks(videoWeeks);
        }

        if (studentDetailRes?.ok) {
          const detail = await studentDetailRes.json();
          if (detail.isEnrolled) {
            setIsEnrolled(true);
          }
          if (detail.course?.id) {
            setActiveCourseId(detail.course.id);
          }
          if (detail.course?.title) {
            setActiveCourseTitle(detail.course.title);
          }
          if (Array.isArray(detail.levels) && detail.levels.length > 0) {
            setDynamicLevels(detail.levels);
          }
          if (Array.isArray(detail.otherCourses)) {
            setOtherCourses(detail.otherCourses);
          }
        }
      } catch { if (!controller.signal.aborted) setProgressUnavailable(true); }
      finally { if (!controller.signal.aborted) setProgressLoading(false); }
    }
    void fetchStudentProgress();
    return () => controller.abort();
  }, [studentId, requestedCourse, progressRetry]);

  useEffect(() => {
    const learner = students.find(row => row.id === studentId);
    const course = requestedCourse && learner?.activeCourseIds?.includes(requestedCourse) ? requestedCourse : !requestedCourse ? learner?.activeEnrollment?.courseId : undefined;
    if (learner?.isEnrolled && course) {
      setIsEnrolled(true);
      setActiveCourseId(previous => previous || course);
    }
  }, [students, studentId, requestedCourse, progressRetry]);

  const totalLevels = dynamicLevels.length > 0 ? dynamicLevels.length : 8;
  const currentLevel = Math.min(totalLevels, completedLevels + 1);
  const defaultInitialTask = completedLevels === 0 ? "level-1-problem-map" : "level-6-memory";

  // Dynamic URL query parameters for unique ID variations & state restoration
  const initialLesson = searchParams.get("lesson") || searchParams.get("lessonId");
  const initialWeekParam = Number(searchParams.get("week") || 0);
  const parsedLessonWeekMatch = initialLesson?.match(/lesson-(\d+)/i);
  const parsedLessonWeek = parsedLessonWeekMatch ? Number(parsedLessonWeekMatch[1]) : 0;
  const initialQuiz = searchParams.get("quiz");
  const initialViewParam = searchParams.get("view");
  const initialTabParam = searchParams.get("tab") as CourseSubTab | null;
  const initialTaskId = searchParams.get("taskId") || defaultInitialTask;
  const initialModuleId = searchParams.get("module");

  const [activeWeekNumber, setActiveWeekNumber] = useState<number>(
    initialWeekParam > 0 ? initialWeekParam : parsedLessonWeek > 0 ? parsedLessonWeek : 1
  );
  const [hasExplicitWeekSelection, setHasExplicitWeekSelection] = useState<boolean>(
    initialWeekParam > 0 || parsedLessonWeek > 0
  );

  useEffect(() => {
    if (!hasExplicitWeekSelection && currentLevel >= 1) {
      setActiveWeekNumber(currentLevel);
    }
  }, [currentLevel, hasExplicitWeekSelection]);

  const [activeView, setActiveView] = useState<ActiveTab>(
    initialViewParam === "learn-play"
      ? "learn-play"
      : initialViewParam === "build-task"
        ? "build-task"
        : initialQuiz
          ? "quiz"
          : initialViewParam === "lesson" || initialLesson
            ? "lesson"
            : "course"
  );
  const [activeRoadmapModuleId, setActiveRoadmapModuleId] = useState<string | null>(initialModuleId);
  const [completedModuleIds, setCompletedModuleIds] = useState<string[]>([]);
  const [totalXp, setTotalXp] = useState<number>(0);
  const [verifiedGame, setVerifiedGame] = useState<{ scope: string; attempts: LearningAttempt[]; enabledModules: string[] }>();
  const gameScope = studentId + ":" + activeCourseId;
  useEffect(() => {
    if (!studentId || !activeCourseId) return;
    const controller = new AbortController();
    fetch("/api/learning/games?" + new URLSearchParams({ studentId, courseId: activeCourseId, summary: "1" }), { signal: controller.signal, cache: "no-store" })
      .then(response => response.ok ? response.json() : null)
      .then(data => { if (!controller.signal.aborted && data?.enabled) setVerifiedGame({ scope: gameScope, attempts: data.attempts ?? [], enabledModules: data.enabledModules ?? [] }); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [studentId, activeCourseId, gameScope]);
  const managedGame = verifiedGame?.scope === gameScope ? verifiedGame : undefined;

  // Load persisted Road map module progress & XP from localStorage per student + course
  const roadmapStorageKey = `thinkova_roadmap_v1_${studentId}_${activeCourseId || "default"}`;
  useEffect(() => {
    if (!studentId) return;
    try {
      const raw = window.localStorage.getItem(roadmapStorageKey);
      setCompletedModuleIds([]);
      setTotalXp(0);
      if (raw) {
        const parsed = JSON.parse(raw) as { completedIds?: string[]; xp?: number };
        if (Array.isArray(parsed.completedIds)) setCompletedModuleIds(parsed.completedIds);
        if (typeof parsed.xp === "number") setTotalXp(parsed.xp);
      }
    } catch {
      // Ignore storage access errors
    }
  }, [studentId, roadmapStorageKey]);

  const handleCompleteRoadmapModule = (mod: RoadmapModule, earnedXp: number) => {
    if (completedModuleIds.includes(mod.id)) return;
    const nextIds = [...completedModuleIds, mod.id];
    const nextXp = totalXp + earnedXp;
    setCompletedModuleIds(nextIds);
    setTotalXp(nextXp);
    try {
      window.localStorage.setItem(
        roadmapStorageKey,
        JSON.stringify({ completedIds: nextIds, xp: nextXp })
      );
    } catch {
      // Ignore storage quota errors
    }
  };

  // Resolve currently active Learn & Play module
  const activeRoadmapModule: RoadmapModule | null = (() => {
    if (!activeRoadmapModuleId) {
      const wk = ROADMAP_WEEKS.find((w) => w.weekNumber === activeWeekNumber) || ROADMAP_WEEKS[0]!;
      return wk.modules[0] || null;
    }
    for (const wk of ROADMAP_WEEKS) {
      const found = wk.modules.find((m) => m.id === activeRoadmapModuleId);
      if (found) return found;
    }
    return ROADMAP_WEEKS[0]!.modules[0] || null;
  })();

  const activeModuleWeek = activeRoadmapModule
    ? ROADMAP_WEEKS.find((w) => w.weekNumber === activeRoadmapModule.weekNumber) || ROADMAP_WEEKS[0]!
    : ROADMAP_WEEKS[0]!;
  const activeModuleIdxInWeek = activeRoadmapModule
    ? activeModuleWeek.modules.findIndex((m) => m.id === activeRoadmapModule.id)
    : -1;
  const hasNextModuleInWeek =
    activeModuleIdxInWeek >= 0 && activeModuleIdxInWeek < activeModuleWeek.modules.length - 1;
  const effectiveCompletedModuleIds = managedGame
    ? [...completedModuleIds.filter(id => !managedGame.enabledModules.includes(id)), ...managedGame.attempts.filter(attempt => attempt.completed).map(attempt => attempt.moduleId)]
    : completedModuleIds;
  const activeModuleBlockingWeek = activeRoadmapModule
    ? firstIncompleteWeekBefore(activeRoadmapModule.weekNumber, effectiveCompletedModuleIds, completedLevels)
    : null;
  const [courseSubTab, setCourseSubTab] = useState<CourseSubTab>(
    initialTabParam === "doubts" || initialTabParam === "live" || initialTabParam === "progress" ? initialTabParam : "courses"
  );
  useEffect(() => {
    setCourseSubTab(initialTabParam === "doubts" || initialTabParam === "live" || initialTabParam === "progress" ? initialTabParam : "courses");
    if (!initialViewParam) setActiveView("course");
  }, [initialTabParam, initialViewParam]);
  const [activeTaskId, setActiveTaskId] = useState<string>(initialTaskId);
  const [isLessonCompleted, setIsLessonCompleted] = useState(false);

  // Live classes & recordings state
  const [beforeJoinList, setBeforeJoinList] = useState<BeforeJoinCheckItem[]>(BEFORE_YOU_JOIN_ITEMS);

  // "Ask a Question" Modal & Real-time Tutor Sync
  const [isAskModalOpen, setIsAskModalOpen] = useState(false);
  const doubts = useDoubts(studentId ? new URLSearchParams(activeView === "lesson" && activeCourseId ? { studentId, courseId: activeCourseId } : { studentId }).toString() : "");
  const conversation = <StudentDoubts store={doubts} />;

  // Dynamic navigation router with unique ID variations & browser history push
  const navigateView = (
    view: ActiveTab,
    opts?: {
      taskId?: string;
      tab?: CourseSubTab;
      lessonId?: string;
      quizId?: string;
      weekNumber?: number;
      courseId?: string;
      termId?: string;
      moduleId?: string;
    }
  ) => {
    setActiveView(view);
    if (opts?.tab) {
      setCourseSubTab(opts.tab);
    }
    if (opts?.taskId) {
      setActiveTaskId(opts.taskId);
    }
    if (opts?.weekNumber && opts.weekNumber >= 1) {
      setActiveWeekNumber(opts.weekNumber);
      setHasExplicitWeekSelection(true);
    }
    if (opts?.moduleId) {
      setActiveRoadmapModuleId(opts.moduleId);
    }

    // Synchronize URL query params so each state has a unique address
    const sp = new URLSearchParams();
    const courseId = opts?.courseId || requestedCourse;
    if (courseId) sp.set("courseId", courseId);
    if (opts?.termId) sp.set("termId", opts.termId);
    if (view !== "course") {
      sp.set("view", view);
    }
    if (view === "course" && (opts?.tab || courseSubTab) !== "courses") {
      sp.set("tab", opts?.tab || courseSubTab);
    }
    if (opts?.taskId) {
      sp.set("taskId", opts.taskId);
    }
    if (opts?.lessonId) {
      sp.set("lesson", opts.lessonId);
    }
    if (opts?.weekNumber && opts.weekNumber >= 1) {
      sp.set("week", String(opts.weekNumber));
    }
    if (opts?.quizId) {
      sp.set("quiz", opts.quizId);
    }
    if (opts?.moduleId) {
      sp.set("module", opts.moduleId);
    }
    const q = sp.toString();
    const url = q ? `/learning/${studentId}?${q}` : `/learning/${studentId}`;
    window.history.pushState({}, "", url);
  };

  // Sync state on popstate (browser back/forward button)
  useEffect(() => {
    const handlePopState = () => {
      const sp = new URLSearchParams(window.location.search);
      const v = (sp.get("view") as ActiveTab) || "course";
      const t = (sp.get("tab") as CourseSubTab) || "courses";
      const tid = sp.get("taskId") || "level-6-memory";
      const wk = Number(sp.get("week") || 0);
      const mid = sp.get("module");
      setActiveView(v);
      setCourseSubTab(t);
      if (wk > 0) {
        setActiveWeekNumber(wk);
        setHasExplicitWeekSelection(true);
      }
      if (mid) {
        setActiveRoadmapModuleId(mid);
      }
      if (tid === finalPortfolioTaskId || TASK_DEFINITIONS[tid]) {
        setActiveTaskId(tid);
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  // Toggle Before You Join checklist item
  const handleToggleBeforeJoin = (id: string) => {
    setBeforeJoinList((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, completed: !item.completed } : item
      )
    );
  };

  if (sessionError && !user) {
    return <main className="grid min-h-screen place-content-center gap-4 text-center" role="alert">
      <p>Your learning session could not be checked.</p>
      <button type="button" className="underline" onClick={() => void retrySession()}>Try again</button>
    </main>;
  }

  if (authLoading && !user) {
    return (
      <div className="relative flex min-h-screen w-full items-center justify-center bg-[#F4F3EE]">
        <LoadingSessionOverlay
          isOpen={true}
          message="Opening student portal..."
          subMessage="Loading your lessons, build quests, and live lab timings."
        />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen w-full bg-[#F4F3EE] text-[#0B0C0F] selection:bg-[#FF6026] selection:text-white">
      {/* App Sidebar v2 */}
      <AppSidebar activeItem="my-learning" />

      {/* Main Content Area */}
      <main className="flex-1 min-w-0 p-6 pt-20 sm:p-10 sm:pt-20 lg:p-12 overflow-y-auto">
        <div className="mx-auto max-w-[1140px]">

          {/* ========================================================================= */}
          {/* VIEW A: MAIN COURSE ROADMAP & SUBTABS                                     */}
          {/* ========================================================================= */}
          {activeView === "course" && (
            <div className="space-y-7">
              {activeCourseId && <CourseRelease key={studentId + activeCourseId} student={studentId} course={activeCourseId} />}
              <div>
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <h1 className="font-display text-[32px] sm:text-[36px] font-semibold text-[#0B0C0F] tracking-tight">
                    My learning
                  </h1>

                  {/* Switch course dropdown (matches Figma Image 2 & 7) */}
                  {isEnrolled && (
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setIsSwitchCourseOpen((o) => !o)}
                        className="inline-flex items-center gap-2 rounded-full border border-[#E5E2DA] bg-white px-4 py-2 text-xs font-semibold text-[#0B0C0F] shadow-xs hover:border-[#D0CCC2] transition cursor-pointer"
                      >
                        <Shuffle className="size-3.5 text-[#FF6B2C]" />
                        <span>Switch course</span>
                        <span className="flex size-5 items-center justify-center rounded-full bg-[#FFF2EB] text-[10px] font-bold text-[#FF6B2C]">
                          {1 + otherCourses.length}
                        </span>
                        <ChevronDown
                          className={cn(
                            "size-3.5 text-[#6B707B] transition-transform",
                            isSwitchCourseOpen && "rotate-180"
                          )}
                        />
                      </button>

                      {isSwitchCourseOpen && (
                        <>
                          <div
                            className="fixed inset-0 z-30"
                            onClick={() => setIsSwitchCourseOpen(false)}
                          />
                          <div className="absolute right-0 z-40 mt-2 w-[300px] rounded-[20px] border border-[#E5E2DA] bg-white p-3 shadow-[0_18px_48px_rgba(11,12,15,0.16)]">
                            <div className="flex items-center justify-between px-2 pb-2 text-[10px] font-bold uppercase tracking-wider text-[#8A8F9A]">
                              <span>Your courses</span>
                              <span>{1 + otherCourses.length} available</span>
                            </div>

                            <div className="space-y-1.5">
                              <button
                                type="button"
                                onClick={() => setIsSwitchCourseOpen(false)}
                                className="flex w-full items-center justify-between gap-2 rounded-2xl bg-[#0B0C0F] p-3 text-left text-white cursor-pointer"
                              >
                                <div className="min-w-0">
                                  <div className="truncate text-xs font-bold">
                                    {activeCourseTitle || "AI for Young Creators"}
                                  </div>
                                  <div className="mt-0.5 text-[11px] text-white/65">
                                    Level {currentLevel} of {totalLevels}
                                  </div>
                                </div>
                                <span className="shrink-0 rounded-full bg-[#FF6B2C] px-2.5 py-0.5 text-[10px] font-bold text-white">
                                  Viewing
                                </span>
                              </button>

                              {otherCourses.map((c) => (
                                <button
                                  key={c.id}
                                  type="button"
                                  onClick={() => {
                                    setIsSwitchCourseOpen(false);
                                    router.push(`/courses/${c.id}`);
                                  }}
                                  className="flex w-full items-center justify-between gap-2 rounded-2xl border border-[#EFECE5] bg-[#FAF9F5] p-3 text-left hover:border-[#D6D2C9] transition cursor-pointer"
                                >
                                  <div className="min-w-0">
                                    <div className="truncate text-xs font-semibold text-[#0B0C0F]">
                                      {c.title}
                                    </div>
                                    <div className="mt-0.5 text-[11px] text-[#7D828D]">
                                      {c.batchDate || "Upcoming batch"}
                                    </div>
                                  </div>
                                  <span className="shrink-0 rounded-full border border-[#E5E2DA] bg-white px-2 py-0.5 text-[10px] font-semibold text-[#5A5F6B]">
                                    Explore
                                  </span>
                                </button>
                              ))}
                            </div>

                            <button
                              type="button"
                              onClick={() => {
                                setIsSwitchCourseOpen(false);
                                router.push(`/explore?grade=${studentGrade}`);
                              }}
                              className="mt-2.5 flex w-full items-center justify-between border-t border-[#EFECE5] px-2 pt-2.5 text-xs font-semibold text-[#FF6B2C] hover:underline cursor-pointer"
                            >
                              <span>Explore more courses</span>
                              <ArrowRight className="size-3.5" />
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* Sub-Tabs (Courses, Live classes, Progress and certificates) */}
                <div className="mt-5 flex flex-wrap items-center gap-x-8 gap-y-2 border-b border-[#E3E0D9]">
                  <button
                    type="button"
                    onClick={() => navigateView("course", { tab: "courses" })}
                    className={cn(
                      "pb-3 text-sm font-semibold transition-all duration-200 cursor-pointer relative",
                      courseSubTab === "courses"
                        ? "text-[#0B0C0F] after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-[#FF6026]"
                        : "text-[#5A5F6B] hover:text-[#0B0C0F]"
                    )}
                  >
                    Courses
                  </button>

                  <button
                    type="button"
                    onClick={() => navigateView("course", { tab: "live" })}
                    className={cn(
                      "pb-3 text-sm font-semibold transition-all duration-200 cursor-pointer relative",
                      courseSubTab === "live"
                        ? "text-[#0B0C0F] after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-[#FF6026]"
                        : "text-[#5A5F6B] hover:text-[#0B0C0F]"
                    )}
                  >
                    Live classes
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateView("course", { tab: "doubts" })}
                    className={cn(
                      "pb-3 text-sm font-semibold transition-all duration-200 cursor-pointer relative",
                      courseSubTab === "doubts"
                        ? "text-[#0B0C0F] after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-[#FF6026]"
                        : "text-[#5A5F6B] hover:text-[#0B0C0F]"
                    )}
                  >
                    My doubts {doubts.items.length || ""}
                  </button>

                  <button
                    type="button"
                    onClick={() => navigateView("course", { tab: "progress" })}
                    className={cn(
                      "pb-3 text-sm font-semibold transition-all duration-200 cursor-pointer relative",
                      courseSubTab === "progress"
                        ? "text-[#0B0C0F] after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-[#FF6026]"
                        : "text-[#5A5F6B] hover:text-[#0B0C0F]"
                    )}
                  >
                    Progress and certificates
                  </button>
                </div>
              </div>

              {!isEnrolled && progressLoading ? (
                <p role="status">Checking your course access…</p>
              ) : !isEnrolled && progressUnavailable ? (
                <p role="alert">Could not check course access. <button onClick={() => setProgressRetry(value => value + 1)}>Retry</button></p>
              ) : !isEnrolled ? (
                <><div className="rounded-[28px] border border-dashed border-[#DCD8CF] bg-white p-8 text-center sm:p-14 shadow-sm">
                  <div className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-[#FFF2EB] text-[#FF6026]">
                    <BookOpen className="size-7" />
                  </div>

                  <span className="mt-4 inline-block rounded-full bg-amber-50 border border-amber-200 px-3 py-1 text-xs font-semibold text-amber-800">
                    No active course registered
                  </span>

                  <h2 className="mt-3 font-display text-[24px] sm:text-[30px] font-semibold text-[#0B0C0F] tracking-tight">
                    Enrol in a course to start {studentFirstName}&apos;s learning
                  </h2>

                  <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-[#5A5F6B]">
                    {studentName} is registered in Grade {studentGrade}, but has not enrolled in a course yet. Enrol in an AI, Robotics, or Coding track to unlock live in-school lab sessions, tutor coaching, and weekly interactive worlds.
                  </p>

                  <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
                    <button
                      type="button"
                      onClick={() => router.push(`/explore?grade=${studentGrade}`)}
                      className="inline-flex items-center gap-2 rounded-full bg-[#FF6026] px-7 py-3.5 text-sm font-semibold text-white shadow-[0_4px_16px_rgba(255,96,38,0.3)] transition hover:bg-[#E8531C] active:scale-95 cursor-pointer"
                    >
                      <span>Enrol in a course to start your learning</span>
                      <ArrowRight className="size-4" />
                    </button>

                    <button
                      type="button"
                      onClick={() => router.push("/home")}
                      className="rounded-full border border-[#DCD8CF] bg-white px-6 py-3.5 text-sm font-semibold text-[#0B0C0F] hover:bg-[#F8F7F4] transition cursor-pointer"
                    >
                      Return to Dashboard
                    </button>
                  </div>
                </div>{courseSubTab === "live" && studentId && <ClassFeedback key={studentId} studentId={studentId} />}</>
              ) : (
                <>
                  {courseSubTab === "doubts" && <section className="rounded-3xl bg-white p-6">
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><h2 className="text-xl font-semibold">Questions for your tutor</h2>
                      <button className="rounded-full bg-[#ff6026] px-5 py-3 text-sm font-semibold text-white" onClick={() => setIsAskModalOpen(true)}>Ask a question</button></div>
                    {conversation}</section>}
                  {/* Subtab 1: Courses Roadmap */}
                  {courseSubTab === "courses" && activeCourseId && (
                    <GameProgress
                      key={studentId + activeCourseId + ":" + (managedGame?.attempts.length ?? 0) + ":" + (managedGame?.attempts.filter(a => a.completed).length ?? 0)}
                      studentId={studentId}
                      courseId={activeCourseId}
                    />
                  )}
                  {courseSubTab === "courses" && (
                    <CourseRoadmapSection
                      isLessonCompleted={isLessonCompleted}
                      completedLevels={completedLevels}
                      currentLevel={currentLevel}
                      courseTitle={activeCourseTitle || "AI for Young Creators"}
                      dynamicLevels={dynamicLevels}
                      completedModuleIds={effectiveCompletedModuleIds}
                      completedVideoWeeks={completedVideoWeeks}
                      totalXp={totalXp}
                      verifiedXp={managedGame ? managedGame.attempts.reduce((sum, attempt) => sum + attempt.xp, 0) : undefined}
                      selectedWeekNumber={activeWeekNumber}
                      onSelectWeek={(wk) => {
                        setActiveWeekNumber(wk);
                        setHasExplicitWeekSelection(true);
                      }}
                      onStartModule={(mod) => {
                        const blockedBy = firstIncompleteWeekBefore(mod.weekNumber, effectiveCompletedModuleIds, completedLevels);
                        if (blockedBy !== null) {
                          setActiveWeekNumber(blockedBy);
                          setHasExplicitWeekSelection(true);
                          return;
                        }
                        navigateView("learn-play", {
                          weekNumber: mod.weekNumber,
                          moduleId: mod.id,
                        });
                      }}
                      onNavigateLesson={(weekNum) =>
                        navigateView("lesson", { weekNumber: weekNum || currentLevel })
                      }
                      onNavigateQuiz={() => navigateView("quiz")}
                      onNavigateBuildTask={(tid) =>
                        navigateView("build-task", { taskId: tid || defaultInitialTask })
                      }
                    />
                  )}

                  {/* Subtab 2: Live Classes View */}
                  {courseSubTab === "live" && (
                    <LiveClassesSection
                      studentId={studentId}
                      beforeJoinList={beforeJoinList}
                      onToggleBeforeJoin={handleToggleBeforeJoin}
                    />
                  )}

                  {/* Subtab 3: Progress and Certificates */}
                  {courseSubTab === "progress" && (
                    <ProgressCertificatesSection
                      key={studentId + ":" + activeCourseId}
                      courseId={activeCourseId || undefined}
                      studentId={studentId}
                      studentName={studentName}
                      onOpenPortfolio={(courseId, termId) => navigateView("build-task", { taskId: finalPortfolioTaskId, courseId, termId })}
                      onNavigateBuildTask={(tid) =>
                        navigateView("build-task", { taskId: tid || "level-6-memory" })
                      }
                      onNavigateLesson={(weekStr) =>
                        navigateView("lesson", { weekNumber: Number(weekStr) || currentLevel })
                      }
                    />
                  )}
                </>
              )}

            </div>
          )}

          {/* ========================================================================= */}
          {/* VIEW A2: INTERACTIVE LEARN & PLAY MODULE RUNNER                           */}
          {/* ========================================================================= */}
          {activeView === "learn-play" && activeRoadmapModule && activeCourseId && isEnrolled && activeModuleBlockingWeek !== null && (
            <section className="rounded-[24px] border border-[#E5E2DA] bg-white p-8 text-center shadow-sm" role="status">
              <h2 className="font-display text-xl font-semibold text-[#0B0C0F]">
                Week {activeRoadmapModule.weekNumber} is locked
              </h2>
              <p className="mt-2 text-sm text-[#5A5F6B]">
                Complete all modules in Week {activeModuleBlockingWeek} before starting Week {activeRoadmapModule.weekNumber}.
              </p>
              <button
                type="button"
                onClick={() => navigateView("course", { weekNumber: activeModuleBlockingWeek })}
                className="mt-5 inline-flex items-center justify-center rounded-full bg-[#0B0C0F] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#1E2028] transition cursor-pointer"
              >
                Go to Week {activeModuleBlockingWeek}
              </button>
            </section>
          )}
          {activeView === "learn-play" && activeRoadmapModule && activeCourseId && isEnrolled && activeModuleBlockingWeek === null && (
            <ManagedLearnPlay
              key={studentId + activeCourseId + activeRoadmapModule.id}
              studentId={studentId}
              courseId={activeCourseId}
              onVerifiedComplete={attempt => setVerifiedGame(previous => ({ scope: gameScope, enabledModules: previous?.scope === gameScope ? previous.enabledModules : [attempt.moduleId], attempts: [...(previous?.scope === gameScope ? previous.attempts.filter(row => row.moduleId !== attempt.moduleId) : []), attempt] }))}
              courseTitle={activeCourseTitle || "AI for Young Creators"}
              module={activeRoadmapModule}
              totalModulesInWeek={activeModuleWeek.modules.length}
              currentTotalXp={totalXp}
              hasNextModule={hasNextModuleInWeek}
              onBackToMap={() => navigateView("course", { weekNumber: activeRoadmapModule.weekNumber })}
              onCompleteModule={(mod, earnedXp) =>
                handleCompleteRoadmapModule(mod, earnedXp)
              }
              onNextModule={() => {
                if (hasNextModuleInWeek) {
                  const nextMod = activeModuleWeek.modules[activeModuleIdxInWeek + 1]!;
                  navigateView("learn-play", {
                    weekNumber: nextMod.weekNumber,
                    moduleId: nextMod.id,
                  });
                } else {
                  navigateView("course", { weekNumber: activeRoadmapModule.weekNumber });
                }
              }}
            />
          )}
          {activeView === "learn-play" && (!activeCourseId || !isEnrolled) && (
            <section className="rounded-2xl bg-white p-6" role="status">
              <p>{progressUnavailable ? "Learning progress could not be loaded." : "Checking your course access…"}</p>
              <button type="button" className="underline" onClick={() => setProgressRetry(value => value + 1)}>Retry</button>
            </section>
          )}

          {/* ========================================================================= */}
          {/* VIEW B: INTERACTIVE LESSON VIDEO PLAYER                                   */}
          {/* ========================================================================= */}
          {activeView === "lesson" && (() => {
            const lessonWeek = ROADMAP_WEEKS.find((w) => w.weekNumber === activeWeekNumber) || ROADMAP_WEEKS[0]!;
            const firstMod = lessonWeek.modules[0];
            return (
              <LessonPlayerSection
                studentId={studentId}
                courseId={activeCourseId}
                courseTitle={activeCourseTitle}
                weekNumber={activeWeekNumber}
                onSelectWeek={(week) => {
                  setIsLessonCompleted(false);
                  navigateView("lesson", { weekNumber: week });
                }}
                isLessonCompleted={isLessonCompleted}
                setIsLessonCompleted={setIsLessonCompleted}
                onVideoEnded={({ weekNumber: wk, lessonTitle }) => {
                  setCompletedVideoWeeks((prev) =>
                    prev.includes(wk) ? prev : [...prev, wk].sort((a, b) => a - b)
                  );
                  if (!studentId || !activeCourseId) return;
                  void fetch("/api/learning/progress", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      studentId,
                      courseId: activeCourseId,
                      action: "video_completed",
                      weekNumber: wk,
                      lessonTitle,
                    }),
                  }).catch(() => undefined);
                }}
                nextLabel={firstMod ? `Start Module 1: ${firstMod.gameLabel}` : "Start Learn & Play"}
                nextSubtitle={
                  firstMod
                    ? `Up next: ${firstMod.title} · ${firstMod.gameLabel} · ${firstMod.durationMin} min`
                    : undefined
                }
                onNavigateRoadmap={() => {
                  setIsLessonCompleted(false);
                  navigateView("course", { weekNumber: activeWeekNumber });
                }}
                onNextLesson={() => {
                  setIsLessonCompleted(false);
                  if (firstMod) {
                    const blockedBy = isWeekUnlocked(firstMod.weekNumber, effectiveCompletedModuleIds, completedLevels)
                      ? null
                      : firstIncompleteWeekBefore(firstMod.weekNumber, effectiveCompletedModuleIds, completedLevels);
                    if (blockedBy !== null) {
                      navigateView("course", { weekNumber: blockedBy });
                      return;
                    }
                    if (!managedGame?.enabledModules.includes(firstMod.id)) {
                      handleCompleteRoadmapModule(firstMod, firstMod.xpReward);
                    }
                    navigateView("learn-play", {
                      weekNumber: firstMod.weekNumber,
                      moduleId: firstMod.id,
                    });
                  } else {
                    navigateView("course", { weekNumber: activeWeekNumber });
                  }
                }}
                onNavigateQuiz={() => navigateView("quiz")}
                onNavigateBuildTask={(tid) =>
                  navigateView("build-task", { taskId: tid || "level-6-memory" })
                }
                onOpenAskModal={() => setIsAskModalOpen(true)}
                conversation={conversation}
              />
            );
          })()}

          {/* ========================================================================= */}
          {/* VIEW C: TEST QUIZ ENGINE                                                  */}
          {/* ========================================================================= */}
          {activeView === "quiz" && (
            <QuizSection
              studentId={studentId}
              courseId={activeCourseId}
              onCloseQuiz={() => navigateView("course")}
              onNextLesson={() => navigateView("course")}
              onReviewLesson={() => navigateView("lesson")}
              onQuizPassed={() => setIsLessonCompleted(true)}
            />
          )}

          {/* ========================================================================= */}
          {/* VIEW D: BUILD TASK WORKSPACE                                              */}
          {/* ========================================================================= */}
          {activeView === "build-task" && (
            <BuildTaskSection key={studentId + ":" + activeTaskId + ":" + (searchParams.get("termId") || "")}
              studentId={studentId}
              activeTaskId={activeTaskId}
              initialTermId={searchParams.get("termId") || undefined}
              onCloseTask={() => navigateView("course", activeTaskId === finalPortfolioTaskId ? { tab: "progress" } : undefined)}
              onNavigateLive={() => navigateView("course", { tab: "live" })}
            />
          )}

          {/* ========================================================================= */}
          {/* MODALS                                                                    */}
          {/* ========================================================================= */}
          <AskTutorModal
            isOpen={isAskModalOpen}
            onClose={() => setIsAskModalOpen(false)}
            studentId={studentId}
            courseId={activeCourseId || undefined}
            lessonTitle={activeView === "lesson" ? "Week " + activeWeekNumber : undefined}
            onQuestionSubmitted={doubts.add}
          />

        </div>
      </main>
    </div>
  );
}
