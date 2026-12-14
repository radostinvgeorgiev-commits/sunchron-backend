import assert from "node:assert/strict";
import test from "node:test";

import {
  createLibrarian,
  isLibrarianCommand,
  renderLibrarianReport,
  reviewLibrary,
} from "../src/services/librarianService.js";
import { createUserLibraryRouter } from "../src/routes/userLibraryRouter.js";

const NOW = Date.parse("2026-12-14T12:00:00Z");
const daysAgo = (days) => new Date(NOW - days * 86_400_000).toISOString();

const records = [
  { id: "old-rule", fact: "Отговорът започва винаги със ЗОРА-527 и има 3 точки", updatedAt: daysAgo(10) },
  { id: "new-rule", fact: "Отговорът започва с ИЗГРЕВ-888 и има 3 точки", updatedAt: daysAgo(1) },
  { id: "lang-1", fact: "Предпочитам отговорите да бъдат на български език", updatedAt: daysAgo(5) },
  { id: "lang-2", fact: "Предпочитам отговорите на български език", updatedAt: daysAgo(3) },
  { id: "coffee", fact: "Пия кафе без захар", updatedAt: daysAgo(2) },
  { id: "no-coffee", fact: "Не пия кафе без захар", updatedAt: daysAgo(1) },
  { id: "car", fact: "Колата ми е синя тойота", updatedAt: daysAgo(400) },
  { id: "gone", status: "superseded", fact: "Колата ми е синя тойота", updatedAt: daysAgo(500) },
  { id: "other-project", projectId: "p2", fact: "Пия кафе без захар", updatedAt: daysAgo(2) },
];

test("the librarian finds old, repeated and contradictory memories", () => {
  const review = reviewLibrary(records, { now: NOW });
  assert.equal(review.total, 8);
  assert.deepEqual(review.stale.map(({ id, days }) => [id, days]), [["car", 400]]);
  assert.deepEqual(review.duplicates.map((pair) => pair.map(({ id }) => id)), [["lang-1", "lang-2"]]);
  assert.deepEqual(
    review.conflicts.map((pair) => pair.map(({ id }) => id)),
    [["old-rule", "new-rule"], ["coffee", "no-coffee"]],
  );
});

test("unrelated memories are left alone", () => {
  const review = reviewLibrary([
    { id: "a", fact: "Живея във Варна", updatedAt: daysAgo(1) },
    { id: "b", fact: "Обичам риболов с червена примамка", updatedAt: daysAgo(1) },
  ], { now: NOW });
  assert.deepEqual(review.counts, { stale: 0, duplicates: 0, conflicts: 0 });
  assert.match(renderLibrarianReport(review), /Няма стари, повтарящи се или противоречиви/u);
});

test("the report only reports and tells how to forget", () => {
  const text = renderLibrarianReport(reviewLibrary(records, { now: NOW }));
  assert.match(text, /прегледа 8 спомена/u);
  assert.match(text, /„Отговорът започва винаги със ЗОРА-527 и има 3 точки“ ↔ „Отговорът започва с ИЗГРЕВ-888 и има 3 точки“/u);
  assert.match(text, /Нищо не е изтрито/u);
  assert.match(renderLibrarianReport(reviewLibrary(records, { now: NOW }), { english: true }), /Nothing was deleted/u);
});

test("plain words, Latin letters and typos call the librarian; other talk does not", () => {
  for (const text of ["провери библиотеката", "Прегледай моята библиотека!", "библиотекар", "proveri bibliotekata",
    "pregledai mi bibliotekata", "BIBLIOTEKAR", "check my library"]) {
    assert.equal(isLibrarianCommand(text), true, text);
  }
  for (const text of ["какво е библиотека", "провери библиотеката и изтрий всичко", "kakvo ima v bibliotekata"]) {
    assert.equal(isLibrarianCommand(text), false, text);
  }
});

test("one review a day per person, again when a memory is added", async () => {
  let clock = NOW;
  const store = { alice: records.slice(0, 2), bob: [] };
  const librarian = createLibrarian({
    listMemories: async (ownerId) => store[ownerId],
    now: () => clock,
  });
  const first = await librarian.review("alice");
  assert.equal(await librarian.review("alice"), first);
  assert.equal((await librarian.review("bob")).total, 0);
  store.alice = records.slice(0, 3);
  assert.equal((await librarian.review("alice")).total, 3);
  clock += 25 * 3_600_000;
  assert.notEqual(await librarian.review("alice"), first);
  await assert.rejects(librarian.review(""));
});

test("GET /review answers only with the signed-in person's own report", async () => {
  const seen = [];
  const router = createUserLibraryRouter({
    service: { read: async () => ({}), save: async () => ({}) },
    librarian: { review: async (ownerId) => { seen.push(ownerId); return { total: 1 }; } },
  });
  const layer = router.stack.find((item) => item.route?.path === "/review");
  const res = { body: null, statusCode: 200, json(value) { this.body = value; return this; }, status(code) { this.statusCode = code; return this; } };
  await layer.route.stack[0].handle({ owner: { memoryOwnerId: "alice" }, query: { ownerId: "bob" } }, res);
  assert.deepEqual(seen, ["alice"]);
  assert.deepEqual(res.body, { total: 1 });
});
