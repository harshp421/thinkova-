import { z } from "zod";

export const SUPPORT_AUDIENCES = ["student", "tutor"] as const;
export type SupportAudience = (typeof SUPPORT_AUDIENCES)[number];

export const STUDENT_SUPPORT_TOPICS = [
  "live-class",
  "materials",
  "billing",
  "general",
] as const;

export const TUTOR_SUPPORT_TOPICS = [
  "schedule",
  "recording",
  "technical",
  "general",
] as const;

export const SUPPORT_TOPICS = [
  "live-class",
  "materials",
  "billing",
  "schedule",
  "recording",
  "technical",
  "general",
] as const;

export type StudentSupportTopic = (typeof STUDENT_SUPPORT_TOPICS)[number];
export type TutorSupportTopic = (typeof TUTOR_SUPPORT_TOPICS)[number];
export type SupportTopic = (typeof SUPPORT_TOPICS)[number];
export type SupportStatus = "open" | "awaiting_user" | "resolved";
export type SupportRole = "student" | "tutor" | "admin";

export interface SupportMessage {
  id: string;
  role: SupportRole;
  name: string;
  at: string;
  message: string;
}

export interface SupportTicket {
  id: string;
  audience: SupportAudience;
  parentUserId?: string;
  studentId?: string;
  studentName?: string;
  studentGrade?: number;
  tutorUserId?: string;
  tutorId?: string;
  tutorName?: string;
  topic: SupportTopic;
  subject: string;
  status: SupportStatus;
  messages: SupportMessage[];
  createdAt: string;
  updatedAt: string;
  revision: number;
  resolvedBy?: string | null;
  resolvedAt?: string | null;
  closedAt?: string | null;
}

export function ticketRequesterName(ticket: Pick<SupportTicket, "audience" | "studentName" | "tutorName">): string {
  if (ticket.audience === "tutor") return ticket.tutorName || "Tutor";
  return ticket.studentName || "Learner";
}

export interface SupportSummaryCard {
  open: number;
  needReply: number;
  latest: {
    id: string;
    name: string;
    subject: string;
    updatedAt: string;
  } | null;
}

export interface AdminSupportOverview {
  student: SupportSummaryCard;
  tutor: SupportSummaryCard;
}

export interface SupportTopicMeta<T extends SupportTopic = SupportTopic> {
  id: Exclude<T, "general">;
  title: string;
  description: string;
  defaultSubject: string;
}

export const SUPPORT_TOPIC_CARDS: readonly SupportTopicMeta<StudentSupportTopic>[] = [
  {
    id: "live-class",
    title: "Joining a live class",
    description:
      "Check your Zoom link, test your microphone and camera, or troubleshoot audio.",
    defaultSubject: "Help joining my live class",
  },
  {
    id: "materials",
    title: "Materials & recordings",
    description:
      "Find weekly worksheets, project files, and missed session video replays.",
    defaultSubject: "Unable to access course materials",
  },
  {
    id: "billing",
    title: "Batches, billing & certificates",
    description:
      "Request a batch time change, download fee receipts, or get your certificate.",
    defaultSubject: "Question about my batch, billing, or certificate",
  },
] as const;

export const TUTOR_SUPPORT_TOPIC_CARDS: readonly SupportTopicMeta<TutorSupportTopic>[] = [
  {
    id: "schedule",
    title: "Schedule & reschedules",
    description:
      "Request a batch timing change, substitute tutor, or help with upcoming classes.",
    defaultSubject: "Help with class schedule or reschedule",
  },
  {
    id: "recording",
    title: "Recordings & access",
    description:
      "Follow up on pending recordings, learner access issues, or portfolio reviews.",
    defaultSubject: "Help with recording or learner access",
  },
  {
    id: "technical",
    title: "Audio, video & portal issues",
    description:
      "Report live class audio issues, upload errors, or account and login problems.",
    defaultSubject: "Technical issue in tutor portal",
  },
] as const;

export const SUPPORT_TOPIC_LABELS: Record<SupportTopic, string> = {
  "live-class": "Joining a live class",
  materials: "Materials & recordings",
  billing: "Batches, billing & certificates",
  schedule: "Schedule & reschedules",
  recording: "Recordings & access",
  technical: "Audio, video & portal issues",
  general: "General help",
};

export interface SupportFaqItem {
  id: string;
  question: string;
  answer: string;
  topic: SupportTopic;
}

