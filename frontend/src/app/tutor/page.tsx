"use client";

import React, { useState, useEffect, useCallback } from "react";
import { TutorWorkspace, type TutorSection } from "@/components/tutor/TutorWorkspace";
import {
  Check,
  Star,
  Award,
  AlertCircle,
  Send,
  ShieldCheck,
  ExternalLink,
  RefreshCw,
  Upload,
  Cloud,
  FileVideo,
} from "lucide-react";

import { useAuth } from "@/lib/auth-context";
import { cn } from "@/lib/utils";
import { pendingRecording, queueRecording, readRecordingJob, uploadSourceRecording } from "@/lib/chunked-video-client";
import { TutorClassesPanel } from "@/components/tutor/TutorClassesPanel";

interface TutorBatch {
  id: string;
  batchCode: string;
  schoolId: string;
  schoolName: string | null;
  schoolCity: string;
  labRoom: string;
  dayOfWeek: string;
  startTime: string;
  endTime: string;
  gradeLevels: number[];
  confirmedStudentsCount: number;
  status: string;
}

interface RosterStudent {
  student: {
    id: string;
    fullName: string;
    currentGrade: number;
    section?: string;
    preferredTrack?: string;
    priorExperience?: string;
  };
  enrollment: {
    id: string;
    currentLevel: number;
    status: string;
    paymentPlan: string;
    courseId?: string;
  };
  progress?: { percent: number; title: string; milestones: string[] };
  parentName?: string;
  parentPhone?: string;
  parentEmail?: string;
  trackTitle?: string;
}

interface AssessmentRecord {
  courseId?: string;
  id: string;
  studentId: string;
  cohortBatchId: string;
  levelNumber: number;
  levelTitle: string;
  attendance: "PRESENT" | "ABSENT";
  projectTitle: string;
  projectArtifactUrl: string;
  tutorScore: number;
  tutorFeedback: string;
  safetyPledgeVerified: boolean;
  createdAt: string;
}

interface TutorQuestion {
  id: string;
  studentId: string;
  studentName: string;
  lessonTitle: string;
  questionText: string;
  attachmentName?: string;
  status: "submitted" | "answered";
  createdAt: string;
  tutorReply?: {
    tutorName: string;
    tutorRole: string;
    repliedAt: string;
    message: string;
  };
}

