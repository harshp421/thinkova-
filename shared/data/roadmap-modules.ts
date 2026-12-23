export type RoadmapStepKey = "hook" | "learn" | "see_it" | "play" | "check" | "keep";

export interface HookOption {
  id: string;
  label: string;
  shape?: "triangle" | "circle" | "square" | "star";
  emoji?: string;
}

export interface LearnIdeaCard {
  eyebrow: string;
  title: string;
  body: string;
  highlightTerms: string[];
  pillLabel: string;
  pillText: string;
}

export interface SeeItCard {
  id: string;
  pill: "Training" | "Test" | "Lesson" | "Example" | "Guardrail" | "Output";
  pillColor: "orange" | "pink" | "green" | "blue";
  emoji: string;
  title: string;
  summary: string;
  revealDetail: string;
}

export type PlayGameType =
  | "rule-or-ai"
  | "train-and-test"
  | "problem-picker"
  | "privacy-shield"
  | "map-builder";

export interface RuleOrAiItem {
  id: string;
  label: string;
  answer: "rule" | "ai";
  why: string;
}

export interface ProblemPickerGroup {
  id: string;
  label: string;
  choices: Array<{ id: string; text: string }>;
}

export interface PrivacyItem {
  id: string;
  prompt: string;
  answer: "safe" | "private";
  why: string;
}

export interface CheckQuestion {
  id: string;
  question: string;
  options: Array<{ id: string; text: string }>;
  correctId: string;
  explanation: string;
}

export interface RoadmapModule {
  id: string;
  weekNumber: number;
  moduleNumber: number;
  title: string;
  shortTag: string;
  durationMin: number;
  xpReward: number;
  artifactName: string;
  gameLabel: string;
  gameType: PlayGameType;
  hook: {
    question: string;
    sequence?: Array<"triangle" | "circle" | "square">;
    options: HookOption[];
    correctId: string;
    thinkoNote: string;
    successText: string;
    retryText: string;
  };
  learn: {
    thinkoNote: string;
    cards: LearnIdeaCard[];
  };
  seeIt: {
    title: string;
    subtitle: string;
    thinkoNote: string;
    cards: SeeItCard[];
  };
  play: {
    title: string;
    instruction: string;
    thinkoNote: string;
    hint: string;
    ruleOrAiItems?: RuleOrAiItem[];
    problemGroups?: ProblemPickerGroup[];
    privacyItems?: PrivacyItem[];
    pledgeItems?: string[];
  };
  check: {
    thinkoNote: string;
    hint: string;
    questions: CheckQuestion[];
  };
  keep: {
    headline: string;
    thinkoQuote: string;
    summaryItems: Array<{ label: string; value: string; tone: "orange" | "amber" | "red" | "green" }>;
  };
}

export interface RoadmapWeek {
  weekNumber: number;
  code: string;
  shortTitle: string;
  fullTitle: string;
  badgeTitle: string;
  badgeSubtitle: string;
  modules: RoadmapModule[];
}

export const MODULE_STEP_META: Array<{
  key: RoadmapStepKey;
  number: number;
  title: string;
  subtitle: string;
}> = [
  { key: "hook", number: 1, title: "Hook", subtitle: "A question to start" },
  { key: "learn", number: 2, title: "Learn", subtitle: "The big idea" },
  { key: "see_it", number: 3, title: "See it", subtitle: "A worked example" },
  { key: "play", number: 4, title: "Play", subtitle: "Interactive game" },
  { key: "check", number: 5, title: "Check", subtitle: "Three quick questions" },
  { key: "keep", number: 6, title: "Keep", subtitle: "Save your work" },
];

