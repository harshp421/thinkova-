export interface SubmittedFile {
  data?: string;
  url?: string;
  id: string;
  name: string;
  size: string;
  type: string;
  uploadedAt: string;
}

export interface BuildTaskData {
  taskId: string;
  courseId: string;
  levelNumber: number;
  title: string;
  dueText: string;
  estimatedTime: string;
  levelBadge: string;
  brief: string;
  whatGoodLooksLike: string[];
  defaultFile: SubmittedFile;
  defaultNote: string;
  lastFeedback: {
    tutorName: string;
    tutorMeta: string;
    avatarInitials: string;
    quote: string;
  };
  stuckLinks: Array<{
    title: string;
    subtitle: string;
    type: "live" | "pdf";
  }>;
}

export const finalPortfolioTaskId = "course-final-portfolio";

export const finalPortfolioTask: BuildTaskData = {
  taskId: finalPortfolioTaskId, courseId: "", levelNumber: 0, title: "Final course portfolio",
  dueText: "Before certification", estimatedTime: "", levelBadge: "Course portfolio",
  brief: "Submit your final course project for your tutor to review. Include the work and explain what you built and learned.",
  whatGoodLooksLike: ["Show the completed project", "Explain your decisions", "Describe what you learned"],
  defaultFile: { id: "", name: "", size: "", type: "", uploadedAt: "" }, defaultNote: "",
  lastFeedback: { tutorName: "", tutorMeta: "", avatarInitials: "", quote: "" }, stuckLinks: [],
};

