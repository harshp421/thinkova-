import { requireStudentAccess } from "@backend/lib/student-access";
import { NextRequest, NextResponse } from "next/server";
import { dbManager, dbRouter } from "@backend/database/client";
import { activeLearningEnrollment, aiCreatorsCourseId, matchesLearningCourse } from "@backend/lib/student-enrollment";
import { ruleDefaults, type RuleValues } from "@shared/lib/admin-settings";

interface QuizQuestion {
  id: string;
  questionNumber: number;
  questionText: string;
  options: Array<{ id: string; text: string }>;
  correctOptionId: string;
  explanation: string;
  relatedLessonId?: string;
  relatedChapterTitle?: string;
}

// Pedagogical Knowledge Base for Level 6 Quiz (AI for Young Creators)
const level6QuizQuestions: QuizQuestion[] = [
  {
    id: "q1",
    questionNumber: 1,
    questionText: "What is the primary role of system instructions in an AI agent?",
    options: [
      { id: "A", text: "To increase GPU memory clock speed" },
      { id: "B", text: "To define the agent's persona, boundaries, and safe behavior" },
      { id: "C", text: "To format user messages into binary code" },
      { id: "D", text: "To play background audio during chat" },
    ],
    correctOptionId: "B",
    explanation: "System instructions ground the agent with its tone, role, and safety rules before user input is processed.",
    relatedLessonId: "lesson-2",
    relatedChapterTitle: "Agent instructions",
  },
  {
    id: "q2",
    questionNumber: 2,
    questionText: "Why should you test an agent with two different tasks?",
    options: [
      { id: "A", text: "To make it run faster" },
      { id: "B", text: "To check it works for more than one request" },
      { id: "C", text: "To add more steps" },
      { id: "D", text: "It is not needed" },
    ],
    correctOptionId: "B",
    explanation: "Multi-task evaluation verifies that the agent generalizes well and does not break when user goals vary.",
    relatedLessonId: "lesson-3",
    relatedChapterTitle: "Connecting two steps",
  },
  {
    id: "q3",
    questionNumber: 3,
    questionText: "What happens when an agent chains two sequential steps?",
    options: [
      { id: "A", text: "The output from step 1 becomes the input for step 2" },
      { id: "B", text: "The agent resets and forgets step 1" },
      { id: "C", text: "The computer shuts down" },
      { id: "D", text: "It converts text to numbers automatically" },
    ],
    correctOptionId: "A",
    explanation: "Chaining connects steps so information feeds forward seamlessly from step 1 to step 2.",
    relatedLessonId: "lesson-3",
    relatedChapterTitle: "Why order matters",
  },
  {
    id: "q4",
    questionNumber: 4,
    questionText: "How do you protect your agent from hallucinating answers?",
    options: [
      { id: "A", text: "By asking it to guess whenever unsure" },
      { id: "B", text: "By anchoring answers to verified school notes and asking it to say 'I don't know' when not found" },
      { id: "C", text: "By turning off the internet connection" },
      { id: "D", text: "By deleting the prompt history" },
    ],
    correctOptionId: "B",
    explanation: "Factual grounding restricts the agent to trusted reference material and establishes a polite fallback.",
    relatedLessonId: "lesson-5",
    relatedChapterTitle: "Improve and protect",
  },
  {
    id: "q5",
    questionNumber: 5,
    questionText: "What is a build task check designed to verify?",
    options: [
      { id: "A", text: "That the student typed 1000 words" },
      { id: "B", text: "That the agent meets key requirements (e.g. memory, safety, and correct answer format)" },
      { id: "C", text: "How fast the mouse moved" },
      { id: "D", text: "The screen brightness level" },
    ],
    correctOptionId: "B",
    explanation: "Automated checks verify functional criteria so the student knows their project is ready for tutor review.",
    relatedLessonId: "lesson-2",
    relatedChapterTitle: "Agent instructions",
  },
];

