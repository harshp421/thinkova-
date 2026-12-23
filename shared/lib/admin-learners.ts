export type Option = { id: string; name: string };
export type Student = Option & { grade?: number; status: string };
export type Row = Student & {
  course: string;
  batch: string;
  more: number;
  percent: number | null;
  last?: string;
};
export type Directory = {
  counts: Record<string, number>;
  refunds: number;
  pendingReviews?: { id: string; studentId: string; name: string; amount: number }[];
  unlinked: number;
  available: Option[];
  courses: Option[];
  batches: Option[];
  rows: Row[];
  total: number;
};
export type Pause = {
  id: string;
  from: string;
  resumeOn?: string;
  holdLive: boolean;
  keepRecordings: boolean;
};
export type RefundReview = {
  id: string;
  paymentId: string;
  amount: number;
  reason: string;
  removeAccess: boolean;
  status: string;
  actor: string;
  reviewedBy?: string;
  canReview: boolean;
};
export const indiaDay = (now = new Date()) => new Date(+now + 19800000).toISOString().slice(0, 10);
export type Course = Option & {
  batch: string;
  tutor?: string;
  start?: string;
  info: string;
  status: string;
  certificate?: { id: string; date: string; title?: string };
  metrics: { label: string; detail: string; percent: number | null }[];
  moves: (Option & { detail?: string; clash?: boolean; seats?: number })[];
  resumeOptions?: (Option & { detail?: string; clash?: boolean; seats?: number })[];
  schedule?: string;
  pause?: Pause;
  canIssue?: boolean;
  plan?: string;
};
export type Entry = {
  id: string;
  enrollmentId?: string;
  orderId?: string;
  courseId?: string;
  link?: string;
  reason?: string;
  course: string;
  batch: string;
  plan: string;
  method?: string;
  reference?: string;
  date?: string;
  amount: number;
  status: string;
  receipt?: string;
  refundable?: boolean;
  preview?: string;
  last?: string;
  tax?: number;
  refunded?: number;
};
export type Profile = Student & {
  parent?: string;
  email?: string;
  phone?: string;
  school?: string;
  joined?: string;
  courses: Course[];
  entries: Entry[];
  paid: number;
  due: number;
  refunded: number;
  channels: string[];
  gstin?: string;
  notes: string[];
  requests?: RefundReview[];
  warnings?: string[];
};
export const money = (amount: number) =>
  "₹" + (amount / 100).toLocaleString("en-IN", { minimumFractionDigits: amount % 100 ? 2 : 0 });
export const date = (value?: string, full = false) =>
  value
    ? new Date(value).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: full ? "numeric" : undefined,
        timeZone: "Asia/Kolkata",
      })
    : "—";