export default function TutorDashboardPage() {
  const { user, logout } = useAuth();
  const [activeTab, setActiveTab] = useState<TutorSection>("live-classes");
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [tutorProfile, setTutorProfile] = useState<{ id: string; fullName: string; email: string; bio?: string; status: string } | null>(null);
  const [dataError, setDataError] = useState("");
  const [batches, setBatches] = useState<TutorBatch[]>([]);
  const [batchId, setBatchId] = useState("");
  const [batch, setBatch] = useState<TutorBatch | null>(null);
  const [roster, setRoster] = useState<RosterStudent[]>([]);
  const [assessments, setAssessments] = useState<AssessmentRecord[]>([]);
  const [questions, setQuestions] = useState<TutorQuestion[]>([]);
  const [attendanceMap, setAttendanceMap] = useState<Record<string, "PRESENT" | "ABSENT">>({});

  const displayTutorName = tutorProfile?.fullName || user?.fullName || user?.username || "Tutor";
  const displayTutorInitials = displayTutorName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p.charAt(0).toUpperCase())
    .join("") || "TM";

  // Curriculum & Video Management State
  const [curriculumCourseId, setCurriculumCourseId] = useState<string>("");
  const [availableCourses, setAvailableCourses] = useState<Array<{
    id: string;
    title: string;
    grades: string;
    duration: string;
  }>>([]);
  const [myRecordings, setMyRecordings] = useState<{
    _id: string; title: string; courseId: string; courseTitle: string; batchId?: string; weekNumber: number; videoUrl: string;
  }[]>([]);
  const [videoScope, setVideoScope] = useState<"course" | "batch">("batch");
  const [storageMode, setStorageMode] = useState<"azure_blob" | "local_disk">("local_disk");
  const [sharedWeeklyPlan, setSharedWeeklyPlan] = useState<Array<{
    week: number;
    title: string;
    subtitle: string;
    videoUrl?: string;
    recordingDuration?: string;
    notes?: string;
    videoTitle?: string;
  }>>([]);
  const [isLoadingCurriculum, setIsLoadingCurriculum] = useState<boolean>(false);
  const [selectedEditWeek, setSelectedEditWeek] = useState<number | null>(null);
  const [uploadVideoUrl, setUploadVideoUrl] = useState<string>("");
  const [uploadVideoTitle, setUploadVideoTitle] = useState<string>("");
  const [uploadVideoDuration, setUploadVideoDuration] = useState<string>("");
  const [uploadVideoNotes, setUploadVideoNotes] = useState<string>("");
  const [isUploadingFile, setIsUploadingFile] = useState<boolean>(false);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [uploadedFileName, setUploadedFileName] = useState<string>("");
  const [isSavingVideo, setIsSavingVideo] = useState<boolean>(false);
  const [videoStatusMessage, setVideoStatusMessage] = useState<{ text: string; previewId?: string; resumeId?: string; type: "success" | "error" } | null>(null);

  const fetchSharedCurriculum = useCallback(async (cId: string, scopeBatchId?: string) => {
    setIsLoadingCurriculum(true);
    try {
      const qs = new URLSearchParams({ courseId: cId });
      if (scopeBatchId) qs.set("batchId", scopeBatchId);
      const res = await fetch(`/api/tutor/videos?${qs.toString()}`);
      if (!res.ok) throw new Error("Curriculum unavailable.");
      {
        const data = await res.json();
        const courses = Array.isArray(data.courses) ? data.courses : [];
        setAvailableCourses(courses);
        setMyRecordings(Array.isArray(data.recordings) ? data.recordings : []);
        const assigned = courses.some((course: { id: string }) => course.id === cId);
        setSharedWeeklyPlan(assigned ? data.weeklyPlan || [] : []);
        if (!assigned && courses[0]) setCurriculumCourseId(courses[0].id);
        if (data.storageMode === "azure_blob" || data.storageMode === "local_disk") {
          setStorageMode(data.storageMode);
        }
      }
    } catch {
      setAvailableCourses([]); setSharedWeeklyPlan([]); setMyRecordings([]);
    } finally {
      setIsLoadingCurriculum(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === "curriculum-videos") {
      fetchSharedCurriculum(
        curriculumCourseId,
        videoScope === "batch" && batch?.id ? batch.id : undefined
      );
    }
  }, [activeTab, curriculumCourseId, videoScope, batch?.id, fetchSharedCurriculum]);

  const detectBrowserVideoDuration = (file: File) => {
    try {
      const objectUrl = URL.createObjectURL(file);
      const videoEl = document.createElement("video");
      videoEl.preload = "metadata";
      videoEl.onloadedmetadata = () => {
        if (Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
          const mins = Math.max(1, Math.round(videoEl.duration / 60));
          setUploadVideoDuration(`${mins} min`);
        }
        URL.revokeObjectURL(objectUrl);
      };
      videoEl.onerror = () => URL.revokeObjectURL(objectUrl);
      videoEl.src = objectUrl;
    } catch {
      // Optional enhancement only
    }
  };

  const [recordingJobId, setRecordingJobId] = useState<string>();
  useEffect(() => {
    setRecordingJobId(user?.id ? pendingRecording(user.id) : undefined);
  }, [user?.id]);

  useEffect(() => {
    if (!recordingJobId || activeTab !== "curriculum-videos" || isUploadingFile) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const job = await readRecordingJob(recordingJobId!, controller.signal);
        if (controller.signal.aborted) return;
        if (job.status === "READY") {
          setVideoStatusMessage({ text: "Recording published.", previewId: job.videoId, type: "success" });
          await fetchSharedCurriculum(curriculumCourseId, videoScope === "batch" ? batch?.id : undefined);
        } else if (job.status === "failed") {
          setVideoStatusMessage({ text: job.error || "Recording processing failed.", resumeId: job.videoId, type: "error" });
        } else if (job.status === "UPLOADING") {
          setVideoStatusMessage({ text: "Reselect your original video to continue from the last received chunk.", type: "error" });
        } else {
          const stageMessage = job.progress >= 96
            ? (job.status === "queued" ? "Waiting to upload to Azure…" : "Uploading to Azure and verifying…")
            : (job.status === "queued" ? "Waiting for video processing…" : `Preparing video ${job.progress}%`);
          setVideoStatusMessage({ text: stageMessage, type: "success" });
          timer = setTimeout(check, 2500);
        }
      } catch {
        if (!controller.signal.aborted) timer = setTimeout(check, 5000);
      }
    }
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [recordingJobId, activeTab, isUploadingFile, fetchSharedCurriculum, curriculumCourseId, videoScope, batch?.id]);

  const handleVideoFileUpload = async (file: File, weekNumber: number) => {
    if (!user?.id) return;
    if (user.role === "TUTOR" && !batch?.id) {
      setVideoStatusMessage({ text: "Choose an assigned batch before uploading.", type: "error" });
      return;
    }
    setIsUploadingFile(true);
    setUploadProgress(0);
    setUploadVideoUrl("");
    setVideoStatusMessage(null);
    setUploadedFileName(file.name);
    detectBrowserVideoDuration(file);
    try {
      const result = await uploadSourceRecording({
        owner: user.id, file, courseId: curriculumCourseId, weekNumber,
        batchId: videoScope === "batch" && batch?.id ? batch.id : undefined,
        onProgress: setUploadProgress,
      });
      setRecordingJobId(result.videoId);
      setVideoStatusMessage({ text: "Source uploaded. You can leave while the recording is processed.", type: "success" });
    } catch (err: unknown) {
      setVideoStatusMessage({ text: err instanceof Error ? err.message : "Failed to upload video file.", type: "error" });
      setUploadedFileName("");
    } finally {
      setIsUploadingFile(false);
    }
  };

  const handleResumeVideo = async (videoId: string) => {
    setIsUploadingFile(true);
    try {
      await queueRecording(videoId);
      setRecordingJobId(videoId);
      setVideoStatusMessage({ text: "Recording queued for processing.", type: "success" });
    } catch (error) {
      setVideoStatusMessage({ text: error instanceof Error ? error.message : "Could not resume the recording.",
        resumeId: videoId, type: "error" });
    } finally { setIsUploadingFile(false); }
  };

  const handleSaveVideo = async (weekNumber: number) => {
    if (!uploadVideoUrl.trim()) return;
    setIsSavingVideo(true);
    setVideoStatusMessage(null);
    const scopedBatchId = videoScope === "batch" && batch?.id ? batch.id : undefined;
    try {
      const res = await fetch("/api/tutor/videos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          courseId: curriculumCourseId,
          weekNumber,
          title: uploadVideoTitle || `Level ${weekNumber} Studio Lab Session`,
          videoUrl: uploadVideoUrl.trim(),
          duration: uploadVideoDuration,
          notes: uploadVideoNotes,
          tutorName: displayTutorName,
          tutorId: tutorProfile?.id || user?.id,
          batchId: scopedBatchId,
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setVideoStatusMessage({
          text: `✓ Video for Level ${weekNumber} saved & synced in real time to enrolled students!`,
          type: "success",
        });
        setSelectedEditWeek(null);
        setUploadVideoUrl("");
        setUploadVideoNotes("");
        setUploadedFileName("");
        fetchSharedCurriculum(curriculumCourseId, scopedBatchId);
      } else {
        setVideoStatusMessage({ text: data.error || "Failed to save video.", type: "error" });
      }
    } catch {
      setVideoStatusMessage({ text: "Network error saving video.", type: "error" });
    } finally {
      setIsSavingVideo(false);
    }
  };

  // Assessment Form State
  const [selectedStudentId, setSelectedStudentId] = useState<string>("");
  const [levelNumber, setLevelNumber] = useState<number>(1);
  const [levelTitle, setLevelTitle] = useState<string>("Level 1");
  const [tutorScore, setTutorScore] = useState<number>(0);
  const [projectTitle, setProjectTitle] = useState<string>("");
  const [projectArtifactUrl, setProjectArtifactUrl] = useState<string>("");
  const [tutorFeedback, setTutorFeedback] = useState<string>("");
  const [safetyPledgeVerified, setSafetyPledgeVerified] = useState<boolean>(false);
  const [isSubmittingAssessment, setIsSubmittingAssessment] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<{ text: string; previewId?: string; type: "success" | "error" } | null>(null);

  // Doubts Form State
  const [replyTextMap, setReplyTextMap] = useState<Record<string, string>>({});
  const [isReplying, setIsReplying] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function loadBatch() {
      setIsLoading(true);
      setDataError("");
      try {
        const url = "/api/tutor/batches" + (batchId ? "?batchId=" + encodeURIComponent(batchId) : "");
        const res = await fetch(url, { cache: "no-store", signal: controller.signal });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || "Could not load the assigned batch.");
        if (controller.signal.aborted) return;
        setTutorProfile(data.tutor ?? null);
        setBatches(data.batches ?? []);
        setBatch(data.activeBatch ?? null);
        const learners: RosterStudent[] = data.roster ?? [];
        setRoster(learners);
        setAssessments(data.assessments ?? []);
        setAttendanceMap({});
        setCurriculumCourseId("");
        setSharedWeeklyPlan([]);
        setSelectedStudentId("");
        setProjectTitle("");
        setStatusMessage(null);
      } catch (err) {
        if (!controller.signal.aborted) {
          setDataError(err instanceof Error ? err.message : "Could not load the batch.");
          setBatch(null); setRoster([]); setAssessments([]); setTutorProfile(null);
        }
      } finally { if (!controller.signal.aborted) setIsLoading(false); }
    }
    void loadBatch();
    return () => controller.abort();
  }, [batchId]);

  const [doubtError, setDoubtError] = useState("");
  const [loadingDoubts, setLoadingDoubts] = useState(false);
  useEffect(() => {
    if (activeTab !== "doubts") return;
    const controller = new AbortController();
    async function loadQuestions() {
      setLoadingDoubts(true); setDoubtError("");
      try {
        const res = await fetch("/api/learning/tutor-question?all=true", { signal: controller.signal, cache: "no-store" });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Could not load questions.");
        if (!controller.signal.aborted) setQuestions(data.questions ?? []);
      } catch (err) {
        if (!controller.signal.aborted) setDoubtError(err instanceof Error ? err.message : "Could not load questions.");
      } finally { if (!controller.signal.aborted) setLoadingDoubts(false); }
    }
    void loadQuestions();
    return () => controller.abort();
  }, [activeTab]);

  const toggleAttendance = (studentId: string) => {
    setAttendanceMap((prev) => ({
      ...prev,
      [studentId]: prev[studentId] === "PRESENT" ? "ABSENT" : "PRESENT",
    }));
  };

  const handleStudentSelect = (studentId: string) => {
    setSelectedStudentId(studentId);
    setAssessmentCourseId("");
  };

  const [assessmentCourseId, setAssessmentCourseId] = useState("");
  const assessmentCourses = [...new Set(roster.filter(row => row.student.id === selectedStudentId)
    .flatMap(row => row.enrollment.courseId ? [row.enrollment.courseId] : []))];
  const selectedAssessmentCourse = assessmentCourses.includes(assessmentCourseId) ? assessmentCourseId :
    assessmentCourses.length === 1 ? assessmentCourses[0] : "";
  useEffect(() => {
    const existing = assessments.find(row => row.studentId === selectedStudentId &&
      row.courseId === selectedAssessmentCourse && row.levelNumber === levelNumber);
    setProjectTitle(existing?.projectTitle ?? "");
    setProjectArtifactUrl(existing?.projectArtifactUrl ?? "");
    setTutorScore(existing?.tutorScore ?? 0);
    setTutorFeedback(existing?.tutorFeedback ?? "");
    setSafetyPledgeVerified(existing?.safetyPledgeVerified ?? false);
  }, [assessments, selectedStudentId, selectedAssessmentCourse, levelNumber]);

  const handleSaveAssessment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedStudentId || !batch || isLoading) return;

    if (!attendanceMap[selectedStudentId] || !tutorScore || !tutorFeedback.trim()) {
      setStatusMessage({ type: "error", text: "Choose attendance, a score and feedback." });
      return;
    }
    setIsSubmittingAssessment(true);
    setStatusMessage(null);

    const payload = {
      studentId: selectedStudentId,
      cohortBatchId: batch.id,
      courseId: selectedAssessmentCourse || undefined,
      levelNumber,
      levelTitle,
      attendance: attendanceMap[selectedStudentId],
      projectTitle,
      projectArtifactUrl,
      tutorScore,
      tutorFeedback,
      safetyPledgeVerified,
    };

    try {
      const res = await fetch("/api/tutor/assessments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (data.success) {
        setStatusMessage({
          text: `Assessment for ${roster.find((r) => r.student.id === selectedStudentId)?.student.fullName} saved to MongoDB Atlas! Auto-queued for Saturday 6 PM parent report email & WhatsApp.`,
          type: "success",
        });

        // Refresh assessments list
        setAssessments((prev) => {
          const filtered = prev.filter(
            (a) => !(a.studentId === selectedStudentId && a.levelNumber === levelNumber)
          );
          return [data.assessment, ...filtered];
        });
      } else {
        setStatusMessage({ text: data.error || "Failed to save assessment.", type: "error" });
      }
    } catch {
      setStatusMessage({ text: "Network error saving assessment.", type: "error" });
    } finally {
      setIsSubmittingAssessment(false);
    }
  };

  const handleSendReply = async (questionId: string) => {
    const text = replyTextMap[questionId];
    if (!text || text.trim().length === 0) return;

    setIsReplying(questionId);
    setDoubtError("");
    try {
      const res = await fetch("/api/learning/tutor-question", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reply",
          questionId,
          message: text,
        }),
      });

      const data = await res.json();
      if (data.success) {
        setQuestions((prev) =>
          prev.map((q) => (q.id === questionId ? data.question : q))
        );
        setReplyTextMap((prev) => ({ ...prev, [questionId]: "" }));
      } else throw new Error(data.error || "Could not send this reply.");
    } catch (err) {
      setDoubtError(err instanceof Error ? err.message : "Could not send this reply.");
    } finally {
      setIsReplying(null);
    }
  };

  const batchSection = ["roster", "assessments", "portfolios", "schedule", "curriculum-videos"].includes(activeTab);
  return (
    <TutorWorkspace section={activeTab} select={setActiveTab} name={displayTutorName} initials={displayTutorInitials}
      signOut={() => void logout().catch(() => setDataError("Sign-out failed. Please try again."))}>
        {user?.role === "SUPER_ADMIN" && <a href="/admin/recordings" className="font-semibold underline">View published recordings</a>}
        {user?.role === "SUPER_ADMIN" && <a href="/admin/schools" className="font-semibold underline">School approvals</a>}
        {dataError && <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{dataError}</p>}
        {batchSection && batches.length > 0 && <label className="block text-sm font-medium">Assigned batch
          <select value={batchId || batch?.id || ""} disabled={isLoading} onChange={e => setBatchId(e.target.value)} className="ml-2 rounded-lg border border-stone-300 bg-white px-3 py-2">
            {!batch && <option value="">Select a batch</option>}
            {batches.map(row => <option key={row.id} value={row.id}>{row.batchCode}</option>)}
          </select></label>}
        {batchSection && isLoading && <p role="status">Loading assigned batch…</p>}
        {batchSection && !isLoading && !batch && !batches.length && !dataError && <p>No batch is assigned to this tutor yet.</p>}
        {activeTab === "profile" && <section className="space-y-4 rounded-2xl border bg-white p-6">
          <div className="flex items-center gap-4"><span className="grid size-14 place-items-center rounded-full bg-[#e4f0df] font-bold">{displayTutorInitials}</span>
            <div><h2 className="text-xl font-semibold">{displayTutorName}</h2><p className="text-sm text-stone-600">{tutorProfile?.email ?? user?.email}</p></div></div>
          {tutorProfile?.bio && <p>{tutorProfile.bio}</p>}
          {tutorProfile && <p className="text-sm">Profile status · {tutorProfile.status.toLowerCase()}</p>}
          <h3 className="font-semibold">Assigned batches</h3>
          {isLoading ? <p>Loading…</p> : batches.length ? <ul className="flex flex-wrap gap-2">{batches.map(row => <li key={row.id} className="rounded-md bg-stone-100 px-3 py-1 text-sm">{row.batchCode}</li>)}</ul> : <p>No assigned batches.</p>}
        </section>}
        {activeTab === "portfolios" && !isLoading && batch && <section className="grid gap-3 sm:grid-cols-2">
          {roster.length === 0 && <p>No enrolled students in this batch.</p>}
          {roster.map(row => <article key={row.enrollment.id} className="space-y-3 rounded-2xl border bg-white p-5">
            <h2 className="text-lg font-semibold">{row.student.fullName}</h2>
            <p className="text-sm">{row.progress?.title || row.trackTitle} · Level {row.enrollment.currentLevel}</p>
            {row.progress ? <><p className="text-sm font-medium">{row.progress.percent}% complete</p>
              <progress className="w-full accent-emerald-700" value={row.progress.percent} max={100} aria-label="Course completion" />
              <h3 className="text-sm font-semibold">Milestone badges</h3>
              {row.progress.milestones.length ? <ul className="flex flex-wrap gap-2">{row.progress.milestones.map((title, i) => <li key={i} className="rounded-full bg-emerald-50 px-3 py-1 text-xs text-emerald-900">{title}</li>)}</ul> : <p className="text-sm">No completed milestones yet.</p>}</> : <p className="text-sm">Course progress has not been recorded yet.</p>}
            <button className="text-sm font-semibold underline" onClick={() => { handleStudentSelect(row.student.id); setActiveTab("assessments"); }}>Review assessment</button>
          </article>)}
        </section>}

        {/* TAB 1: Roster & Attendance */}
        {activeTab === "roster" && !isLoading && batch && (
          <div className="bg-white rounded-2xl border border-[#E3E0D9] overflow-hidden shadow-sm">
            <div className="p-6 border-b border-stone-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-bold">Class Roster & Physical Lab Attendance</h2>
                <p className="text-xs text-stone-500 mt-0.5">
                  Click the toggle to mark learners Present or Absent for this session.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    const allPresent: Record<string, "PRESENT" | "ABSENT"> = {};
                    roster.forEach((r) => (allPresent[r.student.id] = "PRESENT"));
                    setAttendanceMap(allPresent);
                  }}
                  className="px-3 py-1.5 text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-lg border border-emerald-200 transition"
                >
                  Mark All Present
                </button>
              </div>
            </div>

            <div className="divide-y divide-stone-100">
              {roster.map((item) => {
                const isPresent = attendanceMap[item.student.id] === "PRESENT";
                return (
                  <div
                    key={item.student.id}
                    className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-stone-50/60 transition"
                  >
                    <div className="flex items-center gap-4">
                      <div className="w-11 h-11 rounded-full bg-orange-100 text-[#FF6026] flex items-center justify-center font-bold text-sm">
                        {item.student.fullName.charAt(0)}
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <p className="font-bold text-sm text-[#0B0C0F]">{item.student.fullName}</p>
                          <span className="text-[11px] font-semibold bg-stone-100 text-stone-600 px-2 py-0.5 rounded">
                            Grade {item.student.currentGrade} {item.student.section}
                          </span>
                        </div>
                        <p className="text-xs text-stone-500 mt-0.5">
                          Track: <strong className="text-stone-700">{item.trackTitle}</strong> · Level {item.enrollment.currentLevel}
                        </p>
                        <p className="text-[11px] text-stone-400 mt-0.5">
                          {[item.parentName, item.parentPhone].filter(Boolean).join(" · ")}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      <button
                        onClick={() => toggleAttendance(item.student.id)}
                        className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 ${
                          isPresent
                            ? "bg-emerald-600 text-white shadow-sm"
                            : "bg-rose-100 text-rose-700 border border-rose-200"
                        }`}
                      >
                        {!attendanceMap[item.student.id] ? "Mark attendance" : isPresent ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            Present in Lab
                          </>
                        ) : (
                          "Marked Absent"
                        )}
                      </button>

                      <button
                        onClick={() => {
                          handleStudentSelect(item.student.id);
                          setActiveTab("assessments");
                        }}
                        className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-stone-100 hover:bg-stone-200 text-stone-700 transition"
                      >
                        Assess &rarr;
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* TAB 2: Assessments */}
        {activeTab === "assessments" && !isLoading && batch && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            {/* Form Column */}
            <div className="lg:col-span-2 bg-white rounded-2xl border border-[#E3E0D9] p-6 lg:p-8 shadow-sm">
              <div className="border-b border-stone-100 pb-4 mb-6">
                <h2 className="text-lg font-bold">Record Weekly Lab Evaluation</h2>
                <p className="text-xs text-stone-500 mt-1">
                  Evaluations saved here are stored in MongoDB Atlas and auto-dispatched to parents on Saturdays at 18:00 IST via WhatsApp & Email.
                </p>
              </div>

              {statusMessage && (
                <div
                  className={`p-4 rounded-xl text-xs font-medium mb-6 flex items-start gap-3 ${
                    statusMessage.type === "success"
                      ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                      : "bg-rose-50 text-rose-800 border border-rose-200"
                  }`}
                >
                  <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                  <span>{statusMessage.text}</span>
                </div>
              )}

              <form onSubmit={handleSaveAssessment} className="space-y-6">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-2">
                      Select Student
                    </label>
                    <select
                      value={selectedStudentId}
                      onChange={(e) => { handleStudentSelect(e.target.value); setAssessmentCourseId(""); }}
                      className="w-full bg-[#F8F7F4] border border-stone-200 rounded-xl px-3.5 py-2.5 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-[#FF6026]"
                    >
                      {roster.filter((row, index) => roster.findIndex(member => member.student.id === row.student.id) === index).map((r) => (
                        <option key={r.student.id} value={r.student.id}>
                          {r.student.fullName} (Grade {r.student.currentGrade})
                        </option>
                      ))}
                    </select>
                  </div>

                  {selectedStudentId && <label className="block text-sm font-semibold">Attendance
                    <select required value={attendanceMap[selectedStudentId] ?? ""}
                      onChange={event => setAttendanceMap({ ...attendanceMap, [selectedStudentId]: event.target.value as "PRESENT" | "ABSENT" })}
                      className="mt-2 block w-full rounded-xl border border-stone-200 px-3 py-2">
                      <option value="" disabled>Choose attendance</option>
                      <option value="PRESENT">Present</option><option value="ABSENT">Absent</option>
                    </select>
                  </label>}
                  {assessmentCourses.length > 1 && (
                    <label className="block text-sm font-semibold">Course
                      <select required value={selectedAssessmentCourse} onChange={event => setAssessmentCourseId(event.target.value)}
                        className="mt-2 block w-full rounded-xl border border-stone-200 px-3 py-2">
                        <option value="">Choose a course</option>
                        {assessmentCourses.map(id => <option key={id} value={id}>{id}</option>)}
                      </select>
                    </label>
                  )}

                  <div>
                    <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-2">
                      Curriculum Level
                    </label>
                    <select
                      value={levelNumber}
                      onChange={(e) => {
                        const num = Number(e.target.value);
                        setLevelNumber(num);
                        setLevelTitle(`Level ${num} Milestone`);
                      }}
                      className="w-full bg-[#F8F7F4] border border-stone-200 rounded-xl px-3.5 py-2.5 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-[#FF6026]"
                    >
                      {Array.from({ length: 6 }, (_, i) => <option key={i} value={i + 1}>Level {i + 1}</option>)}
                    </select>
                  </div>
                </div>

                {/* Rating Stars */}
                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-2">
                    Tutor Score (1 to 5 Stars)
                  </label>
                  <div className="flex items-center gap-2">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button
                        type="button"
                        key={star}
                        onClick={() => setTutorScore(star)}
                        className={`p-2 rounded-xl transition ${
                          tutorScore >= star
                            ? "text-amber-500 bg-amber-50"
                            : "text-stone-300 bg-stone-100 hover:text-stone-400"
                        }`}
                      >
                        <Star className="w-6 h-6 fill-current" />
                      </button>
                    ))}
                    <span className="text-xs font-bold text-stone-600 ml-2">
                      {!tutorScore ? "Choose a score" : tutorScore === 5 ? "Exceptional Mastery" : tutorScore >= 4 ? "Proficient" : "Needs Review"}
                    </span>
                  </div>
                </div>

                {/* Project Details */}
                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-2">
                    Project / Milestone Title
                  </label>
                  <input
                    type="text"
                    value={projectTitle}
                    onChange={(e) => setProjectTitle(e.target.value)}
                    placeholder="Enter the submitted project title"
                    className="w-full bg-[#F8F7F4] border border-stone-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF6026]"
                  />
                </div>

                {/* Artifact Link */}
                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-2">
                    Project Artifact URL (Simulator / Code / Video)
                  </label>
                  <input
                    type="text"
                    value={projectArtifactUrl}
                    onChange={(e) => setProjectArtifactUrl(e.target.value)}
                    placeholder="Paste the submitted project URL"
                    className="w-full bg-[#F8F7F4] border border-stone-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF6026]"
                  />
                </div>

                {/* Tutor Feedback */}
                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-2">
                    Personalized Mentor Feedback (Visible to Parents)
                  </label>
                  <textarea
                    rows={3}
                    value={tutorFeedback}
                    onChange={(e) => setTutorFeedback(e.target.value)}
                    placeholder="Write constructive notes on what went well and what the student should review..."
                    className="w-full bg-[#F8F7F4] border border-stone-200 rounded-xl p-3.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF6026]"
                  />
                </div>

                {/* Safety Pledge */}
                <div className="flex items-center gap-3 bg-stone-50 p-4 rounded-xl border border-stone-200">
                  <input
                    type="checkbox"
                    id="safetyPledge"
                    checked={safetyPledgeVerified}
                    onChange={(e) => setSafetyPledgeVerified(e.target.checked)}
                    className="w-4 h-4 text-[#FF6026] rounded border-stone-300 focus:ring-[#FF6026]"
                  />
                  <label htmlFor="safetyPledge" className="text-xs font-medium text-stone-700 cursor-pointer">
                    Verified hardware safety pledge: Child safely disconnected power and handled soldering/cables under supervision.
                  </label>
                </div>

                <button
                  type="submit"
                  disabled={isSubmittingAssessment}
                  className="w-full py-3.5 rounded-xl font-bold text-sm bg-[#FF6026] text-white hover:bg-[#e05420] transition shadow-md flex items-center justify-center gap-2"
                >
                  <ShieldCheck className="w-4 h-4" />
                  {isSubmittingAssessment ? "Saving to Atlas..." : "Save Assessment to MongoDB Atlas"}
                </button>
              </form>
            </div>

            {/* Past Evaluations Sidebar */}
            <div className="space-y-4">
              <div className="bg-white rounded-2xl border border-[#E3E0D9] p-5 shadow-sm">
                <h3 className="text-sm font-bold text-stone-800 mb-3 flex items-center gap-2">
                  <Award className="w-4 h-4 text-[#FF6026]" />
                  Recorded Evaluations in Atlas ({assessments.length})
                </h3>
                {assessments.length === 0 ? (
                  <p className="text-xs text-stone-400 py-4 text-center">
                    No assessments submitted yet for this batch.
                  </p>
                ) : (
                  <div className="space-y-3 max-h-[500px] overflow-y-auto pr-1">
                    {assessments.map((asm) => {
                      const studentName = roster.find((r) => r.student.id === asm.studentId)?.student.fullName || asm.studentId;
                      return (
                        <div key={asm.id} className="p-3 bg-stone-50 rounded-xl border border-stone-200 text-xs space-y-1">
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-stone-900">{studentName}</span>
                            <span className="text-amber-500 font-bold">★ {asm.tutorScore}/5</span>
                          </div>
                          <p className="font-semibold text-stone-700">{asm.levelTitle}</p>
                          <p className="text-stone-500 text-[11px] line-clamp-2">"{asm.tutorFeedback}"</p>
                          <div className="pt-1 flex items-center justify-between text-[10px] text-stone-400">
                            <span>Status: {asm.attendance}</span>
                            <span>{new Date(asm.createdAt).toLocaleDateString()}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: Student Doubts Inbox */}
        {activeTab === "doubts" && (
          <div className="bg-white rounded-2xl border border-[#E3E0D9] p-6 lg:p-8 shadow-sm space-y-6">
            <div className="border-b border-stone-100 pb-4">
              <h2 className="text-lg font-bold">Student Doubts & Questions Inbox</h2>
              <p className="text-xs text-stone-500 mt-1">
                Questions asked by learners in the online learning player are routed here so you can unblock their build tasks.
              </p>
            </div>

            <div className="space-y-4">
              {doubtError && <p role="alert">{doubtError}</p>}
              {loadingDoubts && <p role="status">Loading questions…</p>}
              {!loadingDoubts && !doubtError && !questions.length && <p>No student questions yet.</p>}
              {questions.map((q) => (
                <div key={q.id} className="p-5 rounded-2xl border border-stone-200 bg-stone-50/50 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-full bg-blue-100 text-blue-700 flex items-center justify-center font-bold text-xs">
                        {q.studentName.charAt(0)}
                      </div>
                      <div>
                        <p className="text-xs font-bold">{q.studentName}</p>
                        <p className="text-[11px] text-stone-400">{q.lessonTitle}</p>
                      </div>
                    </div>

                    <span
                      className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
                        q.status === "answered"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {q.status === "answered" ? "Answered" : "Needs Reply"}
                    </span>
                  </div>

                  <div className="bg-white p-3.5 rounded-xl border border-stone-200 text-xs font-medium text-stone-800">
                    <p className="font-semibold text-stone-500 text-[10px] uppercase tracking-wider mb-1">
                      Student Question:
                    </p>
                    "{q.questionText}"
                    {q.attachmentName && (
                      <span className="mt-2 inline-flex items-center gap-1 text-[11px] text-blue-600 bg-blue-50 px-2 py-0.5 rounded">
                        Attachment: {q.attachmentName}
                      </span>
                    )}
                  </div>

                  {q.tutorReply ? (
                    <div className="bg-emerald-50/70 p-3.5 rounded-xl border border-emerald-200 text-xs">
                      <p className="font-bold text-emerald-900 text-[10px] uppercase tracking-wider mb-1">
                        Your Reply ({q.tutorReply.tutorName}):
                      </p>
                      <p className="text-emerald-800">{q.tutorReply.message}</p>
                    </div>
                  ) : (
                    <div className="space-y-2 pt-2">
                      <textarea
                        rows={2}
                        placeholder="Write mentor guidance for this student..."
                        value={replyTextMap[q.id] || ""}
                        onChange={(e) =>
                          setReplyTextMap({ ...replyTextMap, [q.id]: e.target.value })
                        }
                        className="w-full bg-white border border-stone-200 rounded-xl p-3 text-xs focus:outline-none focus:ring-2 focus:ring-[#FF6026]"
                      />
                      <button
                        onClick={() => handleSendReply(q.id)}
                        disabled={isReplying === q.id}
                        className="px-4 py-2 bg-[#0B0C0F] text-white text-xs font-bold rounded-xl hover:bg-stone-800 transition flex items-center gap-1.5"
                      >
                        <Send className="w-3 h-3" />
                        {isReplying === q.id ? "Sending..." : "Send Reply to Student"}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        <TutorClassesPanel history={activeTab === "recordings"} active={activeTab === "live-classes" || activeTab === "recordings"} onDoubts={() => setActiveTab("doubts")} />

        {activeTab === "schedule" && !isLoading && batch && <section className="space-y-3 rounded-2xl border bg-white p-6">
          <h2 className="text-lg font-semibold">{[batch.schoolName, batch.batchCode].filter(Boolean).join(" · ")}</h2>
          <p>{[batch.dayOfWeek, [batch.startTime, batch.endTime].filter(Boolean).join(" – "), batch.labRoom].filter(Boolean).join(" · ")}</p>
          <p className="text-sm text-stone-600">{batch.status} · {roster.length} enrolled</p>
          <button className="text-sm font-medium underline" onClick={() => setActiveTab("live-classes")}>Manage class sessions</button>
        </section>}

        {/* TAB 5: Curriculum & Lesson Videos (Shared ThinkOva to School & Real-time Tutor Uploads) */}
        {activeTab === "curriculum-videos" && (
          <div className="bg-white rounded-2xl border border-[#E3E0D9] p-6 lg:p-8 shadow-sm space-y-6">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-stone-100 pb-5">
              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="text-lg font-bold">Cloud uploads</h2>
                  <span className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-semibold text-stone-600">
                    <Cloud className="w-3 h-3 text-[#FF6026]" />
                    {storageMode === "azure_blob" ? "Azure Blob Cloud Storage" : "Direct Server Media Storage"}
                  </span>
                </div>
                <p className="text-xs text-stone-500 mt-1">
                  Choose a course, audience and week. File uploads publish to eligible learners after storage verification.
                </p>
              </div>

              {/* Course & Batch Scope Selectors */}
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-stone-500">Course:</span>
                  <select
                    value={curriculumCourseId}
                    disabled={isUploadingFile || isSavingVideo}
                    onChange={(e) => {
                      setCurriculumCourseId(e.target.value);
                      setSelectedEditWeek(null);
                      setVideoStatusMessage(null);
                    }}
                    className="rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-800 shadow-sm outline-none focus:border-[#FF6026]"
                  >
                    {availableCourses.length > 0 ? (
                      availableCourses.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title} ({c.grades})
                        </option>
                      ))
                    ) : (
                      <option value={curriculumCourseId}>No assigned courses</option>
                    )}
                  </select>
                </div>

                {batch?.id && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-stone-500">Scope:</span>
                    <select
                      value={videoScope}
                      disabled={isUploadingFile || isSavingVideo}
                      onChange={(e) => {
                        setVideoScope(e.target.value === "batch" ? "batch" : "course");
                        setSelectedEditWeek(null);
                        setUploadVideoUrl("");
                      }}
                      className="rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-800 shadow-sm outline-none focus:border-[#FF6026]"
                    >
                      {user?.role === "SUPER_ADMIN" && <option value="course">Course-wide (All Batches)</option>}
                      <option value="batch">Batch Only ({batch.batchCode})</option>
                    </select>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() =>
                    fetchSharedCurriculum(
                      curriculumCourseId,
                      videoScope === "batch" && batch?.id ? batch.id : undefined
                    )
                  }
                  disabled={isLoadingCurriculum}
                  className="p-1.5 rounded-lg border border-stone-200 text-stone-600 hover:bg-stone-50 transition"
                  title="Refresh Curriculum"
                >
                  <RefreshCw className={cn("w-4 h-4", isLoadingCurriculum && "animate-spin")} />
                </button>
              </div>
            </div>

            {videoStatusMessage && (
              <div
                className={`p-4 rounded-xl text-xs font-medium flex items-start gap-3 ${
                  videoStatusMessage.type === "success"
                    ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                    : "bg-rose-50 text-rose-800 border border-rose-200"
                }`}
              >
                <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                <span>{videoStatusMessage.text} {videoStatusMessage.previewId && <a className="underline" href={`/api/tutor/videos/upload/${videoStatusMessage.previewId}`} target="_blank" rel="noreferrer">Preview recording</a>}</span>
                {videoStatusMessage.resumeId && (
                  <button type="button" className="font-semibold underline" disabled={isUploadingFile}
                    onClick={() => void handleResumeVideo(videoStatusMessage.resumeId!)}>
                    {isUploadingFile ? "Resuming…" : "Resume transfer"}
                  </button>
                )}
              </div>
            )}

            {myRecordings.length > 0 && <section className="space-y-2 rounded-xl border border-stone-200 p-4">
              <h3 className="font-semibold">My published recordings</h3>
              <ul className="space-y-2 text-sm">
                {myRecordings.map(recording => <li key={recording._id}>
                  <a href={recording.videoUrl} className="font-medium underline">{recording.title}</a>
                  <span className="ml-2 text-stone-600">{recording.courseTitle} · Week {recording.weekNumber} · {recording.batchId || "Course-wide"}</span>
                </li>)}
              </ul>
            </section>}

            {/* Curriculum Week-by-Week Grid */}
            <div className="space-y-4">
              {sharedWeeklyPlan.length === 0 && !isLoadingCurriculum && (
                <div className="p-8 text-center text-xs text-stone-500 bg-stone-50 rounded-xl border border-dashed border-stone-200">
                  No weekly modules found for this course yet.
                </div>
              )}

              {sharedWeeklyPlan.map((item) => {
                const isEditing = selectedEditWeek === item.week;
                const hasVideo = Boolean(item.videoUrl);

                return (
                  <div
                    key={item.week}
                    className="p-5 rounded-2xl border border-stone-200 bg-stone-50/50 hover:bg-white transition space-y-4"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="flex items-start gap-3.5">
                        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#0B0C0F] text-xs font-bold text-white shadow-sm">
                          W{item.week}
                        </span>
                        <div>
                          <div className="flex items-center gap-2">
                            <h3 className="text-sm font-bold text-stone-900">{item.title}</h3>
                            {hasVideo ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                                <span className="size-1.5 rounded-full bg-emerald-600 animate-pulse" />
                                Live Video Active
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-700">
                                Awaiting Upload
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-stone-600 mt-0.5">{item.subtitle}</p>
                          {hasVideo && (
                            <p className="text-[11px] text-[#FF6026] font-mono mt-1 flex items-center gap-1 truncate max-w-lg">
                              <ExternalLink className="size-3 shrink-0" />
                              <span className="truncate">{item.videoUrl}</span>
                              {item.recordingDuration && <span className="text-stone-400">({item.recordingDuration})</span>}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={isUploadingFile || isSavingVideo}
                          onClick={() => {
                            if (isEditing) {
                              setSelectedEditWeek(null);
                            } else {
                              setSelectedEditWeek(item.week);
                              setUploadVideoTitle(item.videoTitle || `Level ${item.week}: ${item.title}`);
                              setUploadVideoUrl(item.videoUrl || "");
                              setUploadVideoDuration(item.recordingDuration || "");
                              setUploadVideoNotes(item.notes || "");
                              setUploadedFileName("");
                              setUploadProgress(0);
                            }
                          }}
                          className="px-3.5 py-1.5 text-xs font-semibold rounded-xl border border-stone-300 bg-white hover:bg-stone-100 transition shadow-sm cursor-pointer"
                        >
                          {isEditing ? "Close" : hasVideo ? "Update Video" : "+ Upload Video"}
                        </button>
                      </div>
                    </div>

                    {/* Inline Video Upload Form */}
                    {isEditing && (
                      <div className="mt-4 p-5 rounded-xl bg-white border border-[#FF6026]/30 shadow-inner space-y-4 animate-fade-in">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="text-xs font-bold text-[#FF6026] uppercase tracking-wider">
                            Upload Lab Recording for Week {item.week}
                          </h4>
                          <span className="text-[11px] text-stone-400">
                            {videoScope === "batch" && batch?.batchCode
                              ? `Publishes to ${batch.batchCode}`
                              : "Publishes course-wide & syncs live to student portals"}
                          </span>
                        </div>

                        {/* Option A: Direct File Upload (.mp4, .webm, .mov) */}
                        <div className="rounded-xl border border-dashed border-stone-300 bg-[#FAF9F5] p-4 space-y-2.5">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div className="flex items-center gap-3">
                              <div className="size-9 rounded-lg bg-[#FF6026]/10 text-[#FF6026] flex items-center justify-center shrink-0">
                                <FileVideo className="w-4 h-4" />
                              </div>
                              <div>
                                <p className="text-xs font-bold text-stone-800">
                                  Upload a video file up to 1 GiB
                                </p>
                                <p className="text-[11px] text-stone-500">
                                  {uploadedFileName
                                    ? `Selected: ${uploadedFileName}`
                                    : "MP4, M4V, WebM and MOV. Reselect the same file to resume an interrupted upload."}
                                </p>
                              </div>
                            </div>

                            <label className="inline-flex items-center gap-2 rounded-xl bg-[#0B0C0F] hover:bg-stone-800 px-4 py-2 text-xs font-semibold text-white transition cursor-pointer shrink-0">
                              <Upload className="w-3.5 h-3.5" />
                              <span>{isUploadingFile ? (uploadProgress >= 99 ? "Finishing source upload…" : `Uploading ${uploadProgress}%`) : "Upload and publish"}</span>
                              <input
                                type="file"
                                accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v"
                                disabled={isUploadingFile || isSavingVideo}
                                onChange={(e) => {
                                  const f = e.target.files?.[0];
                                  e.target.value = "";
                                  if (f) {
                                    void handleVideoFileUpload(f, item.week);
                                  }
                                }}
                                className="hidden"
                              />
                            </label>
                          </div>

                          {isUploadingFile && (
                            <div className="w-full h-1.5 rounded-full bg-stone-200 overflow-hidden">
                              <div
                                className="h-full bg-[#FF6026] transition-all duration-200"
                                style={{ width: `${uploadProgress}%` }}
                              />
                            </div>
                          )}
                        </div>

                        {/* Option B: Paste External URL / Edit Auto-filled URL */}
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                          <div className="md:col-span-2">
                            <label className="block text-[11px] font-bold text-stone-700 mb-1">
                              Video Title *
                            </label>
                            <input
                              type="text"
                              value={uploadVideoTitle}
                              onChange={(e) => setUploadVideoTitle(e.target.value)}
                              placeholder={`Level ${item.week}: ${item.title}`}
                              className="w-full rounded-xl border border-stone-300 p-2.5 text-xs outline-none focus:border-[#FF6026]"
                            />
                          </div>

                          <div>
                            <label className="block text-[11px] font-bold text-stone-700 mb-1">
                              Lesson Duration
                            </label>
                            <input
                              type="text"
                              value={uploadVideoDuration}
                              onChange={(e) => setUploadVideoDuration(e.target.value)}
                              placeholder="Recording duration"
                              className="w-full rounded-xl border border-stone-300 p-2.5 text-xs outline-none focus:border-[#FF6026]"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold text-stone-700 mb-1">
                            External video URL (YouTube, Vimeo, or CDN) *
                          </label>
                          <input
                            type="text"
                            value={uploadVideoUrl}
                            onChange={(e) => setUploadVideoUrl(e.target.value)}
                            placeholder="Paste the recording URL"
                            className="w-full rounded-xl border border-stone-300 p-2.5 text-xs font-mono outline-none focus:border-[#FF6026] focus:ring-1 focus:ring-[#FF6026]"
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold text-stone-700 mb-1">
                            Tutor Qualitative Lab Notes (optional)
                          </label>
                          <textarea
                            rows={2}
                            value={uploadVideoNotes}
                            onChange={(e) => setUploadVideoNotes(e.target.value)}
                            placeholder="Key takeaways, wiring diagrams to review, or safety checks..."
                            className="w-full rounded-xl border border-stone-300 p-2.5 text-xs outline-none focus:border-[#FF6026]"
                          />
                        </div>

                        <div className="flex items-center justify-end gap-3 pt-2">
                          <button
                            type="button"
                            onClick={() => setSelectedEditWeek(null)}
                            disabled={isUploadingFile || isSavingVideo}
                            className="px-4 py-2 text-xs font-semibold text-stone-600 hover:text-stone-900 cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSaveVideo(item.week)}
                            disabled={isSavingVideo || isUploadingFile || !uploadVideoUrl.trim()}
                            className="inline-flex items-center gap-2 rounded-xl bg-[#FF6026] hover:bg-[#E8531C] px-5 py-2 text-xs font-semibold text-white shadow-sm transition active:scale-95 disabled:opacity-50 cursor-pointer"
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>{isSavingVideo ? "Publishing to Students..." : "Save & Publish to Students"}</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
    </TutorWorkspace>
  );
}
