import { z } from "zod";
const text = z.string().trim().max(1500);
const title = z.string().trim().max(140);
const asset = z.object({
  id: z.string().uuid(),
  name: title,
  bytes: z.number().int().positive().optional(),
  uploadedAt: z.string().datetime().optional(),
});
const amount = z.number().int().min(0).max(1000000);
export const builderGrades = [4, 5, 6, 7, 8, 9, 10, 11];
export const content = z.object({
  title: title.min(1),
  summary: text.min(1),
  trackId: z.string().regex(/^[\w-]{1,100}$/),
  grades: z
    .array(z.number().int().min(4).max(11))
    .min(1)
    .max(builderGrades.length)
    .transform((g) => Array.from(new Set(g)).sort((a, b) => a - b)),
  price: amount,
  split: z.boolean(),
  first: amount,
  second: amount,
  levels: z
    .array(
      z.object({
        title,
        lessons: z
          .array(
            z.object({
              title,
              minutes: z.number().int().min(1).max(600),
              materials: z.array(asset).max(20),
              video: asset.optional(),
              recording: title,
              description: text,
            }),
          )
          .max(80),
        tasks: z
          .array(
            z.object({ title, instructions: text, format: z.enum(["Document", "Video", "Link", "Project"]) }),
          )
          .max(20),
        retries: z.number().int().min(0).max(10),
        opens: z.number().int().min(0).max(80),
        ready: z.boolean(),
        questions: z
          .array(
            z.object({
              prompt: text,
              pattern: z.array(z.enum(["Triangle", "Circle", "Square"])).max(10),
              options: z.array(title).min(2).max(8),
              correct: z.number().int().min(-1).max(7),
              explanation: text,
            }),
          )
          .max(100),
      }),
    )
    .min(1)
    .max(52),
});
export type Content = z.infer<typeof content>;
export type Level = Content["levels"][number];
export type Draft = {
  id: string;
  revision: number;
  publishedRevision?: number;
  data: Content;
  status: "Draft" | "Pending" | "Rejected" | "Published";
  note?: string;
  updatedAt: string;
  requestId?: string;
  learners?: number;
  mediaVersion?: number;
  checks?: Record<string, { status: "approved" | "changes"; note: string }>;
};

export function builderReviewItems(data: Content) {
  return data.levels.flatMap((level, index) => [
    ...level.lessons.map((lesson, item) => ({ key: `lesson_${index}_${item}`, index, item, kind: "lesson" as const, title: lesson.title })),
    ...level.lessons.flatMap((lesson, item) => [
      ...(lesson.video ? [{ key: `video_${index}_${item}`, index, item, kind: "video" as const, title: lesson.video.name, asset: lesson.video.id }] : []),
      ...lesson.materials.map((file, slot) => ({ key: `material_${index}_${item}_${slot}`, index, item, kind: "material" as const, title: file.name, asset: file.id })),
    ]),
    ...level.tasks.map((task, item) => ({ key: `task_${index}_${item}`, index, item, kind: "task" as const, title: task.title })),
    { key: `test_${index}`, index, item: 0, kind: "test" as const, title: "Level test" },
  ]);
}
export const lesson = () => ({ title: "", minutes: 10, materials: [], recording: "", description: "" });
export const level = (): Level => ({
  title: "",
  lessons: [lesson()],
  tasks: [],
  retries: 0,
  opens: 1,
  ready: false,
  questions: [],
});
export function testValid(l: Level) {
  return (
    !!l.questions.length &&
    l.opens <= l.lessons.length &&
    l.questions.every(
      (q) =>
        q.prompt.trim() &&
        q.options.every((o) => o.trim()) &&
        new Set(q.options.map((o) => o.trim().toLowerCase())).size === q.options.length &&
        q.correct >= 0 &&
        q.correct < q.options.length,
    )
  );
}
export function complete(l: Level) {
  return (
    l.ready &&
    testValid(l) &&
    l.title.trim() &&
    l.tasks.length &&
    l.tasks.every((t) => t.title.trim() && t.instructions.trim()) &&
    l.lessons.length &&
    l.lessons.every(
      (x) => x.title.trim() && (x.video ? x.recording.trim() : x.description.trim() || x.materials.length),
    )
  );
}
export function problem(d: Content) {
  const i = d.levels.findIndex((l) => !complete(l));
  if (i >= 0)
    return "Complete level " + (i + 1) + " with a title, lesson content, build task and ready test.";
  if (!d.price || (d.split && (!d.first || !d.second || d.levels.length < 2)))
    return "Enter positive prices. Two parts require at least two levels.";
  return "";
}
export const dueLevel = (n: number) => Math.min(5, n);
export const assets = (d: Content) =>
  d.levels.flatMap((l) => l.lessons.flatMap((x) => [...x.materials, ...(x.video ? [x.video] : [])]));
export function gradeLabel(g: number[]) {
  return (
    "Grades " +
    (g.length > 1 && g.length === Math.max(...g) - Math.min(...g) + 1
      ? Math.min(...g) + "–" + Math.max(...g)
      : g.join(", "))
  );
}
