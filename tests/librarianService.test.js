import assert from "node:assert/strict";
import test from "node:test";

import {
  createLibrarian,
  isLibrarianCommand,
  renderLibrarianReport,
  reviewLibrary,
} from "../src/services/librarianService.js";
import { listLibrarianMemorySample, setFirestoreMemoryStoreForTests } from "../src/services/memoryService.js";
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
  assert.deepEqual(review.stale.map(({ id, days }) => [id, days]), [["record-7", 400]]);
  assert.deepEqual(review.duplicates.map((pair) => pair.map(({ id }) => id)), [["record-3", "record-4"]]);
  assert.deepEqual(
    review.conflicts.map((pair) => pair.map(({ id }) => id)),
    [["record-1", "record-2"], ["record-5", "record-6"]],
  );
});

test("unrelated memories are left alone", () => {
  const review = reviewLibrary([
    { id: "a", fact: "Живея във Варна", updatedAt: daysAgo(1) },
    { id: "b", fact: "Обичам риболов с червена примамка", updatedAt: daysAgo(1) },
  ], { now: NOW });
  assert.deepEqual(review.counts, { stale: 0, duplicates: 0, conflicts: 0 });
  assert.match(renderLibrarianReport(review), /Сред прегледаните записи няма сигнали/u);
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
  const res = { body: null, statusCode: 200, headers: {}, setHeader(name, value) { this.headers[name] = value; }, json(value) { this.body = value; return this; }, status(code) { this.statusCode = code; return this; } };
  await layer.route.stack[0].handle({ owner: { memoryOwnerId: "alice" }, query: { ownerId: "bob" } }, res);
  assert.deepEqual(seen, ["alice"]);
  assert.deepEqual(res.body, { total: 1 });
  assert.equal(res.headers["Cache-Control"], "no-store");
});

test("same-id edits and provenance updates invalidate a bounded account cache", async () => {
  const values = { alice: [records[5], records[6]], bob: [records[5]] };
  const librarian = createLibrarian({
    listMemories: async (ownerId) => ({ records: values[ownerId], limited: true }), now: () => NOW,
  });
  const a = await librarian.review("alice");
  const b = await librarian.review("bob");
  assert.equal(a.candidates[0].kind, "stale");
  assert.equal(b.candidates.length, 0);
  assert.match(renderLibrarianReport(a), /ограничена извадка/u);
  values.alice[1] = { ...values.alice[1], fact: "Новият факт е проверен днес", updatedAt: daysAgo(1) };
  const edited = await librarian.review("alice");
  assert.notEqual(edited, a);
  assert.equal(edited.candidates.length, 0);
  values.alice[1] = { ...values.alice[1], sourceRefs: [{ type: "conversation", id: "c2" }] };
  assert.notEqual(await librarian.review("alice"), edited);
  assert.equal(await librarian.review("bob"), b);
});

test("bounded source only reads the requested account and skips history, canonical and mismatched records", async () => {
  const queries = [];
  setFirestoreMemoryStoreForTests({
    listProfileDocuments: async (owner, limit) => {
      queries.push(["profile", owner, limit]);
      return [
        { id: "p1", data: { ownerId: "alice", fact: "Стари факти за библиотеката" } },
        { id: "p2", data: { ownerId: "alice", fact: "Стари факти за библиотеката" } },
        { id: "old", data: { ownerId: "alice", fact: "Архивирано", status: "archived" } },
        { id: "other", data: { ownerId: "bob", fact: "Друг профил" } },
        { id: "mixed-profile", data: { ownerId: "alice", avatarAutoOwnerId: "bob", fact: "Mixed profile leak" } },
        { id: "mixed-history", data: { ownerId: "alice", cognitiveHistoryOwnerId: "bob", fact: "Mixed history leak" } },
      ];
    },
    listAvatarTopicDocuments: async (owner, limit) => {
      queries.push(["automatic", owner, limit]);
      return [
        { id: "odd", data: { avatarAutoOwnerId: "bob", source: "avatar-automatic", scope: "personal", fact: "Друг профил" } },
        { id: "mixed-automatic", data: { ownerId: "bob", avatarAutoOwnerId: "alice", source: "avatar-automatic", scope: "personal", fact: "Mixed automatic leak" } },
      ];
    },
  });
  try {
    const sample = await listLibrarianMemorySample("alice");
    assert.deepEqual(queries, [["profile", "alice", 251], ["automatic", "alice", 251]]);
    assert.deepEqual(sample.records.map(({ id }) => id), ["p1", "p2"]);
    const report = reviewLibrary(sample.records, { now: NOW });
    assert.equal(report.candidates[0].kind, "duplicate");
    assert.equal(report.candidates[0].actionAuthority, "none");
    assert.equal(report.coverage.unknownDates, 2);
  } finally { setFirestoreMemoryStoreForTests(null); }
});

test("review provenance is category-only, not identifiers, secrets or raw third-party data", async () => {
  const values = [{
    id: "private-db-record", projectId: "private-project-id", fact: "Old memory to check", updatedAt: daysAgo(400),
    source: "raw-source-token",
    sourceRefs: [
      { type: "conversation", id: "owner-private-session" },
      { type: "gmail", id: "raw-secret-ref", token: "hidden-token" },
      { type: "secret-typed-identifier", id: "internal-owner-id", raw: "body data" },
    ],
    confidence: "opaque-token",
  }];
  const service = createLibrarian({ listMemories: async () => values, now: () => NOW });
  const router = createUserLibraryRouter({ service: {}, librarian: service });
  const layer = router.stack.find((item) => item.route?.path === "/review");
  const res = { body: null, statusCode: 200, headers: {}, setHeader(name, value) { this.headers[name] = value; }, json(value) { this.body = value; return this; }, status(code) { this.statusCode = code; return this; } };
  await layer.route.stack[0].handle({ owner: { memoryOwnerId: "alice" } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.stale[0].sourceRefs, [{ type: "conversation" }, { type: "gmail" }, { type: "other" }]);
  assert.equal(res.body.stale[0].source, "other");
  assert.equal(res.body.stale[0].originalConfidence, null);
  const output = JSON.stringify(res.body);
  assert.doesNotMatch(output, /owner-private-session|raw-secret-ref|hidden-token|secret-typed-identifier|internal-owner-id|body data|raw-source-token|opaque-token|private-db-record|private-project-id|"revision"|[a-f0-9]{64}/u);
  assert.equal(res.body.candidates[0].id, "stale-1");
  assert.equal(res.headers["Cache-Control"], "no-store");
});