// Canonical task definitions matching Figma and course levels
export const TASK_DEFINITIONS: Record<string, BuildTaskData> = {
  "level-1-problem-map": {
    taskId: "level-1-problem-map",
    courseId: "ai-study-helper",
    levelNumber: 1,
    title: "Problem map and safety pledge",
    dueText: "Due Fri · 9:00 PM",
    estimatedTime: "About 25 min",
    levelBadge: "Level 1 Starter",
    brief:
      "Map out the exact problem your AI agent will solve for students and define 3 strict safety boundaries so it never collects personal information.",
    whatGoodLooksLike: [
      "A clear 1-paragraph summary of who the agent helps and what it does",
      "Three specific questions the agent should politely refuse to answer",
      "A signed safety and privacy pledge",
    ],
    defaultFile: {
      id: "f-map-1",
      name: "problem-map-and-safety-pledge.pdf",
      size: "1.2 MB",
      type: "application/pdf",
      uploadedAt: new Date().toISOString(),
    },
    defaultNote: "Created problem framing for student revision helper with privacy boundaries.",
    lastFeedback: {
      tutorName: "Ms Ananya Rao",
      tutorMeta: "Orientation mentor",
      avatarInitials: "AR",
      quote: '"Great job starting with safety first! Make sure your prompt prevents the agent from making up facts."',
    },
    stuckLinks: [
      {
        title: "Ask in Thursday's class",
        subtitle: "Live · 6:00 PM",
        type: "live",
      },
      {
        title: "Safety rules cheat sheet",
        subtitle: "PDF · 1 page",
        type: "pdf",
      },
    ],
  },
  "level-2-prompts": {
    taskId: "level-2-prompts",
    courseId: "ai-study-helper",
    levelNumber: 2,
    title: "Five tested prompts",
    dueText: "Due Fri · 9:00 PM",
    estimatedTime: "About 25 min",
    levelBadge: "Level 2 Milestone",
    brief:
      "Write five different study prompts for your AI agent and test how it answers each one, noting where it needs clearer instructions.",
    whatGoodLooksLike: [
      "Five distinct prompts covering summaries, quizzes, and step-by-step explanations",
      "At least two edge-case tests where you improved the prompt",
      "A short reflection on what changed the output most",
    ],
    defaultFile: {
      id: "f-prompts-2",
      name: "five-tested-prompts.pdf",
      size: "850 KB",
      type: "application/pdf",
      uploadedAt: new Date().toISOString(),
    },
    defaultNote: "Tested 5 study prompts and refined system instructions for clearer step-by-step hints.",
    lastFeedback: {
      tutorName: "Ms Ananya Rao",
      tutorMeta: "Level 1 · 3 days ago",
      avatarInitials: "AR",
      quote: '"Nice prompt structure! Try testing an off-topic question to verify your safety guardrail."',
    },
    stuckLinks: [
      { title: "Ask in Thursday's class", subtitle: "Live · 6:00 PM", type: "live" },
      { title: "Prompt patterns cheat sheet", subtitle: "PDF · 1 page", type: "pdf" },
    ],
  },
  "level-3-story": {
    taskId: "level-3-story",
    courseId: "ai-study-helper",
    levelNumber: 3,
    title: "A story generator",
    dueText: "Due Fri · 9:00 PM",
    estimatedTime: "About 25 min",
    levelBadge: "Level 3 Milestone",
    brief:
      "Build a structured prompt template that turns a student's topic and reading level into an interactive story with choices.",
    whatGoodLooksLike: [
      "A reusable prompt with clear placeholders (topic, grade, tone)",
      "Two sample outputs showing different reading levels",
      "Safe content rules applied to every generated story",
    ],
    defaultFile: {
      id: "f-story-3",
      name: "story-generator-template.pdf",
      size: "920 KB",
      type: "application/pdf",
      uploadedAt: new Date().toISOString(),
    },
    defaultNote: "Created story generator prompt with grade-level controls and safe ending rules.",
    lastFeedback: {
      tutorName: "Ms Ananya Rao",
      tutorMeta: "Level 2 · 3 days ago",
      avatarInitials: "AR",
      quote: '"Great use of placeholders so the story adapts cleanly to different grades."',
    },
    stuckLinks: [
      { title: "Ask in Thursday's class", subtitle: "Live · 6:00 PM", type: "live" },
      { title: "Template examples", subtitle: "PDF · 2 pages", type: "pdf" },
    ],
  },
  "level-4-quiz": {
    taskId: "level-4-quiz",
    courseId: "ai-study-helper",
    levelNumber: 4,
    title: "Quiz flow for your class",
    dueText: "Due Fri · 9:00 PM",
    estimatedTime: "About 30 min",
    levelBadge: "Level 4 Milestone",
    brief:
      "Design a multi-turn quiz flow where your AI agent asks one question at a time, gives hints instead of answers, and tracks the score.",
    whatGoodLooksLike: [
      "One-question-at-a-time interaction loop",
      "Helpful hints before revealing the final answer",
      "End-of-quiz summary with score and encouragement",
    ],
    defaultFile: {
      id: "f-quiz-4",
      name: "class-quiz-flow.pdf",
      size: "1.1 MB",
      type: "application/pdf",
      uploadedAt: new Date().toISOString(),
    },
    defaultNote: "Built 3-question quiz flow with progressive hints and score tracking.",
    lastFeedback: {
      tutorName: "Ms Ananya Rao",
      tutorMeta: "Level 3 · 4 days ago",
      avatarInitials: "AR",
      quote: '"The hint-first loop makes it feel like a real study coach."',
    },
    stuckLinks: [
      { title: "Ask in Thursday's class", subtitle: "Live · 6:00 PM", type: "live" },
      { title: "Quiz loop guide", subtitle: "PDF · 2 pages", type: "pdf" },
    ],
  },
  "level-7-polish": {
    taskId: "level-7-polish",
    courseId: "ai-study-helper",
    levelNumber: 7,
    title: "Safety audit & peer test",
    dueText: "Due Fri · 9:00 PM",
    estimatedTime: "About 30 min",
    levelBadge: "Level 7 Milestone",
    brief:
      "Run a full safety and accuracy audit on your study helper with a classmate or family member and document two improvements you made.",
    whatGoodLooksLike: [
      "Completed 5-point safety checklist",
      "Feedback notes from at least one peer test",
      "Before-and-after prompt improvements",
    ],
    defaultFile: {
      id: "f-audit-7",
      name: "safety-audit-report.pdf",
      size: "1.0 MB",
      type: "application/pdf",
      uploadedAt: new Date().toISOString(),
    },
    defaultNote: "Completed peer test and tightened citation rules when notes are missing.",
    lastFeedback: {
      tutorName: "Ms Ananya Rao",
      tutorMeta: "Level 6 · 3 days ago",
      avatarInitials: "AR",
      quote: '"Thorough audit—your fallback response handles missing notes cleanly."',
    },
    stuckLinks: [
      { title: "Ask in Thursday's class", subtitle: "Live · 6:00 PM", type: "live" },
      { title: "Safety audit checklist", subtitle: "PDF · 1 page", type: "pdf" },
    ],
  },
  "level-8-demo": {
    taskId: "level-8-demo",
    courseId: "ai-study-helper",
    levelNumber: 8,
    title: "Demo Day Presentation",
    dueText: "Due Demo Day",
    estimatedTime: "About 30 min",
    levelBadge: "Level 8 Capstone",
    brief:
      "Prepare your 3-minute live Demo Day showcase: explain who your AI agent helps, demonstrate it live, and share one safety lesson you learned.",
    whatGoodLooksLike: [
      "Clear 3-slide or 3-step demo script",
      "Live walkthrough of your working AI study helper",
      "Reflection on safety, accuracy, and next steps",
    ],
    defaultFile: {
      id: "f-demo-8",
      name: "demo-day-showcase.pdf",
      size: "1.8 MB",
      type: "application/pdf",
      uploadedAt: new Date().toISOString(),
    },
    defaultNote: "Prepared 3-minute Demo Day script and live test cases.",
    lastFeedback: {
      tutorName: "Ms Ananya Rao",
      tutorMeta: "Level 7 · 2 days ago",
      avatarInitials: "AR",
      quote: '"Ready for Demo Day! Keep your live demo focused on two clear examples."',
    },
    stuckLinks: [
      { title: "Ask in Thursday's class", subtitle: "Live · 6:00 PM", type: "live" },
      { title: "Demo Day rubric", subtitle: "PDF · 1 page", type: "pdf" },
    ],
  },
  "level-6-memory": {
    taskId: "level-6-memory",
    courseId: "ai-study-helper",
    levelNumber: 6,
    title: "Give your agent a memory",
    dueText: "Due Fri 13 Nov, 9:00 PM",
    estimatedTime: "About 30 min",
    levelBadge: "Counts toward Level 6",
    brief:
      "Your agent forgets everything between messages. Give it a memory so it remembers the user's name and their last two questions.",
    whatGoodLooksLike: [
      "It remembers the user's name after one message",
      "It recalls the last two questions correctly",
      "A short note on what you changed and why",
    ],
    defaultFile: {
      id: "f-memory-1",
      name: "memory-test-v2.png",
      size: "1.2 MB",
      type: "image/png",
      uploadedAt: new Date(Date.now() - 120000).toISOString(),
    },
    defaultNote:
      "I store the name in a variable and keep a list of the last two questions. When the list gets a third one I drop the oldest.",
    lastFeedback: {
      tutorName: "Ms Ananya",
      tutorMeta: "Level 5 · 2 days ago",
      avatarInitials: "AR",
      quote:
        '"Clear blueprint. Next time, write down one thing that could go wrong and how your agent should handle it."',
    },
    stuckLinks: [
      {
        title: "Ask in Thursday's class",
        subtitle: "Live · 6:00 PM",
        type: "live",
      },
      {
        title: "Memory tips sheet",
        subtitle: "PDF · 2 pages",
        type: "pdf",
      },
    ],
  },
  "level-6-steps": {
    taskId: "level-6-steps",
    courseId: "ai-study-helper",
    levelNumber: 6,
    title: "Connect three steps and test them",
    dueText: "Due Fri 13 Nov, 9:00 PM",
    estimatedTime: "About 25 min",
    levelBadge: "Counts toward Level 6",
    brief:
      "Join the read, pick and reply steps in your agent. Test how information passes between steps.",
    whatGoodLooksLike: [
      "The three steps run in order without errors",
      "Two test questions answered correctly",
      "Safety step checks every reply before sending",
    ],
    defaultFile: {
      id: "f-steps-1",
      name: "steps-chain-v1.json",
      size: "44 KB",
      type: "application/json",
      uploadedAt: new Date(Date.now() - 3600000).toISOString(),
    },
    defaultNote:
      "Connected reader to prompt node and routed final output through content safety filter.",
    lastFeedback: {
      tutorName: "Ms Ananya",
      tutorMeta: "Level 5 · 2 days ago",
      avatarInitials: "AR",
      quote:
        '"Good node chaining. Make sure fallback triggers when input is missing."',
    },
    stuckLinks: [
      {
        title: "Ask in Thursday's class",
        subtitle: "Live · 6:00 PM",
        type: "live",
      },
      {
        title: "Node chaining guide",
        subtitle: "PDF · 3 pages",
        type: "pdf",
      },
    ],
  },
  "level-5-blueprint": {
    taskId: "level-5-blueprint",
    courseId: "ai-study-helper",
    levelNumber: 5,
    title: "Design your agent blueprint",
    dueText: "Completed",
    estimatedTime: "About 30 min",
    levelBadge: "Level 5 Completed",
    brief:
      "Map out the conversation flow, prompt states, and fallback logic for your study bot.",
    whatGoodLooksLike: [
      "Visual blueprint of user intents",
      "Explicit fallback responses for unknown queries",
      "Verified safety boundaries",
    ],
    defaultFile: {
      id: "f-blueprint-1",
      name: "study-bot-blueprint.pdf",
      size: "2.4 MB",
      type: "application/pdf",
      uploadedAt: new Date(Date.now() - 172800000).toISOString(),
    },
    defaultNote:
      "Created 3 intent branches with default study buddy persona.",
    lastFeedback: {
      tutorName: "Ms Ananya",
      tutorMeta: "Level 4 · 1 week ago",
      avatarInitials: "AR",
      quote:
        '"Clear blueprint. Next time, write down one thing that could go wrong and how your agent should handle it."',
    },
    stuckLinks: [
      {
        title: "Ask in Thursday's class",
        subtitle: "Live · 6:00 PM",
        type: "live",
      },
      {
        title: "Blueprint checklist",
        subtitle: "PDF · 1 page",
        type: "pdf",
      },
    ],
  },
};

export interface BuildSubmissionRecord {
  submissionId: string;
  studentId: string;
  taskId: string;
  taskTitle: string;
  files: SubmittedFile[];
  note: string;
  walkthroughTitle?: string;
  changes?: string;
  status: "draft_saved" | "submitted" | "reviewed";
  savedAt: string;
  submittedAt?: string;
  reviewedAt?: string;
  review?: {
    scores?: number[];
    reviewerId?: string;
    tutorName: string;
    tutorAvatar: string;
    grade: "Pass" | "Needs Revision" | "Exemplary";
    feedback: string;
  };
}