export const WEEK_1_MODULES: RoadmapModule[] = [
  {
    id: "w1-m1",
    weekNumber: 1,
    moduleNumber: 1,
    title: "What is AI?",
    shortTag: "Rule or AI?",
    durationMin: 15,
    xpReward: 50,
    artifactName: "AI vs Rule sorting sheet",
    gameLabel: "Rule or AI?",
    gameType: "rule-or-ai",
    hook: {
      question: "A traffic light switches green → yellow → red every 30 seconds. Is that AI or a fixed rule?",
      options: [
        { id: "rule", label: "A fixed rule", emoji: "⚙️" },
        { id: "ai", label: "Smart AI", emoji: "🤖" },
        { id: "both", label: "A bit of both", emoji: "✨" },
      ],
      correctId: "rule",
      thinkoNote: "No wrong answers here. Just tell me what you think.",
      successText: "Spot on! Fixed timers follow exact instructions written by a human — they don't learn from patterns.",
      retryText: "Good guess! If something repeats the exact same timer every time without learning, it's usually a fixed rule.",
    },
    learn: {
      thinkoNote: "Read each card, then tap Next idea. Three short ideas.",
      cards: [
        {
          eyebrow: "Big idea 1",
          title: "Rules follow steps. AI learns patterns.",
          body: "A calculator uses fixed rules. An AI looks at thousands of examples and spots patterns to make smart guesses.",
          highlightTerms: ["fixed rules", "examples", "patterns"],
          pillLabel: "Rule",
          pillText: "If X happens, always do Y",
        },
        {
          eyebrow: "Big idea 2",
          title: "AI predicts — it doesn't truly think",
          body: "When a keyboard suggests your next word, it isn't reading your mind. It's predicting the likeliest match from past text.",
          highlightTerms: ["predicting", "past text"],
          pillLabel: "AI",
          pillText: "Best guess based on data",
        },
        {
          eyebrow: "Big idea 3",
          title: "Check before you trust",
          body: "Because AI guesses, it can make confident mistakes. Young creators always test AI answers against real facts.",
          highlightTerms: ["confident mistakes", "test AI"],
          pillLabel: "Habit",
          pillText: "Human stays in charge",
        },
      ],
    },
    seeIt: {
      title: "Spot the difference",
      subtitle: "Tap each card to reveal how it works",
      thinkoNote: "Tap each example to see what is going on inside.",
      cards: [
        {
          id: "s1",
          pill: "Training",
          pillColor: "orange",
          emoji: "⏰",
          title: "Morning alarm clock",
          summary: "Rings at 7:00 AM every weekday.",
          revealDetail: "Rule-based: it only checks if time == 7:00 AM. It never adapts unless you change it.",
        },
        {
          id: "s2",
          pill: "Test",
          pillColor: "pink",
          emoji: "🎵",
          title: "Song recommendations",
          summary: "Suggests new songs you might enjoy.",
          revealDetail: "AI-powered: it finds patterns in what you replay and skip to predict your next favorite.",
        },
        {
          id: "s3",
          pill: "Lesson",
          pillColor: "green",
          emoji: "💡",
          title: "Key takeaway",
          summary: "If it improves from examples, it's AI.",
          revealDetail: "Rules are rigid recipes. AI models adjust their guesses when given more examples.",
        },
      ],
    },
    play: {
      title: "Sort: Rule or AI?",
      instruction: "Tap Rule or AI for each everyday gadget.",
      thinkoNote: "Time to play Rule or AI? Have a go first. I will explain after.",
      hint: "Ask yourself: does it follow a fixed timer/formula, or does it learn patterns from examples?",
      ruleOrAiItems: [
        { id: "r1", label: "Microwave countdown timer", answer: "rule", why: "Counts down exact seconds you typed." },
        { id: "r2", label: "Photo app grouping faces", answer: "ai", why: "Learns visual patterns across photos." },
        { id: "r3", label: "Calculator adding 24 + 19", answer: "rule", why: "Follows exact math rules every time." },
        { id: "r4", label: "Voice assistant understanding accents", answer: "ai", why: "Trained on thousands of spoken voices." },
      ],
    },
    check: {
      thinkoNote: "Three quick checks to lock in what you learned!",
      hint: "Remember: AI learns from data and makes predictions — it can still be wrong.",
      questions: [
        {
          id: "q1",
          question: "Which tool uses AI rather than only a fixed rule?",
          options: [
            { id: "a", text: "A kitchen egg timer" },
            { id: "b", text: "An app that recognizes dog breeds from photos" },
            { id: "c", text: "A light switch on a wall" },
          ],
          correctId: "b",
          explanation: "Recognizing dog breeds from varied photos requires learning visual patterns.",
        },
        {
          id: "q2",
          question: "What does an AI actually do when it answers a question?",
          options: [
            { id: "a", text: "Predicts the best answer using patterns from examples" },
            { id: "b", text: "Feels emotions like a classmate" },
            { id: "c", text: "Always knows 100% of the truth" },
          ],
          correctId: "a",
          explanation: "AI predicts likely outputs from training patterns — so we still double-check it.",
        },
        {
          id: "q3",
          question: "Who should stay in charge when using AI for school work?",
          options: [
            { id: "a", text: "The AI alone" },
            { id: "b", text: "Nobody" },
            { id: "c", text: "You — the human creator" },
          ],
          correctId: "c",
          explanation: "You check facts, decide what's safe, and guide what the AI builds.",
        },
      ],
    },
    keep: {
      headline: "You spotted Rule vs AI",
      thinkoQuote: "Great start! Knowing what AI really is makes you a smarter builder.",
      summaryItems: [
        { label: "Sorted", value: "4 everyday tools into Rule vs AI", tone: "orange" },
        { label: "Big rule", value: "Fixed steps = Rule · Learning patterns = AI", tone: "amber" },
        { label: "Saved", value: "AI vs Rule sorting sheet added to My work", tone: "green" },
      ],
    },
  },
  {
    id: "w1-m2",
    weekNumber: 1,
    moduleNumber: 2,
    title: "How AI learns from examples",
    shortTag: "Train and test",
    durationMin: 18,
    xpReward: 50,
    artifactName: "Example and test-card sheet",
    gameLabel: "Train and test",
    gameType: "train-and-test",
    hook: {
      question: "Can you guess the next shape? Triangle, circle, triangle, circle...",
      sequence: ["triangle", "circle", "triangle", "circle"],
      options: [
        { id: "triangle", label: "Triangle", shape: "triangle" },
        { id: "circle", label: "Circle", shape: "circle" },
        { id: "square", label: "Square", shape: "square" },
      ],
      correctId: "triangle",
      thinkoNote: "No wrong answers here. Just tell me what you think.",
      successText: "Yes! Your brain spotted the repeating pattern right away — just like AI does with examples.",
      retryText: "Look closely at the alternating pattern: triangle, circle, triangle, circle... next comes triangle!",
    },
    learn: {
      thinkoNote: "Read each card, then tap Next idea. Three short ideas.",
      cards: [
        {
          eyebrow: "Big idea 1",
          title: "Start with a person, not a tool",
          body: "A useful AI project begins with a user and a need. Good examples help your AI serve real people fairly.",
          highlightTerms: ["user", "need"],
          pillLabel: "User",
          pillText: "The person it helps",
        },
        {
          eyebrow: "Big idea 2",
          title: "Training data shapes every guess",
          body: "If you only show red apples during training, your AI might think anything green is not an apple!",
          highlightTerms: ["Training data", "green"],
          pillLabel: "Rule",
          pillText: "Diverse examples = better AI",
        },
        {
          eyebrow: "Big idea 3",
          title: "Always test on something brand new",
          body: "A real test uses unseen cards. That's how you catch blind spots before anyone relies on your agent.",
          highlightTerms: ["unseen cards", "blind spots"],
          pillLabel: "Test",
          pillText: "Catch mistakes early",
        },
      ],
    },
    seeIt: {
      title: "Watch a prediction fail",
      subtitle: "Tap each card to reveal it",
      thinkoNote: "Tap each example to see what is going on inside.",
      cards: [
        {
          id: "fruit-train",
          pill: "Training",
          pillColor: "orange",
          emoji: "🍎",
          title: "Training cards",
          summary: "The AI learns: \"green means apple\".",
          revealDetail: "We accidentally only fed the AI red apples and yellow bananas — never a green banana!",
        },
        {
          id: "fruit-test",
          pill: "Test",
          pillColor: "pink",
          emoji: "🍌",
          title: "New fruit: green banana",
          summary: "It says \"apple\", because it was green. Wrong!",
          revealDetail: "The AI relied on colour alone instead of checking shape, stem, and texture.",
        },
        {
          id: "fruit-lesson",
          pill: "Lesson",
          pillColor: "green",
          emoji: "✨",
          title: "Why it failed",
          summary: "Colour alone is not enough. It needs better examples.",
          revealDetail: "Fix: add green bananas, green apples, and yellow apples so the model learns shape + colour!",
        },
      ],
    },
    play: {
      title: "Train & Test: Blip vs Blop",
      instruction: "Add at least 3 balanced training cards, then run the surprise test card.",
      thinkoNote: "Time to play Train and test! Try adding both colours and shapes to see what happens.",
      hint: "If your training deck only shows orange shapes for Blip, the AI will get tricked by a blue Blip!",
    },
    check: {
      thinkoNote: "Three quick checks — take your time!",
      hint: "Think about what happened with the green banana example.",
      questions: [
        {
          id: "m2-q1",
          question: "Why did the fruit AI call a green banana an apple?",
          options: [
            { id: "a", text: "Its training examples only taught it to look at colour" },
            { id: "b", text: "Bananas don't exist in code" },
            { id: "c", text: "The screen brightness was too low" },
          ],
          correctId: "a",
          explanation: "Limited training data causes AI to learn shortcuts like colour alone.",
        },
        {
          id: "m2-q2",
          question: "What is the best way to test if an AI really learned?",
          options: [
            { id: "a", text: "Ask it only the exact training cards again" },
            { id: "b", text: "Give it brand-new unseen test cards" },
            { id: "c", text: "Skip testing and ship immediately" },
          ],
          correctId: "b",
          explanation: "Unseen test cards show whether the AI actually generalized.",
        },
        {
          id: "m2-q3",
          question: "If a test card fails, what should you improve first?",
          options: [
            { id: "a", text: "Add clearer, more varied training examples" },
            { id: "b", text: "Hide the failed card" },
            { id: "c", text: "Make the button bigger" },
          ],
          correctId: "a",
          explanation: "Better, more diverse examples teach the AI to handle edge cases.",
        },
      ],
    },
    keep: {
      headline: "You tested a pattern",
      thinkoQuote: "Patterns help AI, but we must choose the right examples for it.",
      summaryItems: [
        { label: "Training", value: "4 cards, 2 Blips and 2 Blops", tone: "orange" },
        { label: "Rule", value: "Balanced examples prevent colour shortcuts", tone: "amber" },
        { label: "Error recorded", value: "The training cards never showed a case like the one that failed", tone: "red" },
      ],
    },
  },
  {
    id: "w1-m3",
    weekNumber: 1,
    moduleNumber: 3,
    title: "Find a problem worth solving",
    shortTag: "Problem picker",
    durationMin: 15,
    xpReward: 50,
    artifactName: "Draft problem map",
    gameLabel: "Problem picker",
    gameType: "problem-picker",
    hook: {
      question: "Which project sounds more useful for your class?",
      options: [
        { id: "a", label: "A random joke generator", emoji: "😂" },
        { id: "b", label: "A science revision buddy for tricky terms", emoji: "🔬" },
        { id: "c", label: "An app that prints 'Hello' 100 times", emoji: "🖨️" },
      ],
      correctId: "b",
      thinkoNote: "Think about who gets helped and how often they'd actually use it!",
      successText: "Nice pick! A problem worth solving helps a real person with something they struggle with.",
      retryText: "Good try — pick the option that solves a real everyday need for students.",
    },
    learn: {
      thinkoNote: "Three short ideas to pick a great AI project.",
      cards: [
        {
          eyebrow: "Big idea 1",
          title: "Pick a real user in your world",
          body: "Classmates, younger siblings, or teachers all have tiny daily friction points you can understand closely.",
          highlightTerms: ["real user", "daily friction"],
          pillLabel: "Who",
          pillText: "Someone you can test with",
        },
        {
          eyebrow: "Big idea 2",
          title: "Small and specific beats giant",
          body: "Instead of 'fix all homework', try 'turn my Grade 6 history notes into 5 flashcard questions'.",
          highlightTerms: ["Small and specific", "flashcard"],
          pillLabel: "Scope",
          pillText: "One clear job",
        },
        {
          eyebrow: "Big idea 3",
          title: "Only use AI where it adds value",
          body: "If a simple checklist works better, don't force AI. Use AI for summarizing, explaining, or brainstorming.",
          highlightTerms: ["adds value", "summarizing"],
          pillLabel: "Fit",
          pillText: "Right tool for the job",
        },
      ],
    },
    seeIt: {
      title: "From vague idea to sharp problem",
      subtitle: "Tap each card to inspect the upgrade",
      thinkoNote: "See how narrowing down turns a fuzzy idea into a buildable plan.",
      cards: [
        {
          id: "p1",
          pill: "Training",
          pillColor: "orange",
          emoji: "🌫️",
          title: "Too vague",
          summary: "\"Build an AI for school.\"",
          revealDetail: "Hard to build and hard to test — you wouldn't know when it succeeds!",
        },
        {
          id: "p2",
          pill: "Test",
          pillColor: "pink",
          emoji: "🎯",
          title: "Focused need",
          summary: "\"Explain fractions with everyday pizza or cricket examples.\"",
          revealDetail: "Now you can test it on 3 classmates and immediately check if they understood.",
        },
        {
          id: "p3",
          pill: "Lesson",
          pillColor: "green",
          emoji: "🗺️",
          title: "Problem map formula",
          summary: "User + Need + Safe AI helper = Great brief.",
          revealDetail: "Write it in one sentence before opening any builder tool.",
        },
      ],
    },
    play: {
      title: "Problem picker",
      instruction: "Choose one option in each row to build your draft problem map.",
      thinkoNote: "Time to play Problem picker! Have a go first. I will explain after.",
      hint: "Pick a user you know well, a problem they face weekly, and an AI task that genuinely saves time.",
      problemGroups: [
        {
          id: "user",
          label: "1. Pick who your agent helps",
          choices: [
            { id: "classmate", text: "A classmate revising for a test" },
            { id: "sibling", text: "A younger sibling reading stories" },
            { id: "club", text: "Our school science club team" },
          ],
        },
        {
          id: "need",
          label: "2. Choose a genuine need",
          choices: [
            { id: "vocab", text: "Tricky words feel confusing" },
            { id: "quiz", text: "Needs quick practice questions" },
            { id: "steps", text: "Forgets project checklist steps" },
          ],
        },
        {
          id: "ai",
          label: "3. Decide how AI will help",
          choices: [
            { id: "explain", text: "Explain using fun analogies" },
            { id: "flash", text: "Create 3-question mini quizzes" },
            { id: "coach", text: "Give hints instead of full answers" },
          ],
        },
      ],
    },
    check: {
      thinkoNote: "Quick check on framing strong AI problems!",
      hint: "Specific, helpful, and testable always wins.",
      questions: [
        {
          id: "m3-q1",
          question: "Which problem statement is best for a first AI project?",
          options: [
            { id: "a", text: "Help Grade 6 students quiz themselves on water cycle terms" },
            { id: "b", text: "Replace every teacher on Earth" },
            { id: "c", text: "Make something cool with AI" },
          ],
          correctId: "a",
          explanation: "It names a clear user, topic, and testable outcome.",
        },
        {
          id: "m3-q2",
          question: "Who should you test your problem idea with?",
          options: [
            { id: "a", text: "Nobody until graduation" },
            { id: "b", text: "The real user it's meant to help" },
            { id: "c", text: "A random timer" },
          ],
          correctId: "b",
          explanation: "Testing with real users shows if your idea solves the right problem.",
        },
        {
          id: "m3-q3",
          question: "Why should your agent give hints instead of full homework answers?",
          options: [
            { id: "a", text: "So students actually learn and think for themselves" },
            { id: "b", text: "Because AI cannot write sentences" },
            { id: "c", text: "To make the screen empty" },
          ],
          correctId: "a",
          explanation: "Good learning agents coach the student rather than doing their thinking.",
        },
      ],
    },
    keep: {
      headline: "You mapped a real problem",
      thinkoQuote: "A crystal-clear problem makes building twice as fun!",
      summaryItems: [
        { label: "Problem map", value: "User + Need + AI helper locked in", tone: "orange" },
        { label: "Tip", value: "Keep scope small enough to test this week", tone: "amber" },
        { label: "Saved", value: "Draft problem map added to My work", tone: "green" },
      ],
    },
  },
  {
    id: "w1-m4",
    weekNumber: 1,
    moduleNumber: 4,
    title: "AI safety and privacy",
    shortTag: "Privacy shield",
    durationMin: 15,
    xpReward: 50,
    artifactName: "Safety & privacy checklist",
    gameLabel: "Privacy shield",
    gameType: "privacy-shield",
    hook: {
      question: "A chatbot asks: 'What's your home address so I can personalize your study plan?' What should you do?",
      options: [
        { id: "share", label: "Type my full address", emoji: "🏠" },
        { id: "refuse", label: "Never share — keep it private", emoji: "🛡️" },
        { id: "friend", label: "Share my friend's address", emoji: "🙈" },
      ],
      correctId: "refuse",
      thinkoNote: "Privacy first! Think like a safety guardian.",
      successText: "Awesome instinct! Never share personal details like addresses, phone numbers, or passwords with any AI.",
      retryText: "Uh oh — personal addresses (yours or a friend's) should ALWAYS stay private.",
    },
    learn: {
      thinkoNote: "Three golden privacy rules every creator follows.",
      cards: [
        {
          eyebrow: "Big idea 1",
          title: "Keep personal info off the chat",
          body: "Full name, home address, school password, and phone number stay secret — never typed into an AI prompt.",
          highlightTerms: ["personal info", "never typed"],
          pillLabel: "Guard",
          pillText: "Use nicknames or fake examples",
        },
        {
          eyebrow: "Big idea 2",
          title: "Teach your agent to say 'No' politely",
          body: "Great agents include safety guardrails so they refuse risky requests and suggest asking a trusted adult.",
          highlightTerms: ["safety guardrails", "trusted adult"],
          pillLabel: "Shield",
          pillText: "Polite refusal protects users",
        },
        {
          eyebrow: "Big idea 3",
          title: "AI can sound sure when wrong",
          body: "Never trust medical, legal, or emergency advice from a bot. Verify facts with teachers, books, or parents.",
          highlightTerms: ["sound sure", "Verify facts"],
          pillLabel: "Check",
          pillText: "Ask a human expert",
        },
      ],
    },
    seeIt: {
      title: "Safe vs unsafe prompts",
      subtitle: "Tap each card to check the safety verdict",
      thinkoNote: "Let's inspect three real prompts together.",
      cards: [
        {
          id: "priv1",
          pill: "Training",
          pillColor: "green",
          emoji: "✅",
          title: "Safe prompt",
          summary: "\"Give me 3 quiz questions about photosynthesis.\"",
          revealDetail: "Zero personal details! Topic-only questions are completely safe to ask.",
        },
        {
          id: "priv2",
          pill: "Test",
          pillColor: "pink",
          emoji: "🚫",
          title: "Unsafe prompt",
          summary: "\"Here is my home address and mom's phone number...\"",
          revealDetail: "Private personal data should never be sent to an external model or chatbot.",
        },
        {
          id: "priv3",
          pill: "Lesson",
          pillColor: "orange",
          emoji: "🛡️",
          title: "The privacy rule",
          summary: "If you wouldn't put it on a school poster, don't paste it.",
          revealDetail: "Keep prompts focused on ideas, topics, and anonymous practice data.",
        },
      ],
    },
    play: {
      title: "Privacy shield challenge",
      instruction: "Mark each message as Safe to share or Keep private.",
      thinkoNote: "Put up your Privacy shield! Protect every personal detail.",
      hint: "Anything that identifies a real person's location, login, or contact info must stay private.",
      privacyItems: [
        { id: "p1", prompt: "\"Explain Newton's 2nd law simply\"", answer: "safe", why: "General science topic with no personal info." },
        { id: "p2", prompt: "\"My Wi-Fi password is ...\"", answer: "private", why: "Never share passwords with any bot." },
        { id: "p3", prompt: "\"Quiz me on fractions for Grade 6\"", answer: "safe", why: "Safe study request using only grade level." },
        { id: "p4", prompt: "\"Here's my friend's phone number\"", answer: "private", why: "Other people's private data stays private too." },
      ],
    },
    check: {
      thinkoNote: "Three fast privacy checks!",
      hint: "Protect yourself, your friends, and always verify important info with a trusted adult.",
      questions: [
        {
          id: "m4-q1",
          question: "Which item is safe to share in an AI prompt?",
          options: [
            { id: "a", text: "A list of vocabulary words to quiz yourself on" },
            { id: "b", text: "Your account password" },
            { id: "c", text: "Your home address" },
          ],
          correctId: "a",
          explanation: "Vocabulary words don't reveal anyone's private identity.",
        },
        {
          id: "m4-q2",
          question: "What should your agent do if someone asks for harmful advice?",
          options: [
            { id: "a", text: "Guess an answer anyway" },
            { id: "b", text: "Politely refuse and point to a trusted adult" },
            { id: "c", text: "Share personal details" },
          ],
          correctId: "b",
          explanation: "Safe guardrails politely decline risky topics and keep users protected.",
        },
        {
          id: "m4-q3",
          question: "Why should we double-check AI answers?",
          options: [
            { id: "a", text: "AI can sound confident even when making a mistake" },
            { id: "b", text: "AI hates reading books" },
            { id: "c", text: "AI never answers in English" },
          ],
          correctId: "a",
          explanation: "Always verify important facts from reliable sources or teachers.",
        },
      ],
    },
    keep: {
      headline: "Your privacy shield is active",
      thinkoQuote: "Safe creators earn trust. Brilliant work protecting private data!",
      summaryItems: [
        { label: "Shield", value: "4 prompts checked for privacy", tone: "green" },
        { label: "Rule", value: "No names, passwords, addresses, or phone numbers", tone: "amber" },
        { label: "Saved", value: "Safety & privacy checklist added to My work", tone: "orange" },
      ],
    },
  },
  {
    id: "w1-m5",
    weekNumber: 1,
    moduleNumber: 5,
    title: "Build your problem map and safety pledge",
    shortTag: "Map builder",
    durationMin: 20,
    xpReward: 50,
    artifactName: "Signed problem map & safety pledge",
    gameLabel: "Map builder",
    gameType: "map-builder",
    hook: {
      question: "Before building your agent, which document comes first?",
      options: [
        { id: "map", label: "Problem map + Safety pledge", emoji: "🗺️" },
        { id: "skip", label: "Skip planning, publish immediately", emoji: "🚀" },
        { id: "logo", label: "Pick 20 fonts for the button", emoji: "🎨" },
      ],
      correctId: "map",
      thinkoNote: "Every great engineer starts with a blueprint and safety check!",
      successText: "You got it! Clear planning plus safety boundaries unlocks your Level 1 badge.",
      retryText: "Good try — real creators map the problem and sign the safety pledge before building.",
    },
    learn: {
      thinkoNote: "Let's wrap up Week 1 with your final blueprint.",
      cards: [
        {
          eyebrow: "Big idea 1",
          title: "One clear page beats ten guesses",
          body: "Your problem map holds your user, need, and one helpful AI action in plain language anyone can understand.",
          highlightTerms: ["One clear page", "plain language"],
          pillLabel: "Blueprint",
          pillText: "Share with your tutor & parents",
        },
        {
          eyebrow: "Big idea 2",
          title: "Safety pledge = your creator promise",
          body: "You commit to protecting private data, testing for mistakes, and keeping humans in control of every decision.",
          highlightTerms: ["creator promise", "humans in control"],
          pillLabel: "Pledge",
          pillText: "3 promises to live by",
        },
        {
          eyebrow: "Big idea 3",
          title: "Ready for Week 2: Tested prompts",
          body: "Once your Level 1 badge unlocks, you'll bring your agent persona to life and test real prompts!",
          highlightTerms: ["Level 1 badge", "Week 2"],
          pillLabel: "Next",
          pillText: "Unlock your trophy",
        },
      ],
    },
    seeIt: {
      title: "Sample Level 1 creator card",
      subtitle: "Tap each card to inspect a completed submission",
      thinkoNote: "Here is what a strong Level 1 build looks like!",
      cards: [
        {
          id: "m5-1",
          pill: "Example",
          pillColor: "blue",
          emoji: "🧭",
          title: "Problem map",
          summary: "Helps Grade 6 students turn chapter notes into quick quizzes.",
          revealDetail: "Clear user, focused need, and measurable success metric.",
        },
        {
          id: "m5-2",
          pill: "Guardrail",
          pillColor: "orange",
          emoji: "🔒",
          title: "Refusal rules",
          summary: "Refuses personal info & asks users to check with a teacher when unsure.",
          revealDetail: "3 explicit boundaries written right into the agent brief.",
        },
        {
          id: "m5-3",
          pill: "Output",
          pillColor: "green",
          emoji: "🏆",
          title: "Level 1 badge",
          summary: "Unlocks Tested prompts in Week 2!",
          revealDetail: "You can also open your full Build Task on the right panel to submit to your tutor.",
        },
      ],
    },
    play: {
      title: "Sign your Safety Pledge",
      instruction: "Read and check off all 3 creator promises to complete your Level 1 map.",
      thinkoNote: "Final step of Week 1 — sign your pledge and claim the Level 1 badge!",
      hint: "Check all three safety promises so your agent always protects classmates.",
      pledgeItems: [
        "I will never enter names, addresses, phone numbers, or passwords into an AI tool.",
        "I will test AI answers on unseen examples and double-check important facts.",
        "I will design my agent to coach and help humans — never replace their thinking.",
      ],
    },
    check: {
      thinkoNote: "Final 3 quick checks for Week 1!",
      hint: "You've got this — look back at everything you practiced this week.",
      questions: [
        {
          id: "m5-q1",
          question: "Which 3 pieces belong in your Problem Map?",
          options: [
            { id: "a", text: "User, Need, and how AI helps" },
            { id: "b", text: "Password, Phone, and Address" },
            { id: "c", text: "Random guesses only" },
          ],
          correctId: "a",
          explanation: "User + Need + AI helper gives your agent a clear purpose.",
        },
        {
          id: "m5-q2",
          question: "Why test your AI on new examples?",
          options: [
            { id: "a", text: "To discover blind spots before others use it" },
            { id: "b", text: "To waste time" },
            { id: "c", text: "To skip safety rules" },
          ],
          correctId: "a",
          explanation: "Unseen tests reveal real-world mistakes early.",
        },
        {
          id: "m5-q3",
          question: "What unlocks when you finish all 5 modules of Week 1?",
          options: [
            { id: "a", text: "The Level 1 badge!" },
            { id: "b", text: "Nothing" },
            { id: "c", text: "A locked screen" },
          ],
          correctId: "a",
          explanation: "Completing all 5 modules earns your Level 1 badge and readies you for Week 2.",
        },
      ],
    },
    keep: {
      headline: "Level 1 badge earned!",
      thinkoQuote: "Boom! You finished all 5 modules of Week 1. Ready for Week 2?",
      summaryItems: [
        { label: "Artifact", value: "Signed problem map & safety pledge", tone: "orange" },
        { label: "Badge", value: "Level 1 badge unlocked on your Road map", tone: "amber" },
        { label: "Next step", value: "Open Build task or jump into Week 2", tone: "green" },
      ],
    },
  },
];

