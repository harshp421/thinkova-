export interface DoubtMessage {
  role: "student" | "tutor";
  name: string;
  at: string;
  message: string;
}
export interface TutorQuestion {
  id: string;
  batchId: string;
  courseId: string;
  studentId: string;
  studentName: string;
  lessonTitle: string;
  questionText: string;
  attachmentName?: string;
  status: "submitted" | "answered" | "waiting";
  batchCode?: string;
  subject?: string;
  messages?: DoubtMessage[];
  updatedAt?: string;
  revision?: number;
  resolvedBy?: string | null;
  resolvedAt?: string | null;
  createdAt: string;
  tutorReply?: {
    tutorName: string;
    tutorRole: string;
    repliedAt: string;
    message: string;
  };
}

export function thread(q: TutorQuestion): DoubtMessage[] {
  if (q.messages?.length) return q.messages;
  const messages: DoubtMessage[] = [
    { role: "student", name: q.studentName, at: q.createdAt, message: q.questionText },
  ];
  const r = q.tutorReply;
  if (r) messages.push({ role: "tutor", name: r.tutorName, at: r.repliedAt, message: r.message });
  return messages;
}
export const activity = (q: TutorQuestion) => q.updatedAt || q.tutorReply?.repliedAt || q.createdAt;
