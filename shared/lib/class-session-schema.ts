import { z } from "zod";

export const classId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
export const classStatus = z.enum(["SCHEDULED", "ONGOING", "COMPLETED", "CANCELLED"]);
export type ClassStatus = z.infer<typeof classStatus>;

const scheduleFields = z.object({
  title: z.string().trim().min(1).max(120),
  meetingUrl: z.string().trim().max(2048),
  managedGoogleMeet: z.boolean().optional(),
  startsAt: z.string().datetime({ offset: true }),
  endsAt: z.string().datetime({ offset: true }),
  timezone: z.string().max(100).refine((zone) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: zone });
      return true;
    } catch {
      return false;
    }
  }, "Choose a valid time zone."),
  weekNumber: z.number().int().min(1).max(16),
  prepNotes: z.string().trim().max(2000).default(""),
});

export const createClassInput = scheduleFields.extend({ batchId: classId, courseId: classId }).strict();
export const editClassInput = z.discriminatedUnion("action", [
  scheduleFields.extend({ action: z.literal("edit"), expectedRevision: z.number().int().positive() }).strict(),
  z.object({
    action: z.literal("status"),
    status: classStatus.exclude(["SCHEDULED"]),
    expectedRevision: z.number().int().positive(),
  }).strict(),
]);

export const captureEventInput = z.object({
  eventId: z.string().uuid(),
  mimeType: z.enum(["video/mp4", "video/webm"]),
  sizeBytes: z.number().int().positive().max(510 * 1024 * 1024),
  durationSeconds: z.number().int().min(0).max(4 * 60 * 60),
}).strict();

export function meetingLink(input: string, extraHosts = "") {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash || /%(?:0d|0a)|[\\\s]/i.test(input)) {
    return null;
  }
  const host = url.hostname;
  const matchesDomain = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (host === "meet.google.com") {
    return /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/i.test(url.pathname) ? { meetingUrl: url.href, provider: "Google Meet" } : null;
  }
  if (matchesDomain("zoom.us") || matchesDomain("zoomgov.com")) {
    return /^\/(?:j|my|wc)\/[a-z0-9/_-]+\/?$/i.test(url.pathname) ? { meetingUrl: url.href, provider: "Zoom" } : null;
  }
  if (["teams.microsoft.com", "teams.live.com", "teams.cloud.microsoft"].includes(host)) {
    return /^\/(?:l\/meetup-join|meet)\/.+/i.test(url.pathname) ? { meetingUrl: url.href, provider: "Microsoft Teams" } : null;
  }
  if (matchesDomain("webex.com")) {
    return /^\/(?:meet|join)\/[^/]+\/?$/i.test(url.pathname) || /^\/(?:[^/]+\/)?j\.php$/i.test(url.pathname) || /^\/webappng\/sites\/[^/]+\/meeting\//i.test(url.pathname)
      ? { meetingUrl: url.href, provider: "Webex" } : null;
  }
  if (host === "meet.jit.si") {
    return /^\/[a-z0-9_-]+\/?$/i.test(url.pathname) ? { meetingUrl: url.href, provider: "Jitsi" } : null;
  }
  const configured = extraHosts.split(",").some((value) => value.trim().toLowerCase() === host);
  return configured && url.pathname !== "/" ? { meetingUrl: url.href, provider: "Other meeting" } : null;
}

export const stateTransitions: Record<ClassStatus, readonly ClassStatus[]> = {
  SCHEDULED: ["ONGOING", "CANCELLED"],
  ONGOING: ["COMPLETED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

export type ClassAssignment = {
  batchId: string;
  courseId: string;
  batchCode: string;
  courseTitle: string;
};

export type TutorCaptureSummary = {
  eventId: string;
  createdAt: string;
  mimeType: string;
  durationSeconds: number;
  sizeBytes: number;
  delivery: "queued" | "retrying" | "delivered";
};

export type TutorClassSession = {
  managedGoogleMeet?: boolean;
  googleMeetClosing?: "COMPLETED" | "CANCELLED";
  published?:boolean;
  scheduleUpdatedAt?: string;
  hostName?: string;
  startedAt?: string;
  completedAt?: string;
  id: string;
  batchId: string;
  courseId: string;
  tutorId: string;
  weekNumber: number;
  title: string;
  prepNotes: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  meetingUrl: string;
  provider: string;
  status: ClassStatus;
  revision: number;
};
