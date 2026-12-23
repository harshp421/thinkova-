export const adminAreas = ["Operations", "Payments", "Learners", "Course review"] as const;
export const adminRoles = ["Operations admin", "Finance admin", "Academic reviewer"] as const;
export type AdminRole = (typeof adminRoles)[number];

export const alertOptions = [
  ["tutorRequests", "Tutor requests", "A tutor asks to reschedule a class, change availability or needs support"],
  ["ordersDue", "Payment failures", "Failed or pending learner payments"],
  ["refundsDue", "Refund approvals", "Refunds waiting for a decision"],
  ["batchesDue", "Batches with no tutor", "A batch starts within 7 days and has no tutor assigned"],
  ["lowFeedback", "Low feedback ratings", "Class feedback of 3 stars or less"],
  ["recordings", "Recordings to review", "A tutor uploads a live class recording"],
  ["emailAlerts", "Email alerts", "A copy of each alert to your work email"],
  ["dailySummary", "Daily summary", "Requests, payments and classes"],
  ["quietHours", "Pause non-urgent alerts", "9:00 PM – 7:00 AM"],
] as const;

export type AlertKey = (typeof alertOptions)[number][0];
export const notificationDefaults: Record<AlertKey, boolean> = {
  tutorRequests: true, ordersDue: true, refundsDue: true, batchesDue: true, lowFeedback: true,
  recordings: false, emailAlerts: true, dailySummary: true, quietHours: true,
};

type Rule = { key: string; label: string; help: string; initial: string | boolean; options?: readonly string[] };
type RuleCard = { title: string; description: string; fields: readonly Rule[] };
const minutes = ["5 minutes", "10 minutes", "15 minutes", "20 minutes"];
const choices = {
  classes: [
    { title: "Class scheduling", description: "Defaults for every new batch. A single class can still be changed from the calendar.", fields: [
      { key: "length", label: "Default class length", help: "Applied when a batch is created", initial: "90 minutes", options: ["45 minutes", "60 minutes", "75 minutes", "90 minutes", "120 minutes"] },
      { key: "joinWindow", label: "Join window", help: "Tutors and learners can enter before the start time", initial: "10 minutes before", options: minutes.map(value => value + " before") },
      { key: "lateAfter", label: "Mark a learner late after", help: "Used for attendance and the completion check", initial: "10 minutes", options: minutes },
    ] },
    { title: "Rescheduling", description: "Rules applied to every request in Tutor requests.", fields: [
      { key: "notice", label: "Minimum notice", help: "Requests inside this window are marked Urgent", initial: "24 hours", options: ["6 hours", "12 hours", "24 hours", "48 hours"] },
      { key: "reschedules", label: "Reschedules per batch each month", help: "Counted for each tutor and batch", initial: "2", options: ["1", "2", "3", "4", "5"] },
      { key: "approval", label: "Who can approve", help: "Roles that see Approve on a request", initial: "Operations admin", options: adminRoles },
      { key: "notify", label: "Tell learners and parents automatically", help: "WhatsApp and email go out after approval", initial: true },
    ] },
  ],
  commerce: [
    { title: "Payments", description: "How learners pay for a course and when reminders go out.", fields: [
      { key: "splitPayment", label: "Allow two-part payment", help: "Learners can pay ₹2,500 now and ₹2,499 later", initial: true },
      { key: "secondDue", label: "Second part due", help: "Counted from the enrolment date", initial: "30 days after enrolment", options: [15, 21, 30, 45, 60].map(days => days + " days after enrolment") },
      { key: "reminder", label: "Payment reminder", help: "Sent before the second part is due", initial: "3 days before", options: [2, 3, 5, 7].map(days => days + " days before") },
    ] },
    { title: "Refunds", description: "Who can refund, and how long learners have to ask.", fields: [
      { key: "refundWindow", label: "Refund window", help: "Learners can ask for a refund within this period", initial: "7 days from enrolment", options: [3, 7, 14, 30].map(days => days + " days from enrolment") },
      { key: "refundLevel2", label: "Refund after Level 2 starts", help: "When off, these refunds need Finance approval", initial: false },
      { key: "refundApproval", label: "Finance approval needed above", help: "Refunds over this amount go to a Finance admin", initial: "₹2,500", options: ["₹1,000", "₹2,500", "₹5,000", "₹10,000"] },
    ] },
    { title: "Certificates", description: "What a learner needs before a certificate is issued.", fields: [
      { key: "attendance", label: "Minimum attendance", help: "Checked in Completion check", initial: "75%", options: ["60%", "70%", "75%", "80%", "90%"] },
      { key: "passMark", label: "Level test pass mark", help: "Applied to every level test", initial: "60%", options: ["50%", "60%", "65%", "70%", "75%", "80%"] },
      { key: "signOff", label: "Certificate sign-off", help: "Role that issues the certificate", initial: "Academic reviewer", options: adminRoles },
    ] },
  ],
} satisfies Record<string, RuleCard[]>;

export type RuleSection = keyof typeof choices;
export const ruleCards: Record<RuleSection, readonly RuleCard[]> = choices;
export type RuleValues = Record<string, string | boolean>;
export function ruleDefaults(section: RuleSection): RuleValues {
  return Object.fromEntries(ruleCards[section].flatMap(card => card.fields.map(field => [field.key, field.initial])));
}
export type RuleChange = { label: string; before: string | boolean; after: string | boolean; actor: string; at: string };
export type RuleSnapshot = { values: RuleValues; history: RuleChange[]; revision: number; editable: string[] };

export type AdminDirectoryEntry = {
  id: string; fullName?: string; username: string; email: string; createdAt?: string;
  role: AdminRole | "Full administrator"; areas: string[]; lastActive?: string;
  status: "Active" | "Invited" | "Disabled";
};
