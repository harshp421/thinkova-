import { dbManager, dbRouter } from "@backend/database/client";
import type {
  EarnedBadgeItem,
  SkillMetricItem,
  StudentProgressSummary,
  TaskReviewRowItem,
} from "@shared/components/learning/types";
import { ROADMAP_WEEKS } from "@shared/data/roadmap-modules";
import { TASK_DEFINITIONS } from "@shared/data/learning-tasks";
import { learningCourseId, pilotModuleId, type LearningAttempt } from "@shared/lib/learning-checkpoint";
import { readAttempts } from "@backend/learning/repository";
import { activeLearningEnrollment, enrollmentProgress, matchesLearningCourse } from "./student-enrollment";

type Issued = { id: string; studentId: string; courseId: string; enrollmentId: string; issuedAt: Date; title?: string; revokedAt?: Date; showOnProfile?: boolean };
type CourseChoice = { id: string; title: string };
type SubmissionDoc = {
  id?: string;
  submissionId?: string;
  taskId: string;
  taskTitle?: string;
  levelNumber?: number;
  status: string;
  version?: number;
  submittedAt?: string | Date;
  reviewedAt?: string | Date;
  tutorFeedback?: string;
  rubricScores?: number[];
  totalScore?: number;
};

const LEVEL_TASK_IDS: Record<number, string> = {
  1: "level-1-problem-map",
  2: "level-2-prompts",
  3: "level-3-story",
  4: "level-4-quiz",
  5: "level-5-blueprint",
  6: "level-6-memory",
  7: "level-7-polish",
  8: "level-8-demo",
};

const roadmapById = new Map(ROADMAP_WEEKS.flatMap((w) => w.modules).map((m) => [m.id, m]));

function formatShortDate(value?: string | Date) {
  if (!value) return "Verified";
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return "Verified";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
}

