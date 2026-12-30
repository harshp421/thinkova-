"use client";

import { subscriptionPriceSummary } from "@shared/lib/subscription-pricing";

import {DoubtShortcut} from "@/components/doubts/Conversation";
import React, { useState, useEffect } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Search,
  ArrowRight,
  ClipboardList,
  Video,
  CheckCircle2,
  BookOpen,
} from "lucide-react";
import { AppSidebar } from "@/components/layout/AppSidebar";
import { useAuth } from "@/lib/auth-context";
import { useLearnerSubscription } from "@/lib/use-learner-subscription";
import { allCourses } from "@shared/data/tracks";
import { LoadingSessionOverlay } from "@/components/ui/LoadingSessionOverlay";

type HomeCourse = { id: string; title: string; trackName?: string; level: number; totalLevels: number; percentage: number };
type HomeProgress = { studentId: string } & (
  { status: "ready"; enrolled: boolean; completedLevels: number; courses: HomeCourse[] } |
  { status: "failed" }
);

export default function HomePage() {
  const router = useRouter();
  const { user, activeStudent, isLoading: authLoading, sessionError, retrySession } = useAuth();
  const [searchQuery, setSearchQuery] = useState("");

  // Authentication Guard: require login to view Home dashboard
  useEffect(() => {
    if (!authLoading && !user && !sessionError) {
      router.replace("/login");
    }
  }, [authLoading, user, router, sessionError]);

  const studentName = activeStudent?.fullName || user?.fullName || "Learner";
  const firstName = studentName.split(" ")[0];
  const studentGrade = activeStudent?.currentGrade || 6;
  const [progress, setProgress] = useState<HomeProgress>();
  const [progressAttempt, retryProgress] = useState(0);
  const studentId = activeStudent?.id;
  const subscription = useLearnerSubscription(user?.role === "PARENT" ? studentId : undefined);

  useEffect(() => {
    const controller = new AbortController();
    if (!studentId) return;
    setProgress(undefined);
    void fetch(`/api/learning/progress?studentId=${encodeURIComponent(studentId)}`, {
      cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
    }).then(async (res) => {
      if (!res.ok) throw Error("Progress unavailable");
      const data = await res.json();
      if (controller.signal.aborted) return;
      if (typeof data.isEnrolled !== "boolean") throw Error("Progress unavailable");
      setProgress({ studentId, status: "ready", enrolled: data.isEnrolled,
        completedLevels: data.progress?.milestones?.filter((m: { completed: boolean }) => m.completed).length || 0,
        courses: Array.isArray(data.courses) ? data.courses : [] });
    }).catch(() => { if (!controller.signal.aborted) setProgress({ studentId, status: "failed" }); });
    return () => controller.abort();
  }, [studentId, progressAttempt]);

  const currentProgress = progress?.studentId === studentId ? progress : undefined;
  const ready = currentProgress?.status === "ready" ? currentProgress : undefined;
  const progressError = currentProgress?.status === "failed";
  const progressLoading = !!studentId && !currentProgress;
  const hasActiveEnrolment = ready?.enrolled === true;
  const activeEnrolledCourses = ready?.courses ?? [];
  const completedLevels = ready?.completedLevels ?? 0;
  const activeLevel = activeEnrolledCourses[0]?.level ?? completedLevels + 1;
  const activeLessonNumber = completedLevels === 0 ? 1 : 3;
  const lessonTitle = completedLevels === 0 ? "From ideas to real outcomes" : "Connect the steps";
  const courseTitle = activeEnrolledCourses[0]?.title;
  const progressPercent = activeEnrolledCourses[0]?.percentage ?? 0;
  const currentStudentId = activeStudent?.id || "student";

  const greetingHour = new Date().getHours();
  const greetingText = greetingHour < 12 ? "Good morning" : greetingHour < 17 ? "Good afternoon" : "Good evening";
  const normalizedSearch = searchQuery.trim().toLowerCase();
  const filteredEnrolledCourses = normalizedSearch
    ? activeEnrolledCourses.filter((c) =>
        [c.title, c.trackName].filter(Boolean).some((v) => v!.toLowerCase().includes(normalizedSearch))
      )
    : activeEnrolledCourses;
  const filteredSuggestedCourses = allCourses.filter(
    (c) =>
      studentGrade >= c.minGrade &&
      studentGrade <= c.maxGrade &&
      (!hasActiveEnrolment || !activeEnrolledCourses.some((ac) => ac.id === c.id)) &&
      (!normalizedSearch ||
        [c.title, c.trackName, c.summary].filter(Boolean).some((v) => v!.toLowerCase().includes(normalizedSearch)))
  );

  if (sessionError && !user) return <main className="grid min-h-screen place-content-center gap-4 text-center" role="alert">
    <p>Your learning session could not be checked.</p><button className="underline" type="button" onClick={() => void retrySession()}>Try again</button>
  </main>;

  if (authLoading) {
    return (
      <div className="relative flex min-h-screen w-full items-center justify-center bg-[#F9F8F5]">
        <LoadingSessionOverlay
          isOpen={true}
          message="Loading your dashboard..."
          subMessage="Preparing your student learning tracks and course progress."
        />
      </div>
    );
  }

  if (!user) return null;
  if (!activeStudent) return <main className="grid min-h-screen place-content-center gap-4 text-center">
    <h1 className="text-2xl font-semibold">Choose a learner</h1>
    <Link href="/who-is-learning" className="font-semibold text-orange-700 underline">Manage learner profiles</Link>
  </main>;

  return (
    <div className="flex min-h-screen w-full bg-[#F9F8F5] text-[#0B0C0F] selection:bg-[#FF6026] selection:text-white">
      {/* Shared Dark Sidebar */}
      <AppSidebar activeItem="home" />

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col p-6 pt-20 sm:p-10 sm:pt-20 lg:p-12 overflow-y-auto">
        {/* Top Header: Greeting + Search */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="font-display text-[32px] sm:text-[40px] font-normal leading-[1.1] tracking-[-0.025em] text-[#0B0C0F]">
              {greetingText}, {firstName}
            </h1>
            <p className="mt-1.5 text-sm sm:text-base text-[#667085]">
              {progressLoading ? "Checking your course progress…" : progressError ? "Course progress could not be loaded." : hasActiveEnrolment
                ? "One thing is due this week. Let's get it done."
                : `Enrol in a course for Grade ${studentGrade} to start learning.`}
            </p>
          </div>

          {/* Search bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (searchQuery.trim()) {
                router.push(`/explore?q=${encodeURIComponent(searchQuery.trim())}`);
              }
            }}
            className="relative w-full sm:w-[320px]"
          >
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-[#8F94A0]" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search courses, tracks and lessons"
              aria-label="Search courses, tracks and lessons"
              className="w-full rounded-full border border-[#E3DFD5] bg-white py-2.5 pl-10 pr-4 text-xs sm:text-sm text-[#0B0C0F] placeholder-[#8F94A0] shadow-sm outline-none transition focus:border-[#FF6026] focus:ring-2 focus:ring-[#FF6026]/15"
            />
          </form>
        </div>

        {/* Top Grid: Hero Card + This Week (shown when enrolled) */}
        {progressLoading ? (
          <div className="mt-8 grid grid-cols-1 lg:grid-cols-12 gap-6 animate-pulse">
            <div className="lg:col-span-8 rounded-[28px] bg-[#EAE6DE] min-h-[260px]" />
            <div className="lg:col-span-4 rounded-[28px] bg-white border border-[#EAE6DE] min-h-[260px]" />
          </div>
        ) : hasActiveEnrolment && courseTitle && (
          <div className="mt-8 grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Main Hero Card (Up Next · Active Course) */}
            <div className="lg:col-span-8 relative flex flex-col justify-between overflow-hidden rounded-[28px] bg-[#0E1015] p-7 sm:p-8 text-white shadow-xl min-h-[300px]">
              <div className="pointer-events-none absolute inset-y-0 right-0 w-1/2 overflow-hidden opacity-45 sm:opacity-65">
                <Image
                  src="/images/explore-student-ai.jpg"
                  alt="Student in lab"
                  fill
                  priority
                  className="object-cover object-left"
                />
                <div className="absolute inset-0 bg-gradient-to-r from-[#0E1015] via-[#0E1015]/60 to-transparent" />
              </div>

              <div className="relative z-10 max-w-[460px]">
                <span className="inline-block rounded-full bg-[#FF6026]/20 border border-[#FF6026]/30 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-[#FF8B4E]">
                  Up Next · {completedLevels === 0 ? "10 min" : "12 min"}
                </span>

                <h2 className="mt-3.5 font-display text-[28px] sm:text-[34px] font-medium leading-[1.1] tracking-tight text-white">
                  {lessonTitle}
                </h2>

                <p className="mt-2 text-xs sm:text-sm text-white/70">
                  {courseTitle} · Level {activeLevel}, lesson {activeLessonNumber} of 5
                </p>
              </div>

              <div className="relative z-10 mt-6 sm:mt-10 flex flex-col sm:flex-row sm:items-center gap-4">
                <button
                  type="button"
                  onClick={() => router.push(`/learning/${currentStudentId}?lesson=${activeLessonNumber}`)}
                  className="flex items-center justify-center gap-2 rounded-full bg-[#FF6026] px-6 py-3 text-xs sm:text-sm font-semibold text-white shadow-[0_4px_16px_rgba(255,96,38,0.35)] transition hover:bg-[#E8531C] active:scale-95 cursor-pointer"
                >
                  {completedLevels === 0 ? "Start lesson" : "Resume lesson"}
                </button>

                <div className="flex items-center gap-3">
                  <span className="text-xs font-medium text-white/60">
                    Level {activeLevel} · {progressPercent}% done
                  </span>
                  <div className="h-1.5 w-24 sm:w-32 rounded-full bg-white/20 overflow-hidden">
                    <div className="h-full bg-[#FF6026] rounded-full" style={{ width: `${Math.max(4, progressPercent)}%` }} />
                  </div>
                </div>
              </div>
            </div>

            {/* This Week Widget */}
            <div className="lg:col-span-4 rounded-[28px] border border-[#EAE6DE] bg-white p-6 shadow-sm flex flex-col justify-between">
              <h3 className="text-base font-bold text-[#0B0C0F] tracking-tight">
                This week
              </h3>

              <div className="mt-4 space-y-4">
                {/* Item 1: Build task */}
                <div
                  onClick={() =>
                    router.push(
                      `/learning/${currentStudentId}?view=build-task&taskId=${
                        completedLevels === 0 ? "level-1-problem-map" : "level-6-memory"
                      }`
                    )
                  }
                  className="group flex cursor-pointer items-start gap-3 rounded-xl p-1 transition hover:bg-[#FAF9F5]"
                >
                  <div className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-[#FFF2EB] text-[#FF6026]">
                    <ClipboardList className="size-4" />
                  </div>
                  <div>
                    <h4 className="text-xs sm:text-sm font-semibold text-[#0B0C0F] group-hover:text-[#FF6026] transition">
                      Build task: {completedLevels === 0 ? "problem map and safety pledge" : "give your agent a memory"}
                    </h4>
                    <p className="text-[11px] text-[#8F94A0]">Due Fri, 9:00 PM</p>
                  </div>
                </div>

                {/* Item 2: Live class */}
                <div
                  onClick={() => router.push(`/learning/${currentStudentId}?tab=live`)}
                  className="group flex cursor-pointer items-start gap-3 rounded-xl p-1 transition hover:bg-[#FAF9F5]"
                >
                  <div className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-[#FFF2EB] text-[#FF6026]">
                    <Video className="size-4" />
                  </div>
                  <div>
                    <h4 className="text-xs sm:text-sm font-semibold text-[#0B0C0F] group-hover:text-[#FF6026] transition">
                      Live classes and recordings
                    </h4>
                    <p className="text-[11px] text-[#8F94A0]">
                      View your schedule and join a class
                    </p>
                  </div>
                </div>

                {/* Item 3: Lesson */}
                <div
                  onClick={() => router.push(`/learning/${currentStudentId}?lesson=${activeLessonNumber}`)}
                  className="group flex cursor-pointer items-start gap-3 rounded-xl p-1 transition hover:bg-[#FAF9F5]"
                >
                  <div className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-[#F0FDF4] text-emerald-600">
                    <CheckCircle2 className="size-4" />
                  </div>
                  <div>
                    <h4 className="text-xs sm:text-sm font-semibold text-[#0B0C0F] group-hover:text-emerald-700 transition">
                      Lesson {activeLessonNumber}: {lessonTitle}
                    </h4>
                    <p className="text-[11px] text-[#8F94A0]">
                      {completedLevels === 0 ? "Ready to begin" : "In progress"}
                    </p>
                  </div>
                </div>
              </div>

              <div className="pt-2 text-right">
                <Link
                  href="/calendar"
                  className="inline-flex min-h-10 items-center rounded-full px-4 text-sm font-semibold text-orange-700 hover:bg-orange-50"
                >
                  View Calendar <span aria-hidden="true" className="ml-1">&rarr;</span>
                </Link>
              </div>
            </div>
          </div>
        )}

        {hasActiveEnrolment && activeStudent.id &&
          <DoubtShortcut key={activeStudent.id} studentId={activeStudent.id}/>}
        {studentId && <Link href={"/learning/" + encodeURIComponent(studentId) + "?tab=live#class-feedback"}
          className="mt-4 inline-block text-sm font-semibold text-[#A53F16] hover:underline">Class feedback →</Link>}
        {/* Section: Your courses */}
        <div className="mt-12">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-bold text-[#0B0C0F] tracking-tight">
              Your courses
            </h2>
            <Link
              href="/explore"
              className="text-xs font-semibold text-[#FF6026] hover:underline flex items-center gap-1"
            >
              Explore all courses <span>&rarr;</span>
            </Link>
            {studentId && subscription.status === "expired" && (
              <Link href={"/checkout?" + new URLSearchParams({ renew: "1", studentId })}
                className="ml-4 text-sm font-semibold text-[#A53F16] hover:underline">
                Renew subscription
              </Link>
            )}
            {subscription.error && <button type="button" onClick={subscription.retry}
              className="ml-4 text-sm font-semibold text-[#A53F16] hover:underline">
              Retry checking subscription
            </button>}
          </div>

          {progressLoading ? (
            <p role="status" className="mt-5 h-36 rounded-[24px] bg-[#EAE6DE]/60 animate-pulse p-8 text-sm text-stone-600">Loading your courses…</p>
          ) : progressError ? (
            <p role="alert" className="mt-5">Course progress is temporarily unavailable.{" "}
              <button className="font-semibold text-orange-700 underline" onClick={() => {
                setProgress(undefined);
                retryProgress(value => value + 1);
              }}>Retry</button>
            </p>
          ) : hasActiveEnrolment && !activeEnrolledCourses.length ? (
            <p className="mt-5">Your enrolment is active. Course details are unavailable.</p>
          ) : !hasActiveEnrolment ? (
            <div className="mt-5 rounded-[24px] border border-dashed border-[#DCD8CF] bg-white p-8 text-center sm:p-10">
              <div className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-[#FFF2EB] text-[#FF6026]">
                <BookOpen className="size-6" />
              </div>
              <h3 className="mt-4 text-base font-bold text-[#0B0C0F]">
                No active course enrolment yet for {firstName}
              </h3>
              <p className="mx-auto mt-1.5 max-w-md text-xs sm:text-sm text-[#667085]">
                Enrol {firstName} in a course or explore the catalogue for Grade {studentGrade} to start learning.
              </p>
              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => router.push(`/explore?grade=${studentGrade}`)}
                  className="rounded-full bg-[#FF6026] px-5 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-[#E8531C] transition cursor-pointer"
                >
                  Explore Grade {studentGrade} courses &rarr;
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-6">
              {filteredEnrolledCourses.length === 0 ? (
                <p className="text-sm text-[#667085] col-span-full">No enrolled courses match &ldquo;{searchQuery}&rdquo;.</p>
              ) : filteredEnrolledCourses.map((enrolledCourse) => (
                <Link
                  key={enrolledCourse.id}
                  href={`/learning/${encodeURIComponent(currentStudentId)}?courseId=${encodeURIComponent(enrolledCourse.id)}`}
                  className="group flex flex-col sm:flex-row cursor-pointer overflow-hidden rounded-[24px] border border-[#EAE6DE] bg-white shadow-sm transition hover:border-[#FF6026]/40 hover:shadow-md"
                >
                  {/* Left Image Section */}
                  <div className="relative h-36 sm:h-auto w-full sm:w-44 shrink-0 bg-[#F4F3EE] flex items-center justify-center overflow-hidden">
                    <Image
                      src={allCourses.find((course) => course.id === enrolledCourse.id)?.image || "/images/rover-color.png"}
                      alt={enrolledCourse.title}
                      fill
                      className="object-contain p-2 grayscale transition-all duration-500 ease-out group-hover:grayscale-0 group-hover:scale-105"
                    />
                  </div>

                  {/* Right Details Section */}
                  <div className="flex flex-1 items-center justify-between p-5 sm:p-6 min-w-0 gap-4">
                    <div className="min-w-0">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-[#FF6026]">
                        {enrolledCourse.trackName || "STEM"}
                      </span>
                      <h3 className="mt-0.5 text-base sm:text-[17px] font-bold text-[#0B0C0F] line-clamp-2">
                        {enrolledCourse.title}
                      </h3>
                      <p className="mt-0.5 text-xs text-[#8F94A0]">
                        Level {enrolledCourse.level}{enrolledCourse.totalLevels ? ` of ${enrolledCourse.totalLevels}` : ""} · {enrolledCourse.percentage}% done
                      </p>
                      <div className="mt-3 h-1.5 w-36 sm:w-44 rounded-full bg-[#EAE6DE] overflow-hidden">
                        <div
                          className="h-full bg-[#FF6026] rounded-full"
                          style={{ width: `${Math.max(4, enrolledCourse.percentage)}%` }}
                        />
                      </div>
                    </div>

                    <div className="flex items-center gap-1 text-xs font-bold text-[#0B0C0F] group-hover:text-[#FF6026] transition shrink-0">
                      <span>Continue</span>
                      <ArrowRight className="size-3.5" />
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>

        {/* Section: Try next, for Grade {studentGrade} */}
        <div className="mt-12">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-bold text-[#0B0C0F] tracking-tight">
              Try next, for Grade {studentGrade}
            </h2>
            <Link
              href="/explore"
              className="text-xs font-semibold text-[#FF6026] hover:underline flex items-center gap-1"
            >
              Explore all courses <span>&rarr;</span>
            </Link>
          </div>

          <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-5">
            {filteredSuggestedCourses
              .slice(0, 3)
              .map((suggestedCourse) => (
                <div
                  key={suggestedCourse.id}
                  onClick={() => router.push(`/courses/${suggestedCourse.id}`)}
                  className="group flex cursor-pointer items-center justify-between rounded-2xl border border-[#EAE6DE] bg-white p-4 shadow-sm transition hover:border-[#FF6026]/40 hover:shadow-md"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="relative size-12 shrink-0 overflow-hidden rounded-xl bg-[#F4F3EE]">
                      <Image
                        src={suggestedCourse.image || "/images/tracks-rover.png"}
                        alt={suggestedCourse.title}
                        fill
                        className="object-contain p-1"
                      />
                    </div>
                    <div className="min-w-0">
                      <h4 className="text-xs sm:text-sm font-bold text-[#0B0C0F] truncate">
                        {suggestedCourse.title}
                      </h4>
                      <p className="text-[11px] text-[#8F94A0]">
                        {suggestedCourse.trackName} · {suggestedCourse.grades}
                      </p>
                      <p className="mt-1 text-xs text-[#5A5F6B]">{subscriptionPriceSummary}</p>
                    </div>
                  </div>
                  <ArrowRight className="size-4 text-[#8F94A0] group-hover:text-[#FF6026] transition shrink-0 ml-2" />
                </div>
              ))}
          </div>
        </div>
      </div>
    </div>
  );
}

