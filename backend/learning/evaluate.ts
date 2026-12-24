import type { RoadmapModule } from "@shared/data/roadmap-modules";
import type { LearningCheckpoint } from "@shared/lib/learning-checkpoint";

export function evaluateGame(module: RoadmapModule, game: LearningCheckpoint["game"]) {
  const entries = Object.entries(game);
  if (module.gameType === "train-and-test") {
    const training = entries.filter(([key]) => key !== "tested");
    const valid = training.every(([key, value]) => /^card-\d+$/.test(key) && ["orange:circle:Blip", "blue:triangle:Blop", "blue:circle:Blip", "orange:triangle:Blop"].includes(value)) && (game.tested === undefined || game.tested === "yes");
    const passed = training.some(([, value]) => value === "blue:circle:Blip" || value === "orange:triangle:Blop");
    return { valid, complete: valid && game.tested === "yes" && training.length > 0, correct: passed && game.tested === "yes" ? 1 : 0, total: 1 };
  }
  const rules = module.gameType === "rule-or-ai" ? (module.play.ruleOrAiItems ?? []).map(item => ({ id: item.id, choices: ["rule", "ai"], correct: item.answer }))
    : module.gameType === "privacy-shield" ? (module.play.privacyItems ?? []).map(item => ({ id: item.id, choices: ["safe", "private"], correct: item.answer }))
    : module.gameType === "problem-picker" ? (module.play.problemGroups ?? []).map(item => ({ id: item.id, choices: item.choices.map(choice => choice.id), correct: undefined }))
    : (module.play.pledgeItems ?? []).map((_, index) => ({ id: String(index), choices: ["yes"], correct: "yes" }));
  const valid = entries.every(([id, answer]) => rules.some(rule => rule.id === id && rule.choices.includes(answer)));
  return { valid, complete: valid && rules.length > 0 && rules.every(rule => game[rule.id] !== undefined),
    correct: rules.filter(rule => game[rule.id] !== undefined && (rule.correct === undefined ? rule.choices.includes(game[rule.id]!) : game[rule.id] === rule.correct)).length,
    total: rules.length };
}

export function validCheckpoint(previous: LearningCheckpoint, next: LearningCheckpoint, module: RoadmapModule) {
  if (next.step < previous.step || next.step > previous.step + 1) return false;
  if (next.hook !== null && !module.hook.options.some(option => option.id === next.hook)) return false;
  if (next.step >= 1 && next.hook === null) return false;
  const game = evaluateGame(module, next.game);
  if (!game.valid || (next.step >= 4 && !game.complete)) return false;
  if (next.learnCardIndex !== undefined && next.learnCardIndex >= module.learn.cards.length) return false;
  if (next.revealedCards?.some(id => !module.seeIt.cards.some(card => card.id === id))) return false;
  if (Object.entries(next.quiz).some(([id, answer]) => !module.check.questions.some(question => question.id === id && question.options.some(option => option.id === answer)))) return false;
  if (next.step === 5 && !module.check.questions.every(question => next.quiz[question.id] === question.correctId)) return false;
  return true;
}
