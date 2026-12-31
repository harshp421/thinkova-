"use client";

import { subscriptionPriceLabels, subscriptionGstLabel } from "@shared/lib/subscription-pricing";

import React, { useState, useMemo, useEffect } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Search,
  ChevronDown,
  ArrowRight,
  Bot,
  Cpu,
  Sparkles,
  Gamepad2,
  Box,
  Check,
  LayoutGrid,
} from "lucide-react";
import { AppSidebar } from "@/components/layout/AppSidebar";
import { useAuth } from "@/lib/auth-context";
import { tracksData, allCourses as initial, Course } from "@shared/data/tracks";
import { cn } from "@/lib/utils";
import { LoadingSessionOverlay } from "@/components/ui/LoadingSessionOverlay";
import { indiaDay } from "@shared/lib/admin-learners";

export default function ExplorePage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, activeStudent, isLoading: authLoading } = useAuth();

  // Task 2: Mandatory login or signup to explore courses
  useEffect(() => {
    if (!authLoading && !user) {
      router.replace("/login?redirectTo=/explore");
    }
  }, [authLoading, user, router]);

  const [catalog, setCourses] = useState<Course[]>();
  const allCourses = catalog ?? initial;
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/courses", { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]), cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok || !Array.isArray(data.courses)) throw Error("Course catalog unavailable.");
        if (!controller.signal.aborted) setCourses(data.courses);
      })
      .catch(() => { if (!controller.signal.aborted) setCourses(initial); });
    return () => controller.abort();
  }, []);
  const initialTrack = searchParams.get("track") || "all";
  const initialQuery = searchParams.get("q") || "";
  const [selectedTrack, setSelectedTrack] = useState<string>(initialTrack);
  const requestedGrade = Number(searchParams.get("grade"));
  const defaultGrade = Number.isInteger(requestedGrade) && requestedGrade >= 5 && requestedGrade <= 11
    ? requestedGrade : activeStudent?.currentGrade || 6;
  const [selectedGrade, setSelectedGrade] = useState(defaultGrade);
  useEffect(() => setSelectedGrade(defaultGrade), [defaultGrade]);
  const [isGradeDropdownOpen, setIsGradeDropdownOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState(initialQuery);
  const [filterKitOnly, setFilterKitOnly] = useState(false);
  const [filterStartsThisMonth, setFilterStartsThisMonth] = useState(false);
  const [sortBy, setSortBy] = useState<"starting_soon" | "az" | "shortest">("starting_soon");

  const studentName = activeStudent?.fullName || user?.fullName || "Learner";
  const today = indiaDay();

  // Filter courses based on track, grade, search and pills in real-time
  const filteredCourses = useMemo(() => {
    const list = allCourses.filter((course) => {
      // Real-time Class / Grade filter
      if (selectedGrade && (course.targetGrades?.length ? !course.targetGrades.includes(selectedGrade) : selectedGrade < course.minGrade || selectedGrade > course.maxGrade)) {
        return false;
      }
      // Track filter
      if (selectedTrack !== "all" && course.trackId !== selectedTrack) {
        return false;
      }
      // Search filter
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase();
        const matchesTitle = course.title.toLowerCase().includes(query);
        const matchesTrack = course.trackName.toLowerCase().includes(query);
        const matchesDesc = (course.whatTheyBuild || "").toLowerCase().includes(query);
        const matchesSummary = (course.summary || "").toLowerCase().includes(query);
        if (!matchesTitle && !matchesTrack && !matchesDesc && !matchesSummary) return false;
      }
      // Kit included filter
      if (filterKitOnly && !course.kitIncluded) {
        return false;
      }
      if (filterStartsThisMonth) {
        const start = new Date(course.nextBatchStartsAt ?? "");
        if (!Number.isFinite(+start)) return false;
        const startDay = indiaDay(start);
        if (startDay < today || startDay.slice(0, 7) !== today.slice(0, 7)) return false;
      }
      return true;
    });

    if (sortBy === "az") {
      return [...list].sort((a, b) => a.title.localeCompare(b.title));
    }
    if (sortBy === "shortest") {
      return [...list].sort((a, b) => parseInt(a.duration || "8", 10) - parseInt(b.duration || "8", 10));
    }
    if (selectedTrack === "all" && !searchQuery.trim()) {
      const order = [
        "robotics-starter",
        "game-design-starter",
        "electronics-starter",
        "ai-study-helper",
        "design-starter",
        "electronics-iot",
      ];
      return [...list].sort((a, b) => {
        const idxA = order.indexOf(a.id);
        const idxB = order.indexOf(b.id);
        return (idxA === -1 ? 99 : idxA) - (idxB === -1 ? 99 : idxB);
      });
    }

    return list;
  }, [allCourses, selectedTrack, selectedGrade, searchQuery, filterKitOnly, filterStartsThisMonth, today, sortBy]);

  const fitGradeCount = filteredCourses.length;

  const trackTabs = [
    { id: "all", label: "All tracks", icon: LayoutGrid },
    { id: "robotics", label: "Robotics", icon: Bot },
    { id: "electronics", label: "Electronics & IoT", icon: Cpu },
    { id: "ai", label: "AI & Agents", icon: Sparkles },
    { id: "games", label: "Game Design", icon: Gamepad2 },
    { id: "design", label: "Product & 3D", icon: Box },
  ];

  if (authLoading && !user) {
    return (
      <div className="relative flex min-h-screen w-full items-center justify-center bg-[#F9F8F5]">
        <LoadingSessionOverlay
          isOpen={true}
          message="Loading course catalogue..."
          subMessage="Fetching tracks and curriculum for your grade."
        />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen w-full bg-[#F9F8F5] text-[#0B0C0F] selection:bg-[#FF6026] selection:text-white">
      {/* Shared Dark Sidebar */}
      <AppSidebar activeItem="explore" />

      {/* Main Explore Content */}
      <div className="flex-1 min-w-0 flex flex-col p-6 pt-20 sm:p-10 sm:pt-20 lg:p-12 overflow-y-auto">
        {/* Header Strip: Explore + Search + Grade Selector */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <h1 className="font-display text-[32px] sm:text-[40px] font-normal leading-[1.1] tracking-[-0.025em] text-[#0B0C0F]">
              Explore
            </h1>
            <p className="mt-1 text-sm sm:text-base text-[#667085]">
              {allCourses.length} courses across {new Set(allCourses.map(c=>c.trackId)).size} tracks. Each one ends with something you build.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 sm:flex-nowrap">
            {/* Search Input */}
            <div className="relative min-w-0 flex-1 sm:w-[260px] sm:flex-none">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-[#8F94A0]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search courses"
                className="w-full rounded-full border border-[#E3DFD5] bg-white py-2 pl-9 pr-4 text-xs sm:text-sm text-[#0B0C0F] placeholder-[#8F94A0] shadow-sm outline-none transition focus:border-[#FF6026] focus:ring-2 focus:ring-[#FF6026]/15"
              />
            </div>

            {/* Grade Selector Dropdown */}
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => setIsGradeDropdownOpen(!isGradeDropdownOpen)}
                className="flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border border-[#0B0C0F] bg-[#0B0C0F] px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-[#1C1F28]"
              >
                <span>For Grade {selectedGrade}</span>
                <ChevronDown className="size-3.5 opacity-70" />
              </button>

              {isGradeDropdownOpen && (
                <div className="absolute right-0 top-full mt-2 z-30 w-36 rounded-2xl border border-[#EAE6DE] bg-white p-1.5 shadow-xl">
                  {[4, 5, 6, 7, 8, 9, 10, 11].map((grade) => (
                    <button
                      key={grade}
                      type="button"
                      onClick={() => {
                        setSelectedGrade(grade);
                        setIsGradeDropdownOpen(false);
                      }}
                      className={cn(
                        "w-full rounded-xl px-3 py-2 text-left text-xs font-semibold transition",
                        selectedGrade === grade
                          ? "bg-[#FFF2EB] text-[#FF6026]"
                          : "text-[#5A5F6B] hover:bg-[#F4F3EE] hover:text-[#0B0C0F]"
                      )}
                    >
                      Grade {grade}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Track Filter Cards Row (matching Image 2) */}
        <div className="mt-8 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {trackTabs.map((tab) => {
            const isSelected = selectedTrack === tab.id;
            const Icon = tab.icon;

            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={isSelected}
                onClick={() => setSelectedTrack(tab.id)}
                className={cn(
                  "flex flex-col justify-between rounded-2xl p-4 text-left transition-all duration-200 cursor-pointer",
                  isSelected
                    ? "bg-[#0E1015] text-white shadow-md"
                    : "border border-[#EAE6DE] bg-white text-[#0B0C0F] hover:border-[#D1CFC7] hover:shadow-sm"
                )}
              >
                <div className="flex items-center justify-between">
                  <div
                    className={cn(
                      "flex size-8 items-center justify-center rounded-xl",
                      isSelected
                        ? "bg-[#FF6026] text-white"
                        : "bg-[#FFF2EB] text-[#FF6026]"
                    )}
                  >
                    <Icon className="size-4" aria-hidden="true" />
                  </div>
                </div>

                <div className="mt-4">
                  <div
                    className={cn(
                      "text-xs sm:text-sm font-bold tracking-tight",
                      isSelected ? "text-white" : "text-[#0B0C0F]"
                    )}
                  >
                    {tab.label}
                  </div>
                  <div
                    className={cn(
                      "text-[11px] mt-0.5",
                      isSelected ? "text-white/60" : "text-[#8F94A0]"
                    )}
                  >
                    {allCourses.filter(c=>tab.id==="all"||tab.id===c.trackId).length} courses
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Sub-bar Filter & Counts */}
        <div className="mt-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-[#5A5F6B] pb-2">
          <div>
            <span>
              {catalog ? `${fitGradeCount} ${fitGradeCount === 1 ? "course matches" : "courses match"} your filters for Grade ${selectedGrade}` : "Checking your course matches…"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setFilterStartsThisMonth(!filterStartsThisMonth)}
              className={cn(
                "rounded-full border px-3 py-1.5 font-medium transition",
                filterStartsThisMonth
                  ? "border-[#FF6026] bg-[#FF6026] text-white"
                  : "border-[#E3DFD5] bg-white text-[#5A5F6B] hover:border-[#0B0C0F]"
              )}
            >
              Starts this month
            </button>

            <button
              type="button"
              onClick={() => setFilterKitOnly(!filterKitOnly)}
              className={cn(
                "rounded-full border px-3 py-1.5 font-medium transition",
                filterKitOnly
                  ? "border-[#FF6026] bg-[#FF6026] text-white"
                  : "border-[#E3DFD5] bg-white text-[#5A5F6B] hover:border-[#0B0C0F]"
              )}
            >
              Kit included
            </button>

            <select
              aria-label="Sort courses"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as "starting_soon" | "az" | "shortest")}
              className="rounded-full border border-[#E3DFD5] bg-white px-3 py-1.5 font-medium text-[#0B0C0F] outline-none cursor-pointer focus:border-[#FF6026]"
            >
              <option value="starting_soon">Sort: Starting soon</option>
              <option value="az">Sort: A–Z</option>
              <option value="shortest">Sort: Shortest first</option>
            </select>
          </div>
        </div>

        {/* Grid of Course Cards (matching Image 2) */}
        <div className="mt-6 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {!catalog && <p role="status">Loading courses…</p>}
          {catalog && !filteredCourses.length && <p role="status">No courses match these filters.</p>}
          {catalog && filteredCourses.map((course) => {
            const isEnrolled = activeStudent?.activeCourseIds?.includes(course.id) ??
              (activeStudent?.activeEnrollment?.status === "ENROLLED" && activeStudent.activeEnrollment.courseId === course.id);
            const courseHref = isEnrolled && activeStudent
              ? `/learning/${encodeURIComponent(activeStudent.id)}?${new URLSearchParams({ courseId: course.id })}`
              : `/courses/${encodeURIComponent(course.id)}`;
            const isPopular = course.id === "robotics-starter";
            const productImage = course.id === "robotics-starter" ? "/images/rover-color.png" : undefined;
            const photo = course.id === "ai-vision" ? "/images/course-smart-camera.webp" : course.image;
            const courseImage = productImage || photo || tracksData.find((track) => track.id === course.trackId)?.image || "/images/tracks-ai.png";

            return (
              <div
                key={course.id}
                onClick={() => router.push(courseHref)}
                className="group relative flex flex-col justify-between overflow-hidden rounded-[24px] border border-[#EAE6DE] bg-white shadow-sm transition-all duration-300 hover:border-[#FF6026] hover:shadow-md cursor-pointer"
              >
                {/* Top Badge */}
                {isPopular && (
                  <div className="absolute left-4 top-4 z-10 rounded-full bg-[#FF6026] px-3 py-1 text-[11px] font-bold text-white shadow-sm">
                    Popular in Grade {selectedGrade}
                  </div>
                )}
                {isEnrolled && (
                  <div className="absolute left-4 top-4 z-10 flex items-center gap-1 rounded-full bg-white/95 px-3 py-1 text-[11px] font-bold text-[#0B0C0F] shadow-sm">
                    <Check className="size-3 text-emerald-600" />
                    <span>You&apos;re enrolled</span>
                  </div>
                )}

                {/* Course Image Preview - Filled flush to borders, grayscale by default, vibrant color + zoom on hover */}
                <div className="relative aspect-[16/9] w-full overflow-hidden bg-[#F4F3EE]">
                  <Image
                    src={courseImage}
                    alt={course.title}
                    fill
                    sizes="(min-width: 1024px) 33vw, (min-width: 768px) 50vw, 100vw"
                    className={cn(
                      "object-center",
                      productImage ? "object-contain p-3" :
                        course.id === "ai-vision" || course.id === "electronics-iot" ? "object-cover" : "object-contain p-2"
                    )}
                  />
                </div>

                {/* Course Details */}
                <div className="flex flex-1 flex-col justify-between p-6">
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-[#FF6026]">
                      {course.trackName}
                    </span>

                    <h3 className="mt-1 text-base sm:text-[17px] font-bold text-[#0B0C0F] tracking-tight group-hover:text-[#FF6026] transition">
                      {course.title}
                    </h3>

                    <p className="mt-2 text-xs leading-[18px] text-[#5A5F6B]">
                      <span className="font-semibold text-[#0B0C0F]">You&apos;ll build:</span>{" "}
                      {course.whatTheyBuild}
                    </p>

                    {/* Metadata Pills */}
                    <div className="mt-4 flex flex-wrap items-center gap-1.5">
                      <span className="rounded-md bg-[#F4F3EE] px-2.5 py-1 text-[11px] font-medium text-[#5A5F6B]">
                        {course.grades}
                      </span>
                      <span className="rounded-md bg-[#F4F3EE] px-2.5 py-1 text-[11px] font-medium text-[#5A5F6B]">
                        {course.duration}
                      </span>
                      {course.kitIncluded && (
                        <span className="rounded-md bg-[#F4F3EE] px-2.5 py-1 text-[11px] font-medium text-[#5A5F6B]">
                          Kit included
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Bottom Price & Link */}
                  <div className="mt-6 grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-3 border-t border-[#F0ECE1] pt-4">
                    <div className="min-w-0 space-y-1">
                      <p className="text-base font-bold tabular-nums text-[#0B0C0F]">{subscriptionPriceLabels.monthly}</p>
                      <p className="text-xs leading-4 text-stone-600">or {subscriptionPriceLabels.yearly} · {subscriptionGstLabel}</p>
                      <p className="pt-1 text-xs font-medium text-stone-600">
                        {isEnrolled ? "Enrolled" : course.nextBatchStartsAt
                          ? "Starts " + new Date(course.nextBatchStartsAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })
                          : "Schedule to be announced"}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={event => { event.stopPropagation(); router.push(courseHref); }}
                      className="inline-flex min-h-10 min-w-[5rem] items-center justify-center gap-1 rounded-full border border-orange-200 px-3 text-sm font-semibold text-orange-800 hover:bg-orange-50"
                    >
                      <span>{isEnrolled ? "Open" : "View"}</span>
                      <ArrowRight className="size-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
