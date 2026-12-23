export const positiveFeedback = ["Clear explanation", "Fun activities", "Good pace", "Helpful tutor"] as const;
export const improvementFeedback = ["Too fast", "Too slow", "Audio or video", "Hard to follow"] as const;

export type FeedbackAnswer = {
  rating: number;
  positive: string[];
  improvements: string[];
  comment: string;
  recommend: boolean;
  shareName: boolean;
};
export type FeedbackResponse = FeedbackAnswer & {
  id: string;
  classId: string;
  studentId: string;
  learner: string;
  grade: number;
  courseId: string;
  course: string;
  tutorId: string;
  tutor: string;
  batch: string;
  title: string;
  weekNumber: number;
  startsAt: string;
  endsAt: string;
  createdAt: string;
  reviewedAt?: string;
  messages?: { text: string; at: string }[];
};
export type FeedbackOpportunity = {
  id: string;
  title: string;
  startsAt: string;
  submitted: boolean;
};
export const feedbackStatus = (row: Pick<FeedbackResponse, "reviewedAt" | "rating">) =>
  row.reviewedAt ? "Reviewed" : row.rating <= 3 ? "Needs attention" : "New";
