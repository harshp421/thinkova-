export const recordingChecklist = [
  { key: "quality", title: "Video and audio are clear", detail: "Checked first and last 5 minutes" },
  { key: "topic", title: "Matches the class topic", detail: "Matches the selected class and level" },
  { key: "privacy", title: "No private details of learners", detail: "Names, emails or screens checked" },
  { key: "materials", title: "Materials are attached", detail: "Required study materials checked" },
  { key: "details", title: "Title and description are right", detail: "Shown to learners in Library" },
] as const;

export type RecordingCheck = typeof recordingChecklist[number]["key"];
export type RecordingReview = { checks: RecordingCheck[]; note: string; reviewer?: string; reviewedAt?: string | Date };