export async function GET(req: NextRequest) {
  const studentId = req.nextUrl.searchParams.get("studentId");
  const denied = await requireStudentAccess(req, studentId);
  if (denied) return denied;
  if (!(await quizEnrollment(studentId!, req.nextUrl.searchParams.get("courseId"), req.nextUrl.searchParams.get("level")))) {
    return NextResponse.json({ error: "Quiz unavailable for this enrolment." }, { status: 404 });
  }

  return NextResponse.json({
    success: true,
    title: "Test two tasks · quiz",
    courseTitle: "AI for Young Creators",
    levelNumber: 6,
    totalQuestions: level6QuizQuestions.length,
    passingScore: 3,
    questions: level6QuizQuestions.map((q) => ({
      id: q.id,
      questionNumber: q.questionNumber,
      questionText: q.questionText,
      options: q.options,
    })),
  });
}

async function quizEnrollment(studentId: string, course: unknown, level: unknown) {
  if ((course && (typeof course !== "string" || !matchesLearningCourse(course, aiCreatorsCourseId))) ||
      (level != null && level !== 6 && level !== "6")) return undefined;
  return activeLearningEnrollment(await dbManager.commerce.getEnrollmentsByStudentId(studentId), aiCreatorsCourseId);
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const studentId = String(body?.studentId || "").trim();
    const denied = await requireStudentAccess(req, studentId);
    if (denied) return denied;
    const enrollment = await quizEnrollment(studentId, body?.courseId, body?.levelNumber);
    if (!enrollment) return NextResponse.json({ error: "Quiz unavailable for this enrolment." }, { status: 404 });
    const answers = body?.answers;
    if (!answers || typeof answers !== "object" || Array.isArray(answers) ||
        Object.keys(answers).length !== level6QuizQuestions.length ||
        level6QuizQuestions.some((question) => !question.options.some((option) => option.id === answers[question.id]))) {
      return NextResponse.json({ error: "Answer all five questions before submitting." }, { status: 422 });
    }

    let correctCount = 0;
    const breakdown = level6QuizQuestions.map((q) => {
      const selected = answers[q.id] || "";
      const isCorrect = selected === q.correctOptionId;
      if (isCorrect) correctCount++;

      return {
        questionId: q.id,
        questionNumber: q.questionNumber,
        selectedOption: selected,
        correctOption: q.correctOptionId,
        isCorrect,
        explanation: q.explanation,
        relatedLessonId: q.relatedLessonId,
        relatedChapterTitle: q.relatedChapterTitle,
      };
    });

    const total = level6QuizQuestions.length;
    const policy = await dbRouter.get<{ values: RuleValues }>("admin_platform_rules", "commerce", "commerce");
    const threshold = Number.parseInt(String(policy?.values.passMark ?? ruleDefaults("commerce").passMark), 10);
    const required = Math.ceil(total * threshold / 100);
    const passed = correctCount >= required;

    // Diagnostic Feedback Engine
    let diagnosticFeedback = "";
    if (passed) {
      diagnosticFeedback = `${correctCount} of ${total} right. Lesson 4 is now open.`;
    } else {
      const missed = breakdown.find((b) => !b.isCorrect);
      if (missed) {
        diagnosticFeedback = `${correctCount} of ${total} right. You need ${required} to pass. Question ${missed.questionNumber} is about ${missed.relatedChapterTitle?.toLowerCase() || "testing"}, so lesson 3 will help.`;
      } else {
        diagnosticFeedback = `${correctCount} of ${total} right. You need ${required} to pass. Review lesson 3 and try again.`;
      }
    }

    if (passed) {
      // Preserve tutor grades and course-completion state. Quiz passes are their own enrolment record.
      await dbRouter.upsert("quiz_results", {
        id: `${enrollment.id}:test-two-tasks`, enrollmentId: enrollment.id, studentId,
        courseId: enrollment.courseId, levelNumber: 6, lastPassingScore: correctCount, passedAt: new Date(),
      }, "commerce");
    }

    return NextResponse.json({
      success: true,
      score: correctCount,
      totalQuestions: total,
      scoreFormatted: `${correctCount}/${total}`,
      passed,
      diagnosticFeedback,
      breakdown,
    });
  } catch (err: unknown) {
    const invalid = err instanceof SyntaxError;
    return NextResponse.json({ error: invalid ? "Invalid quiz request." : "Quiz evaluation temporarily unavailable." }, { status: invalid ? 400 : 503 });
  }
}
