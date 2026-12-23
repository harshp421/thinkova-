export const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const indiaZone = "Asia/Kolkata";
export const dayMs = 86400000;
export const indiaSlot = (day: string, time = "00:00") => new Date(day + "T" + time + ":00+05:30");
export const addDays = (day: string, amount: number) =>
  new Date(Date.parse(day) + amount * dayMs).toISOString().slice(0, 10);
export const dateLabel = (value: string | Date) =>
  new Date(value).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: indiaZone,
  });
export function timeLabel(value: string | Date) {
  return new Date(value).toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: indiaZone,
  });
}
export const clockLabel = (value: string) => timeLabel(indiaSlot("2026-01-01", value));
export type Option = { id: string; name: string };
export type Course = Option & { track: string; grades: number[]; lessons: { week: number; title: string }[] };
export type Batch = {
  id: string;
  code: string;
  courseId: string;
  course: string;
  tutorId: string;
  tutor: string;
  grades: number[];
  schoolId: string;
  start: string;
  end: string;
  schedule: string;
  status: string;
  seats: number;
  capacity: number;
  weeks: number;
  level?: number;
  duration?: number;
  minimum?: number;
  waitlist?: boolean;
  waitlisted: number;
  visible?: boolean;
  created?: string;
  creator?: string;
};
export type ClassRow = {
  id: string;
  batchId: string;
  courseId: string;
  tutorId: string;
  tutor: string;
  code: string;
  course: string;
  title: string;
  startsAt: string;
  endsAt: string;
  status: string;
  revision: number;
  seats: number;
  capacity: number;
  lastAttendance?: { present: number; marked: number };
  hasLink: boolean;
};
export type Learner = Option & {
  grade: number;
  conflict?: boolean;
  waitlisted?: boolean;
  existingEnrollmentId?: string;
  progress?: number;
  attendance?: number;
  status?: string;
};
export type Detail = {
  batch: Batch;
  classes: ClassRow[];
  learners: Learner[];
  tutorOptions: (Option & { busy: boolean })[];
  saved?: { tutorId?: string; studentIds: string[] };
};
export type Directory = { batches: Batch[]; courses: Course[]; schools: Option[]; tutors: Option[] };
