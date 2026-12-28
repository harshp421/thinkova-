import { ROADMAP_WEEKS } from "@shared/data/roadmap-modules";

export function moduleWeekNumber(moduleId: string): number | null {
  for (const week of ROADMAP_WEEKS) {
    if (week.modules.some((mod) => mod.id === moduleId)) return week.weekNumber;
  }
  return null;
}

export function prerequisiteWeekModuleIds(weekNumber: number): string[] {
  if (weekNumber <= 1) return [];
  return ROADMAP_WEEKS
    .filter((week) => week.weekNumber < weekNumber)
    .flatMap((week) => week.modules.map((mod) => mod.id));
}

export function firstIncompleteWeekBefore(
  weekNumber: number,
  completedModuleIds: Iterable<string>,
  completedLevels = 0,
): number | null {
  if (weekNumber <= 1) return null;
  const completed = new Set(completedModuleIds);
  for (const week of ROADMAP_WEEKS) {
    if (week.weekNumber >= weekNumber) break;
    if (week.weekNumber <= completedLevels) continue;
    if (!week.modules.every((mod) => completed.has(mod.id))) return week.weekNumber;
  }
  return null;
}

export function isWeekUnlocked(
  weekNumber: number,
  completedModuleIds: Iterable<string>,
  completedLevels = 0,
): boolean {
  if (weekNumber <= 1 || weekNumber <= completedLevels + 1) return true;
  return firstIncompleteWeekBefore(weekNumber, completedModuleIds, completedLevels) === null;
}