export const SUPPORT_FAQS: readonly SupportFaqItem[] = [
  {
    id: "missed-recording",
    question: "Where do I find the recording if I missed a live class?",
    answer:
      "Open My learning from the left menu and select your batch. Session replays are uploaded within 24 hours after class ends.",
    topic: "materials",
  },
  {
    id: "access-restricted",
    question: 'Why does a lesson worksheet show "Access restricted"?',
    answer:
      "This usually happens if your batch enrolment is still syncing. Message admin with your batch code so we can refresh your access.",
    topic: "materials",
  },
  {
    id: "switch-batch",
    question: "Can I switch my weekly batch timing?",
    answer:
      "Yes—send a message to admin with your preferred weekday or weekend slot, and our team will check seat availability.",
    topic: "billing",
  },
] as const;

export const TUTOR_SUPPORT_FAQS: readonly SupportFaqItem[] = [
  {
    id: "reschedule-class",
    question: "How do I reschedule a class?",
    answer:
      "Open Calendar, choose the class and select Edit timing to request a change.",
    topic: "schedule",
  },
  {
    id: "recording-pending",
    question: "Why is my recording still pending?",
    answer:
      "Operations reviews recordings before publishing them. Check Class Recordings for published videos or message admin for an update.",
    topic: "recording",
  },
  {
    id: "resubmitted-portfolio",
    question: "How do I review a resubmitted portfolio?",
    answer:
      "Open Review Project, select the submission and open Version history to see the latest work and previous feedback.",
    topic: "recording",
  },
  {
    id: "teaching-availability",
    question: "Can I change my teaching availability?",
    answer:
      "Open Profile Settings and select Edit under Teaching availability. Times are saved in IST.",
    topic: "schedule",
  },
  {
    id: "reset-password",
    question: "How do I reset my password?",
    answer:
      "Open Password and 2-step to change your password. If you cannot sign in, use Forgot password on the sign-in page.",
    topic: "technical",
  },
] as const;

const keySchema = z.string().trim().min(1).max(128);
const textSchema = z.string().trim().min(1).max(2000);
const subjectSchema = z.string().trim().min(3).max(140);

export const createSupportTicketSchema = z
  .object({
    studentId: keySchema,
    topic: z.enum(STUDENT_SUPPORT_TOPICS).default("general"),
    subject: subjectSchema,
    message: textSchema,
  })
  .strict();

export const createTutorSupportTicketSchema = z
  .object({
    topic: z.enum(TUTOR_SUPPORT_TOPICS).default("general"),
    subject: subjectSchema,
    message: textSchema,
  })
  .strict();

export const learnerSupportActionSchema = z
  .object({
    action: z.enum(["followup", "resolve", "reopen"]),
    ticketId: keySchema,
    studentId: keySchema,
    message: textSchema.optional(),
    revision: z.number().int().nonnegative().default(0),
  })
  .strict()
  .refine((data) => data.action !== "followup" || Boolean(data.message), {
    message: "Enter a message.",
    path: ["message"],
  });

export const tutorSupportActionSchema = z
  .object({
    action: z.enum(["followup", "resolve", "reopen"]),
    ticketId: keySchema,
    message: textSchema.optional(),
    revision: z.number().int().nonnegative().default(0),
  })
  .strict()
  .refine((data) => data.action !== "followup" || Boolean(data.message), {
    message: "Enter a message.",
    path: ["message"],
  });

export const adminSupportActionSchema = z
  .object({
    action: z.enum(["reply", "resolve", "reopen"]),
    ticketId: keySchema,
    message: textSchema.optional(),
    resolve: z.boolean().optional(),
    revision: z.number().int().nonnegative().default(0),
  })
  .strict()
  .refine((data) => data.action !== "reply" || Boolean(data.message), {
    message: "Enter a reply message.",
    path: ["message"],
  });

export function formatSupportStatusLabel(
  status: SupportStatus,
  viewer: SupportRole,
  audience?: SupportAudience,
): string {
  if (status === "resolved") return "Resolved";
  if (status === "awaiting_user") {
    if (viewer !== "admin") return "Awaiting your reply";
    return audience === "tutor" ? "Awaiting tutor" : "Awaiting student";
  }
  return viewer === "admin" ? "Needs admin reply" : "Sent to admin";
}

export function formatSupportTime(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const tz = "Asia/Kolkata";
  const dayKey = (d: Date) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  const timePart = new Intl.DateTimeFormat("en-IN", {
    timeZone: tz,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })
    .format(date)
    .toUpperCase();
  if (dayKey(date) === dayKey(now)) {
    return `Today · ${timePart}`;
  }
  const datePart = new Intl.DateTimeFormat("en-IN", {
    timeZone: tz,
    day: "numeric",
    month: "short",
  }).format(date);
  return `${datePart} · ${timePart}`;
}