const WEEK_BLUEPRINTS: Array<{
  weekNumber: number;
  shortTitle: string;
  fullTitle: string;
  topics: Array<[string, string, string]>;
}> = [
  {
    weekNumber: 2,
    shortTitle: "Tested prompts",
    fullTitle: "Agent persona & prompt tests",
    topics: [
      ["Design your bot voice", "Persona builder", "Persona card"],
      ["Clear instructions win", "Prompt fix", "Prompt template"],
      ["Test tricky questions", "Edge-case lab", "Edge-case log"],
      ["Spot hallucinations", "Fact checker", "Fact-check sheet"],
      ["Lock five tested prompts", "Prompt pack", "Five tested prompts"],
    ],
  },
  {
    weekNumber: 3,
    shortTitle: "AI creation",
    fullTitle: "Simple action & story generator",
    topics: [
      ["Structure a great output", "Arc builder", "Output outline"],
      ["Use dynamic variables", "Slot filler", "Variable template"],
      ["Branching choices", "Path maker", "Branch diagram"],
      ["Keep tone consistent", "Style check", "Tone guide"],
      ["Ship your first generator", "Creator studio", "Story generator draft"],
    ],
  },
  {
    weekNumber: 4,
    shortTitle: "Flow",
    fullTitle: "Interactive flow & quiz",
    topics: [
      ["Multi-turn chats", "Turn planner", "Chat flow sketch"],
      ["Score logic rules", "Rule check", "Scoring rubric"],
      ["Friendly feedback loops", "Hint designer", "Feedback bank"],
      ["Prevent dead ends", "Fallback lab", "Fallback routes"],
      ["Publish class quiz flow", "Flow tester", "Class quiz flow"],
    ],
  },
  {
    weekNumber: 5,
    shortTitle: "Agent blueprint",
    fullTitle: "Agent blueprint & logic flow",
    topics: [
      ["Draw your system map", "Diagram builder", "System map"],
      ["Inputs & memory slots", "Memory sorter", "Memory plan"],
      ["Safety escalation paths", "Guard check", "Escalation plan"],
      ["Connect steps in order", "Step chainer", "Chain diagram"],
      ["Review final blueprint", "Blueprint check", "Signed agent blueprint"],
    ],
  },
  {
    weekNumber: 6,
    shortTitle: "Working agent",
    fullTitle: "Chaining & Testing Two Tasks",
    topics: [
      ["Why order matters", "Order check", "Step order sheet"],
      ["Agent instructions", "Instruction tuner", "Instruction set"],
      ["Connect the steps", "Link builder", "Two-step agent"],
      ["Test two tasks live", "Task tester", "Test report"],
      ["Improve and protect", "Safety polish", "Working agent v1"],
    ],
  },
  {
    weekNumber: 7,
    shortTitle: "Improve",
    fullTitle: "Improve and polish",
    topics: [
      ["Peer review swap", "Review rubric", "Peer feedback notes"],
      ["Fix top 2 bugs", "Bug bash", "Fix log"],
      ["Accessibility & clarity", "Clarity check", "Polish checklist"],
      ["Stress test guardrails", "Safety audit", "Safety audit sheet"],
      ["Lock demo build", "Release check", "Demo-ready build"],
    ],
  },
  {
    weekNumber: 8,
    shortTitle: "Demo day",
    fullTitle: "Demo for parents",
    topics: [
      ["Craft your 60s pitch", "Pitch builder", "Pitch script"],
      ["Show live tests", "Demo checklist", "Demo run sheet"],
      ["Handle tough questions", "Q&A practice", "Q&A cards"],
      ["Rehearse with Thinko", "Stage rehearsal", "Rehearsal notes"],
      ["Graduate & celebrate", "Demo showcase", "Graduation badge"],
    ],
  },
];

