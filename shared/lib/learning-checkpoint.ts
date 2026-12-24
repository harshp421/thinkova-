import { z } from "zod";

export const learningCourseId = "ai-study-helper";
export const pilotModuleId = "w1-m1";
export const checkpointSchema = z.object({
  step: z.number().int().min(0).max(5),
  hook: z.string().max(100).nullable(),
  game: z.record(z.string().max(100)).refine(value => Object.keys(value).length <= 100),
  quiz: z.record(z.string().max(100)),
  learnCardIndex: z.number().int().nonnegative().optional(),
  revealedCards: z.array(z.string().max(100)).max(100).optional(),
}).strict();
export type LearningCheckpoint = z.infer<typeof checkpointSchema>;
export const initialCheckpoint: LearningCheckpoint = { step: 0, hook: null, game: {}, quiz: {} };
export type LearningAttempt = {
  id: string;
  moduleId: string;
  revision: number;
  checkpoint: LearningCheckpoint;
  completed: boolean;
  xp: number;
  badges: string[];
  gameCorrect: number;
  gameTotal: number;
  quizCorrect: number;
  quizTotal: number;
};