export async function studentCertificate(studentId: string, requestedCourse?: string): Promise<(StudentProgressSummary & { courses: CourseChoice[]; portfolioTermId?: string }) | null> {
  const [student, enrollments, certificates] = await Promise.all([
    dbManager.commerce.getStudentById(studentId), dbManager.commerce.getEnrollmentsByStudentId(studentId),
    dbRouter.find<Issued>("certificates", { studentId, status: "ISSUED" }, { sort: { issuedAt: "desc" } }, "commerce"),
  ]);
  if (!student) return null;
  const issued = certificates.filter(row => !row.revokedAt && row.showOnProfile !== false);
  const active = activeLearningEnrollment(enrollments, requestedCourse);
  const record = issued.find((row) => enrollments.some((term) => term.id === row.enrollmentId && term.courseId === row.courseId) &&
    (active ? row.enrollmentId === active.id : !requestedCourse || matchesLearningCourse(row.courseId, requestedCourse)));
  const enrollment = record ? enrollments.find((term) => term.id === record.enrollmentId) : active;
  if (!enrollment?.courseId) return null;
  const courseId = enrollment.courseId;
  const hasManagedGames = Boolean(process.env.LEARNING_DATABASE_URL && matchesLearningCourse(courseId, learningCourseId));
  const courseIds = [...new Set(enrollments.filter((term) => term.courseId &&
    (term.status === "ENROLLED" || issued.some((row) => row.enrollmentId === term.id && row.courseId === term.courseId)))
    .map((term) => term.courseId!))];

  const [course, progress, batch, submissions, assessments, gameAttempts, catalog] = await Promise.all([
    dbManager.schools.getCourseById(courseId),
    enrollmentProgress(enrollment, enrollments),
    enrollment.cohortBatchId ? dbManager.schools.getBatch(enrollment.cohortBatchId) : Promise.resolve(null),
    dbRouter.find<SubmissionDoc>("build_submissions", { studentId, courseId, termId: enrollment.id }, undefined, "commerce"),
    dbManager.commerce.getAssessmentsByStudentId(studentId),
    hasManagedGames
      ? readAttempts({ studentId, enrollmentId: enrollment.id }).catch(() => [] as LearningAttempt[])
      : Promise.resolve([] as LearningAttempt[]),
    dbRouter.find<CourseChoice>("courses", { id: { $in: courseIds } }, undefined, "schools"),
  ]);

  const tutor = batch?.tutorId ? await dbManager.schools.getTutor(batch.tutorId) : null;
  const tutorName = tutor?.fullName || undefined;

  const courseTitle = course?.title || progress?.courseTitle || courseId;
  const milestones = progress?.milestones ?? [];
  const path = course?.weeklyPlan?.length ? course.weeklyPlan : milestones.map((row) => ({ week: row.weekNumber, title: row.title }));
  const totalLevels = path.length || progress?.totalWeeks || 0;
  const completedVideoWeeks = (progress?.completedVideoWeeks ?? []).filter((w) => w >= 1 && (totalLevels === 0 || w <= totalLevels));

  const completedGameIds = new Set(gameAttempts.filter((a) => a.completed).map((a) => a.moduleId));
  const completedWeeks = new Set<number>(milestones.filter((row) => row.completed).map((row) => row.weekNumber));
  if (hasManagedGames) {
    for (const wk of ROADMAP_WEEKS) {
      if (wk.weekNumber <= totalLevels && wk.modules.length > 0 && wk.modules.every((m) => completedGameIds.has(m.id))) {
        completedWeeks.add(wk.weekNumber);
      }
    }
  }
  const levelsDone = totalLevels > 0
    ? path.filter((w) => completedWeeks.has(w.week)).length
    : completedWeeks.size;

  const managedModulesInCourse = hasManagedGames
    ? ROADMAP_WEEKS.filter((w) => totalLevels === 0 || w.weekNumber <= totalLevels).flatMap((w) => w.modules)
    : [];
  const managedModuleIdSet = new Set(managedModulesInCourse.map((m) => m.id));
  const completedManagedCount = [...completedGameIds].filter((id) => managedModuleIdSet.has(id)).length;

  const totalLessons = hasManagedGames && managedModulesInCourse.length > 0
    ? totalLevels + managedModulesInCourse.length
    : totalLevels;
  const lessonsDone = hasManagedGames && managedModulesInCourse.length > 0
    ? completedVideoWeeks.length + completedManagedCount
    : Math.max(levelsDone, completedVideoWeeks.length);

  const gameMinutes = gameAttempts.reduce((sum, attempt) => {
    const def = roadmapById.get(attempt.moduleId);
    const duration = def?.durationMin ?? 15;
    if (attempt.completed) return sum + duration;
    return sum + Math.round((duration * Math.min(5, Math.max(0, attempt.checkpoint.step))) / 5);
  }, 0);
  const videoMinutes = completedVideoWeeks.length * 18;
  const minutes = Math.max(progress?.completedMinutes || 0, videoMinutes + gameMinutes);

  const overallPercentage =
    totalLevels > 0 && levelsDone >= totalLevels
      ? 100
      : totalLessons > 0
        ? Math.min(100, Math.round((lessonsDone / totalLessons) * 100))
        : 0;

  const verifiedXp = gameAttempts.reduce((sum, attempt) => sum + attempt.xp, 0);

  // Build tasks from real MongoDB build_submissions & assessments
  const latestByTask = new Map<string, SubmissionDoc>();
  for (const sub of submissions) {
    const prev = latestByTask.get(sub.taskId);
    if (!prev || (sub.version ?? 0) >= (prev.version ?? 0)) latestByTask.set(sub.taskId, sub);
  }
  const buildTasks: TaskReviewRowItem[] = [];
  const reviewedLevels = new Set<number>();
  let buildTasksReviewed = 0;

  for (const sub of latestByTask.values()) {
    const def = TASK_DEFINITIONS[sub.taskId];
    const levelNumber = sub.levelNumber ?? def?.levelNumber ?? 1;
    const isReviewed = sub.status === "reviewed";
    if (isReviewed) {
      buildTasksReviewed++;
      reviewedLevels.add(levelNumber);
    }
    const score = typeof sub.totalScore === "number"
      ? sub.totalScore
      : Array.isArray(sub.rubricScores) && sub.rubricScores.length
        ? Math.round((sub.rubricScores.reduce((a, b) => a + b, 0) / (sub.rubricScores.length * 5)) * 100)
        : undefined;
    buildTasks.push({
      id: sub.submissionId || sub.id || sub.taskId,
      title: sub.taskTitle || def?.title || sub.taskId,
      levelNumber,
      levelDisplay: `Level ${levelNumber}`,
      badgeLabel: isReviewed ? (score !== undefined && score >= 90 ? "Great" : "Reviewed") : "Submitted",
      badgeType: isReviewed ? (score !== undefined && score >= 90 ? "great" : "good") : "due",
      actionLabel: isReviewed ? "View" : "Open",
      taskId: sub.taskId,
      ...(isReviewed
        ? {
            tutorFeedback: {
              tutorName: tutorName || "ThinkOva Tutor",
              grade: score !== undefined ? `${score >= 90 ? "Great" : "Good"} (${score}/100)` : "Reviewed",
              date: formatShortDate(sub.reviewedAt || sub.submittedAt),
              quote: sub.tutorFeedback || "Reviewed by your tutor.",
            },
          }
        : {}),
    });
  }

  const courseAssessments = assessments.filter(
    (a) =>
      a.cohortBatchId === enrollment.cohortBatchId &&
      (!a.courseId || matchesLearningCourse(a.courseId, courseId)),
  );
  for (const a of courseAssessments) {
    if (reviewedLevels.has(a.levelNumber)) continue;
    reviewedLevels.add(a.levelNumber);
    buildTasksReviewed++;
    const pct = Math.round((a.tutorScore / 5) * 100);
    buildTasks.push({
      id: a.id,
      title: a.projectTitle || a.levelTitle || `Level ${a.levelNumber} build`,
      levelNumber: a.levelNumber,
      levelDisplay: `Level ${a.levelNumber}`,
      badgeLabel: a.tutorScore >= 4 ? "Great" : "Good",
      badgeType: a.tutorScore >= 4 ? "great" : "good",
      actionLabel: "View",
      taskId: LEVEL_TASK_IDS[a.levelNumber],
      tutorFeedback: {
        tutorName: tutorName || "ThinkOva Tutor",
        grade: `${a.tutorScore >= 4 ? "Great" : "Good"} (${pct}/100)`,
        date: formatShortDate(a.createdAt),
        quote: a.tutorFeedback || "Evaluated during live class.",
      },
    });
  }

  const activeWeekNum = path.find((w) => !completedWeeks.has(w.week))?.week ?? (progress?.currentWeek ?? 1);
  const activeTaskId = LEVEL_TASK_IDS[activeWeekNum];
  if (activeTaskId && !latestByTask.has(activeTaskId) && !reviewedLevels.has(activeWeekNum) && TASK_DEFINITIONS[activeTaskId]) {
    const def = TASK_DEFINITIONS[activeTaskId]!;
    buildTasks.push({
      id: `upcoming-${activeTaskId}`,
      title: def.title,
      levelNumber: def.levelNumber,
      levelDisplay: `Level ${def.levelNumber}`,
      badgeLabel: "In progress",
      badgeType: "due",
      actionLabel: "Open",
      taskId: activeTaskId,
    });
  }
  buildTasks.sort((a, b) => a.levelNumber - b.levelNumber);

  // Verified badges from PostgreSQL Learn & Play attempts
  const badges: EarnedBadgeItem[] = gameAttempts.flatMap((attempt) =>
    attempt.badges.map((badgeId) => {
      const def = roadmapById.get(attempt.moduleId);
      const title =
        attempt.moduleId === pilotModuleId
          ? "Rule or AI completion badge"
          : def
            ? `${def.title} badge`
            : badgeId;
      return {
        id: `${attempt.id}:${badgeId}`,
        title,
        subtitle: `+${attempt.xp} XP · Module ${def ? `${def.weekNumber}.${def.moduleNumber}` : attempt.moduleId}`,
        earnedDate: "Verified",
      };
    }),
  );

  // Live skills computed from PostgreSQL game types + completed video weeks + reviewed tasks
  const skillBuckets: Array<{ name: string; gameTypes: string[] }> = [
    { name: "AI Foundations", gameTypes: ["rule-or-ai"] },
    { name: "Data & Prompting", gameTypes: ["train-and-test"] },
    { name: "Problem Framing", gameTypes: ["problem-picker"] },
    { name: "AI Safety", gameTypes: ["privacy-shield"] },
    { name: "Agent Design", gameTypes: ["pledge-builder"] },
  ];
  const skills: SkillMetricItem[] = hasManagedGames
    ? skillBuckets.map((bucket) => {
        const relevant = managedModulesInCourse.filter((m) => bucket.gameTypes.includes(m.gameType));
        if (!relevant.length) return { name: bucket.name, percentage: 0 };
        const earned = relevant.reduce((acc, mod) => {
          const attempt = gameAttempts.find((a) => a.moduleId === mod.id);
          if (!attempt) return acc;
          return acc + (attempt.completed ? 1 : attempt.checkpoint.step / 5);
        }, 0);
        const videoBoost = bucket.name === "AI Foundations" && completedVideoWeeks.length > 0 ? 0.5 : 0;
        const pct = Math.min(100, Math.round(((earned + videoBoost) / relevant.length) * 100));
        return { name: bucket.name, percentage: pct };
      })
    : [
        { name: "Course Concepts", percentage: overallPercentage },
        { name: "Hands-on Builds", percentage: totalLevels > 0 ? Math.min(100, Math.round((buildTasksReviewed / totalLevels) * 100)) : 0 },
      ];

  return {
    courseId, courseTitle, levelsDone, totalLevels, overallPercentage,
    tutorName,
    verifiedXp: hasManagedGames ? verifiedXp : undefined,
    completedVideoWeeks,
    portfolioTermId: !record && active?.cohortBatchId ? active.id : undefined,
    courses: courseIds.map((id) => ({ id, title: catalog.find((item) => item.id === id)?.title || id })),
    lessonsDone, totalLessons, timeLearning: `${Math.floor(minutes / 60)} h ${minutes % 60} m`,
    buildTasksReviewed, buildTasks, badges, skills,
    pathSteps: path.map((week) => ({
      weekNumber: week.week, weekLabel: `Week ${week.week}`, title: week.title,
      status: completedWeeks.has(week.week)
        ? "completed" : week.week === activeWeekNum ? "active" : "upcoming",
    })),
    certificate: {
      id: record?.id || enrollment.id, courseId, courseTitle, studentId,
      studentName: student.fullName, isUnlocked: Boolean(record),
      unlockedText: record ? (record.title || "Issued by Thinkova") : "Submit your final portfolio for tutor review. Thinkova checks eligibility and issues your certificate.",
      levelsCompleted: levelsDone, totalLevels, completionPercentage: overallPercentage,
      certificateCode: record?.id,
      tutorName,
      issuedAt: record ? new Date(record.issuedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : undefined,
    },
  };
}
