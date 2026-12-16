"use client";

import React, { useState, useEffect } from "react";
import { useParams, useSearchParams, useRouter } from "next/navigation";
import { BookOpen, ArrowRight } from "lucide-react";
import { AppSidebar } from "@/components/layout/AppSidebar";
import { useAuth } from "@/lib/auth-context";
import { cn } from "@/lib/utils";
import { TASK_DEFINITIONS } from "@shared/data/learning-tasks";
import {
  BEFORE_YOU_JOIN_ITEMS,
  PAST_RECORDINGS,
  LiveClassSession,
  BeforeJoinCheckItem,
  ReplayItem,
} from "@shared/data/live-classes";
import {
  ActiveTab,
  CourseSubTab,
  TutorQnAItem,
  CourseRoadmapSection,
  LiveClassesSection,
  ProgressCertificatesSection,
  LessonPlayerSection,
  QuizSection,
  BuildTaskSection,
  AskTutorModal,
  RecordingModal,
} from "@/components/learning";
import { LoadingSessionOverlay } from "@/components/ui/LoadingSessionOverlay";

export default function MyLearningPage() {
  const router = useRouter();
  const params = useParams();
  const searchParams = useSearchParams();
  const { user, activeStudent, isLoading: authLoading } = useAuth();

  // Authentication Guard: require login to view learning content
  useEffect(() => {
    if (!authLoading && !user) {
      router.replace("/login?redirectTo=/learning");
    }
  }, [authLoading, user, router]);

  const studentId = String(params?.studentId || activeStudent?.id || "");
  const studentName = activeStudent?.fullName || user?.fullName || "Learner";
  const studentFirstName = studentName.split(" ")[0] || "Learner";
  const studentGrade = activeStudent?.currentGrade || 6;

  const [completedLevels, setCompletedLevels] = useState<number>(0);
  const [isEnrolled, setIsEnrolled] = useState<boolean>(Boolean(activeStudent?.isEnrolled));
  const [activeCourseId, setActiveCourseId] = useState<string>("");
  const [activeCourseTitle, setActiveCourseTitle] = useState<string>("");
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
    async function fetchStudentProgress() {
      if (!studentId) return;
      try {
        const [progressRes, studentDetailRes] = await Promise.all([
          fetch(`/api/learning/progress?studentId=${encodeURIComponent(studentId)}`),
          fetch(`/api/learning/student/${encodeURIComponent(studentId)}`),
        ]);

        if (progressRes.ok) {
          const data = await progressRes.json();
          const hasEnrolment = Boolean(data.isEnrolled);
          setIsEnrolled(hasEnrolment);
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
        }

        if (studentDetailRes.ok) {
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
        }
      } catch {
        // Fallback default 0 for new students
      }
    }
    fetchStudentProgress();
  }, [studentId]);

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
    initialViewParam === "build-task"
      ? "build-task"
      : initialQuiz
      ? "quiz"
      : initialViewParam === "lesson" || initialLesson
      ? "lesson"
      : "course"
  );
  const [courseSubTab, setCourseSubTab] = useState<CourseSubTab>(
    initialTabParam === "live" || initialTabParam === "progress" ? initialTabParam : "courses"
  );
  const [activeTaskId, setActiveTaskId] = useState<string>(initialTaskId);
  const [isLessonCompleted, setIsLessonCompleted] = useState(false);

  // Live classes & recordings state
  const [beforeJoinList, setBeforeJoinList] = useState<BeforeJoinCheckItem[]>(BEFORE_YOU_JOIN_ITEMS);
  const [activeRecordingModal, setActiveRecordingModal] = useState<LiveClassSession | null>(null);

  // "Ask a Question" Modal & Real-time Tutor Sync
  const [isAskModalOpen, setIsAskModalOpen] = useState(false);
  const [tutorQnAList, setTutorQnAList] = useState<TutorQnAItem[]>([]);
  useEffect(() => {
    setTutorQnAList([]);
    if (!studentId || !activeCourseId) return;
    const controller = new AbortController();
    async function refresh() {
      const query = new URLSearchParams({ studentId, courseId: activeCourseId });
      const response = await fetch("/api/learning/tutor-question?" + query, {
        cache: "no-store", signal: controller.signal,
      }).catch(() => null);
      if (!response?.ok) return;
      const data = await response.json().catch(() => null);
      if (!data?.questions || controller.signal.aborted) return;
      setTutorQnAList(data.questions.map((item: {
        id: string; questionText: string; createdAt: string;
        tutorReply?: { message: string; tutorName: string; tutorRole: string; repliedAt: string };
      }) => ({
        id: item.id, question: item.questionText, askedAt: new Date(item.createdAt).toLocaleString(),
        tutorName: item.tutorReply?.tutorName ?? "", tutorRole: item.tutorReply?.tutorRole ?? "",
        reply: item.tutorReply?.message,
        repliedAt: item.tutorReply && new Date(item.tutorReply.repliedAt).toLocaleString(),
      })));
    }
    void refresh();
    window.addEventListener("focus", refresh);
    return () => { controller.abort(); window.removeEventListener("focus", refresh); };
  }, [studentId, activeCourseId]);

  // Dynamic navigation router with unique ID variations & browser history push
  const navigateView = (
    view: ActiveTab,
    opts?: {
      taskId?: string;
      tab?: CourseSubTab;
      lessonId?: string;
      quizId?: string;
      weekNumber?: number;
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

    // Synchronize URL query params so each state has a unique address
    const sp = new URLSearchParams();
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
      setActiveView(v);
      setCourseSubTab(t);
      if (wk > 0) {
        setActiveWeekNumber(wk);
        setHasExplicitWeekSelection(true);
      }
      if (tid && TASK_DEFINITIONS[tid]) {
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

  // Open replay recording modal
  const handleOpenRecording = (replay: ReplayItem) => {
    const session =
      PAST_RECORDINGS.find(
        (r) =>
          r.title.toLowerCase().includes(replay.title.toLowerCase().slice(0, 10)) ||
          r.id === replay.id
      ) ||
      PAST_RECORDINGS[0] ||
      null;
    setActiveRecordingModal(session);
  };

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
      <main className="flex-1 min-w-0 p-6 sm:p-10 lg:p-12 overflow-y-auto">
        <div className="mx-auto max-w-[1140px]">

          {/* ========================================================================= */}
          {/* VIEW A: MAIN COURSE ROADMAP & SUBTABS                                     */}
          {/* ========================================================================= */}
          {activeView === "course" && (
            <div className="space-y-7">
              {/* Header Title & Subtabs */}
              <div>
                <h1 className="font-display text-[32px] sm:text-[36px] font-semibold text-[#0B0C0F] tracking-tight">
                  My learning
                </h1>

                {/* Sub-Tabs (Courses, Live classes, Progress and certificates) */}
                <div className="mt-5 flex items-center gap-8 border-b border-[#E3E0D9]">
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

              {!isEnrolled ? (
                <div className="rounded-[28px] border border-dashed border-[#DCD8CF] bg-white p-8 text-center sm:p-14 shadow-sm">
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
                </div>
              ) : (
                <>
                  {/* Subtab 1: Courses Roadmap */}
                  {courseSubTab === "courses" && (
                    <CourseRoadmapSection
                      isLessonCompleted={isLessonCompleted}
                      completedLevels={completedLevels}
                      currentLevel={currentLevel}
                      courseTitle={activeCourseTitle}
                      dynamicLevels={dynamicLevels}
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
                      onOpenRecording={handleOpenRecording}
                    />
                  )}

                  {/* Subtab 3: Progress and Certificates */}
                  {courseSubTab === "progress" && (
                    <ProgressCertificatesSection
                      studentId={studentId}
                      studentName={studentName}
                      onNavigateBuildTask={(tid) =>
                        navigateView("build-task", { taskId: tid || "level-6-memory" })
                      }
                      onNavigateLesson={() => navigateView("lesson", { weekNumber: currentLevel })}
                    />
                  )}
                </>
              )}

            </div>
          )}

          {/* ========================================================================= */}
          {/* VIEW B: INTERACTIVE LESSON VIDEO PLAYER                                   */}
          {/* ========================================================================= */}
          {activeView === "lesson" && (
            <LessonPlayerSection
              studentId={studentId}
              courseId={activeCourseId}
              courseTitle={activeCourseTitle}
              weekNumber={activeWeekNumber}
              onSelectWeek={(week) => navigateView("lesson", { weekNumber: week })}
              isLessonCompleted={isLessonCompleted}
              setIsLessonCompleted={setIsLessonCompleted}
              onNavigateRoadmap={() => navigateView("course")}
              onNavigateQuiz={() => navigateView("quiz")}
              onNavigateBuildTask={(tid) =>
                navigateView("build-task", { taskId: tid || "level-6-memory" })
              }
              onOpenAskModal={() => setIsAskModalOpen(true)}
              tutorQnAList={tutorQnAList}
            />
          )}

          {/* ========================================================================= */}
          {/* VIEW C: TEST QUIZ ENGINE                                                  */}
          {/* ========================================================================= */}
          {activeView === "quiz" && (
            <QuizSection
              studentId={studentId}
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
            <BuildTaskSection
              studentId={studentId}
              activeTaskId={activeTaskId}
              onCloseTask={() => navigateView("course")}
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
            onQuestionSubmitted={(newItem) =>
              setTutorQnAList((prev) => [newItem, ...prev])
            }
          />

          <RecordingModal
            recording={activeRecordingModal}
            onClose={() => setActiveRecordingModal(null)}
          />

        </div>
      </main>
    </div>
  );
}
