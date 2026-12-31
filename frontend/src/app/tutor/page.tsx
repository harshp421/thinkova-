"use client";

import React, { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { TutorWorkspace, type TutorSection } from "@/components/tutor/TutorWorkspace";
import {
  Check,
  Star,
  Award,
  AlertCircle,
  ShieldCheck,
} from "lucide-react";

import { useAuth } from "@/lib/auth-context";
import {RecordingLibrary} from "@/components/tutor/RecordingLibrary";
import { TutorCalendar } from "@/components/tutor/TutorCalendar";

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

import {DoubtInbox} from "@/components/doubts/DoubtInbox";
import {useDoubts} from "@/components/doubts/useDoubts";

export default function TutorDashboardPage() {
  const { user, isLoading, sessionError, retrySession } = useAuth();
  const router = useRouter();
  useEffect(() => {
    if (isLoading || sessionError || user?.role === "TUTOR") return;
    router.replace(user?.role === "SUPER_ADMIN" ? "/admin" : "/login-tutor");
  }, [isLoading, sessionError, user?.role, router]);
  if (sessionError) return <main id="main"><p role="alert">Unable to verify your tutor session.</p><button onClick={() => void retrySession()}>Retry</button></main>;
  if (isLoading || user?.role !== "TUTOR") return <main id="main"><p role="status">Loading Tutor Portal…</p></main>;
  return <TutorDashboard />;
}

function TutorDashboard() {
  const { user, logout } = useAuth();
  const [activeTab, setActiveTab] = useState<TutorSection>("dashboard");
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [tutorProfile, setTutorProfile] = useState<{ id: string; fullName: string; email: string; bio?: string; status: string; subject?:string; availability?:string } | null>(null);
  const [dataError, setDataError] = useState("");
  const [batchRetry, setBatchRetry] = useState(0);
  const [batches, setBatches] = useState<TutorBatch[]>([]);
  const [batchId, setBatchId] = useState("");
  const [batch, setBatch] = useState<TutorBatch | null>(null);
  const [roster, setRoster] = useState<RosterStudent[]>([]);
  const [assessments, setAssessments] = useState<AssessmentRecord[]>([]);
  const doubts = useDoubts(
    "all=true",
    ["dashboard", "notifications", "doubts"].includes(activeTab),
    activeTab === "doubts",
  );
  const [attendanceMap, setAttendanceMap] = useState<Record<string, "PRESENT" | "ABSENT">>({});

  const displayTutorName = tutorProfile?.fullName || user?.fullName || user?.username || "Tutor";
  const displayTutorInitials = displayTutorName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p.charAt(0).toUpperCase())
    .join("") || "TM";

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

  const loadedBatchKey = React.useRef("");
  const needsBatch = ["roster","assessments","schedule"].includes(activeTab);
  useEffect(() => {
    if (!needsBatch) return;
    const requestKey = `${batchId}#${batchRetry}`;
    if (loadedBatchKey.current === requestKey && batch !== null) {
      setIsLoading(false);
      return;
    }
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 15_000);
    async function loadBatch() {
      setIsLoading(true);
      setDataError("");
      try {
        const url = "/api/tutor/batches" + (batchId ? "?batchId=" + encodeURIComponent(batchId) : "");
        const res = await fetch(url, { cache: "no-store", signal: controller.signal });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || "Could not load the assigned batch.");
        if (controller.signal.aborted) return;
        loadedBatchKey.current = requestKey;
        setTutorProfile(data.tutor ?? null);
        setBatches(data.batches ?? []);
        setBatch(data.activeBatch ?? null);
        const learners: RosterStudent[] = data.roster ?? [];
        setRoster(learners);
        setAssessments(data.assessments ?? []);
        setAttendanceMap({});
        setSelectedStudentId("");
        setProjectTitle("");
        setStatusMessage(null);
      } catch (err) {
        if (!timedOut && (controller.signal.aborted || (err instanceof Error && err.name === "AbortError"))) return;
        setDataError(timedOut ? "Could not load the assigned batch." : err instanceof Error ? err.message : "Could not load the assigned batch.");
        setBatch(null); setRoster([]); setAssessments([]); setTutorProfile(null);
        loadedBatchKey.current = "";
      } finally {
        clearTimeout(timer);
        if (timedOut || !controller.signal.aborted) setIsLoading(false);
      }
    }
    void loadBatch();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchId, needsBatch, batchRetry]);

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

  const batchSection = ["roster", "assessments", "schedule"].includes(activeTab);
  return (
    <TutorWorkspace questions={doubts.items} doubtError={doubts.error} retryDoubts={doubts.retry} openBatch={id=>{setBatchId(id);setActiveTab("roster")}}
      section={activeTab} select={setActiveTab} name={displayTutorName} initials={displayTutorInitials}
      signOut={() => void logout().catch(() => setDataError("Sign-out failed. Please try again."))}>
        {batchSection && dataError && <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{dataError} <button onClick={() => setBatchRetry(value => value + 1)}>Retry</button></p>}
        {batchSection && batches.length > 0 && <label className="block text-sm font-medium">Assigned batch
          <select value={batchId || batch?.id || ""} disabled={isLoading} onChange={e => setBatchId(e.target.value)} className="ml-2 rounded-lg border border-stone-300 bg-white px-3 py-2">
            {!batch && <option value="">Select a batch</option>}
            {batches.map(row => <option key={row.id} value={row.id}>{row.batchCode}</option>)}
          </select></label>}
        {batchSection && isLoading && <p role="status">Loading assigned batch…</p>}
        {batchSection && !isLoading && !batch && !batches.length && !dataError && <p>No batch is assigned to this tutor yet.</p>}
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

        {activeTab==="doubts"&&<DoubtInbox store={doubts}/>}
        {activeTab==="live-classes"&&<TutorCalendar history={false} name={displayTutorName}/>}
        {activeTab==="recordings"&&<RecordingLibrary/>}

        {activeTab === "schedule" && !isLoading && batch && <section className="space-y-3 rounded-2xl border bg-white p-6">
          <h2 className="text-lg font-semibold">{[batch.schoolName, batch.batchCode].filter(Boolean).join(" · ")}</h2>
          <p>{[batch.dayOfWeek, [batch.startTime, batch.endTime].filter(Boolean).join(" – "), batch.labRoom].filter(Boolean).join(" · ")}</p>
          <p className="text-sm text-stone-600">{batch.status} · {roster.length} enrolled</p>
          <button className="text-sm font-medium underline" onClick={() => setActiveTab("live-classes")}>View calendar</button>
        </section>}

    </TutorWorkspace>
  );
}