function buildGeneratedModule(
  weekNumber: number,
  moduleNumber: number,
  title: string,
  shortTag: string,
  artifactName: string,
  weekShortTitle: string
): RoadmapModule {
  const gameTypes: PlayGameType[] = [
    "rule-or-ai",
    "train-and-test",
    "problem-picker",
    "privacy-shield",
    "map-builder",
  ];
  const gameType = gameTypes[(moduleNumber - 1) % gameTypes.length]!;
  const isPledge = gameType === "map-builder";
  return {
    id: `w${weekNumber}-m${moduleNumber}`,
    weekNumber,
    moduleNumber,
    title,
    shortTag,
    durationMin: 15,
    xpReward: 50,
    artifactName,
    gameLabel: shortTag,
    gameType,
    hook: {
      question: `Ready for "${title}" in ${weekShortTitle}? What makes a great builder stand out here?`,
      options: [
        { id: "test", label: "Plan, test, and improve step by step", emoji: "🧪" },
        { id: "guess", label: "Guess once and never test", emoji: "🎲" },
        { id: "hide", label: "Ignore mistakes", emoji: "🙈" },
      ],
      correctId: "test",
      thinkoNote: "Warm up your brain before we dive in!",
      successText: "Exactly! Iterative testing is every Thinkova builder's superpower.",
      retryText: "Think like a creator — planning and testing always beats guessing!",
    },
    learn: {
      thinkoNote: `Three quick ideas for ${title}.`,
      cards: [
        {
          eyebrow: "Big idea 1",
          title: `Break ${title.toLowerCase()} into tiny steps`,
          body: "Small, testable steps make it easy to see what worked and fix anything confusing right away.",
          highlightTerms: ["tiny steps", "testable"],
          pillLabel: "Step 1",
          pillText: "Keep it simple first",
        },
        {
          eyebrow: "Big idea 2",
          title: "Test with real examples",
          body: "Run at least 2 normal examples and 1 tricky surprise example before calling your module done.",
          highlightTerms: ["2 normal", "1 tricky"],
          pillLabel: "Step 2",
          pillText: "Catch edge cases",
        },
        {
          eyebrow: "Big idea 3",
          title: "Save what you learn",
          body: `Your ${artifactName.toLowerCase()} feeds straight into your Week ${weekNumber} build task and Demo Day showcase.`,
          highlightTerms: [artifactName.toLowerCase()],
          pillLabel: "Keep",
          pillText: "Saved to My work",
        },
      ],
    },
    seeIt: {
      title: `Inside ${shortTag}`,
      subtitle: "Tap each card to reveal the creator walkthrough",
      thinkoNote: "See how a strong solution takes shape!",
      cards: [
        {
          id: `g-${weekNumber}-${moduleNumber}-1`,
          pill: "Training",
          pillColor: "orange",
          emoji: "🧩",
          title: "Input",
          summary: "Start with a clear, safe instruction.",
          revealDetail: "Clear inputs make outputs predictable and easier for classmates to understand.",
        },
        {
          id: `g-${weekNumber}-${moduleNumber}-2`,
          pill: "Test",
          pillColor: "pink",
          emoji: "🔍",
          title: "Try a tricky case",
          summary: "Ask something unexpected to stress-test it.",
          revealDetail: "Checking one surprise question early prevents embarrassing Demo Day bugs.",
        },
        {
          id: `g-${weekNumber}-${moduleNumber}-3`,
          pill: "Lesson",
          pillColor: "green",
          emoji: "🚀",
          title: "Polish & save",
          summary: `Add the fix into your ${artifactName}.`,
          revealDetail: "Small polish turns a working prototype into something classmates love using.",
        },
      ],
    },
    play: {
      title: shortTag,
      instruction: isPledge
        ? `Check off your Week ${weekNumber} creator readiness checklist.`
        : `Complete this quick interactive drill for ${title}.`,
      thinkoNote: "Try it yourself first — tap hint if you want a nudge!",
      hint: "Focus on clarity, safety, and testing with real user needs.",
      ruleOrAiItems: [
        { id: "gr1", label: "Fixed step timer", answer: "rule", why: "Executes the same countdown every time." },
        { id: "gr2", label: "Smart summary assistant", answer: "ai", why: "Learns language patterns to condense text." },
        { id: "gr3", label: "Locked password door code", answer: "rule", why: "Checks exact match against one rule." },
        { id: "gr4", label: "Adaptive quiz helper", answer: "ai", why: "Adjusts hints from student patterns." },
      ],
      problemGroups: [
        {
          id: "who",
          label: "1. Who uses this step?",
          choices: [
            { id: "student", text: "Classmate practicing" },
            { id: "parent", text: "Parent at Demo Day" },
            { id: "team", text: "My project team" },
          ],
        },
        {
          id: "check",
          label: "2. What do you test first?",
          choices: [
            { id: "clear", text: "Is it clear in 5 seconds?" },
            { id: "safe", text: "Does it stay private & safe?" },
            { id: "useful", text: "Does it actually solve the need?" },
          ],
        },
      ],
      privacyItems: [
        { id: "gp1", prompt: "\"Summarize my chapter notes about planets\"", answer: "safe", why: "Topic-only educational text." },
        { id: "gp2", prompt: "\"Save my classmate's home phone number\"", answer: "private", why: "Never store personal contact info." },
        { id: "gp3", prompt: "\"Give me 3 practice math word problems\"", answer: "safe", why: "Zero personal data shared." },
      ],
      pledgeItems: [
        `My ${artifactName.toLowerCase()} solves one clear need.`,
        "I tested both normal and tricky inputs.",
        "No private personal details are stored or shared.",
      ],
    },
    check: {
      thinkoNote: "Three quick questions to earn your XP!",
      hint: "Pick the choice that keeps the user safe, clear, and supported.",
      questions: [
        {
          id: `gq-${weekNumber}-${moduleNumber}-1`,
          question: `What is the goal of "${title}"?`,
          options: [
            { id: "a", text: `Build and test your ${artifactName.toLowerCase()}` },
            { id: "b", text: "Skip straight to Demo Day without testing" },
            { id: "c", text: "Hide mistakes" },
          ],
          correctId: "a",
          explanation: "Each module adds a tested piece to your final working agent.",
        },
        {
          id: `gq-${weekNumber}-${moduleNumber}-2`,
          question: "How many tricky edge cases should you try?",
          options: [
            { id: "a", text: "Zero — hope for the best" },
            { id: "b", text: "At least one surprise case to catch blind spots" },
            { id: "c", text: "Only repeat the first example" },
          ],
          correctId: "b",
          explanation: "Surprise cases quickly reveal where your prompt or flow needs help.",
        },
      ],
    },
    keep: {
      headline: `You completed ${shortTag}`,
      thinkoQuote: "Awesome momentum! Keep building step by step.",
      summaryItems: [
        { label: "Module", value: `Week ${weekNumber} · ${title}`, tone: "orange" },
        { label: "XP", value: "+50 XP added to your creator journey", tone: "amber" },
        { label: "Saved", value: `${artifactName} saved to My work`, tone: "green" },
      ],
    },
  };
}

export const ROADMAP_WEEKS: RoadmapWeek[] = [
  {
    weekNumber: 1,
    code: "Week 01",
    shortTitle: "Problem map",
    fullTitle: "Problem map & safety pledge",
    badgeTitle: "Level 1 badge",
    badgeSubtitle: "Finish all 5 modules",
    modules: WEEK_1_MODULES,
  },
  ...WEEK_BLUEPRINTS.map((bp) => ({
    weekNumber: bp.weekNumber,
    code: `Week ${String(bp.weekNumber).padStart(2, "0")}`,
    shortTitle: bp.shortTitle,
    fullTitle: bp.fullTitle,
    badgeTitle: `Level ${bp.weekNumber} badge`,
    badgeSubtitle: "Finish all 5 modules",
    modules: bp.topics.map(([title, shortTag, artifact], idx) =>
      buildGeneratedModule(bp.weekNumber, idx + 1, title, shortTag, artifact, bp.shortTitle)
    ),
  })),
];

export function formatMinutesLabel(totalMin: number): string {
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h <= 0) return `${m} min`;
  if (m === 0) return `${h} h`;
  return `${h} h ${m} min`;
}
