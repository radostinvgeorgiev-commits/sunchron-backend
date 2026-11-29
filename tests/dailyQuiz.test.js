import test from "node:test";
import assert from "node:assert/strict";

import {
  createDailyQuizService,
  questionsForDay,
  sofiaDayKey,
} from "../src/services/dailyQuizService.js";

function memoryStore() {
  const docs = new Map();
  return {
    async get(collection, id) {
      const data = docs.get(`${collection}/${id}`);
      return data ? { data: structuredClone(data) } : null;
    },
    async commitOperations([op]) {
      docs.set(`${op.collection}/${op.id}`, structuredClone(op.data));
    },
  };
}

test("daily quiz serves 3 questions, awards closed-loop stars, and prevents duplicate play on same day", async () => {
  const nowMs = Date.parse("2026-11-29T12:00:00Z");
  const service = createDailyQuizService({ store: memoryStore(), now: () => nowMs });
  const day = sofiaDayKey(nowMs);
  const fullQuestions = questionsForDay(day);
  assert.equal(fullQuestions.length, 3);

  const today = await service.getToday("maria");
  assert.equal(today.playedToday, false);
  assert.equal(today.questions.length, 3);
  assert.equal("correct" in today.questions[0], false); // Answers are not leaked

  const answers = Object.fromEntries(fullQuestions.map((q) => [q.id, q.correct]));
  const result = await service.submitToday("maria", answers);
  assert.equal(result.correctCount, 3);
  assert.equal(result.earnedStars, 40); // 3*10 + 10 perfect bonus
  assert.equal(result.streakDays, 1);

  await assert.rejects(() => service.submitToday("maria", answers), {
    code: "QUIZ_ALREADY_PLAYED",
  });
});
