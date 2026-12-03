import assert from "node:assert/strict";
import test from "node:test";

import {
  deleteAllMemorySuggestions,
  listMemorySuggestions,
  MEMORY_SUGGESTION_COLLECTION,
  MEMORY_SUGGESTION_TTL_MS,
  removeExpiredMemorySuggestions,
  setMemorySuggestionStoreForTests,
  suggestMemory,
} from "../src/services/memorySuggestionService.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";

const COLLECTION = MEMORY_SUGGESTION_COLLECTION;
const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 1);

// Lets the background delete of a list finish.
const settle = () => new Promise((resolve) => setImmediate(resolve));

// Sets the inbox store for one test (the local store by default).
function useStore(t, store = createLocalDocumentStore()) {
  setMemorySuggestionStoreForTests(store);
  t.after(() => setMemorySuggestionStoreForTests(null));
  return store;
}

// The same store, writing down every query and commit.
function recorded(store) {
  const queries = [];
  const commits = [];
  return {
    queries,
    commits,
    store: {
      ...store,
      query(collection, options) {
        queries.push(options);
        return store.query(collection, options);
      },
      commitOperations(operations) {
        commits.push(operations);
        return store.commitOperations(operations);
      },
    },
  };
}

// A stored suggestion as suggestMemory writes it.
let seeded = 0;
async function seed(store, { ownerId = "owner-a", expiresAt }) {
  seeded += 1;
  const id = seeded.toString(16).padStart(40, "0");
  await store.set(COLLECTION, id, {
    ownerId,
    fact: `Факт номер ${seeded}`,
    scope: "personal",
    source: "claude",
    kind: "suggestion",
    status: "proposed",
    confidence: "inferred",
    createdAt: new Date(START).toISOString(),
    expiresAt,
  });
  return id;
}

async function idsOf(store, ownerId) {
  const documents = await store.queryEqual(COLLECTION, "ownerId", ownerId, 1000);
  return documents.map(({ id }) => id).sort();
}

test("account deletion deletes every suggestion of the person, expired or not, and nobody else's", async (t) => {
  const store = createLocalDocumentStore();
  const { store: watched, commits } = recorded(store);
  useStore(t, watched);
  const now = () => START;
  const mine = [
    (await suggestMemory(
      { ownerId: "owner-a", fact: "Книгата е за морето.", projectId: "book-1" },
      { now },
    )).id,
  ];
  await suggestMemory({ ownerId: "owner-ab", fact: "Работя от Варна." }, { now });
  await suggestMemory({ ownerId: "owner-b", fact: "Работя от Пловдив." }, { now });
  // Past one query (1000) and one commit (500); every other one expired
  // long ago, which the inbox list never shows.
  for (let index = 0; index < 1_203; index += 1) {
    const days = index % 2 ? -60 : 10;
    mine.push(
      await seed(store, { expiresAt: new Date(START + days * DAY).toISOString() }),
    );
  }
  const othersBefore = [await idsOf(store, "owner-ab"), await idsOf(store, "owner-b")];

  await assert.rejects(deleteAllMemorySuggestions("  "), { code: "AUTH_REQUIRED" });
  assert.equal(commits.length, 0);

  assert.equal(await deleteAllMemorySuggestions("owner-a"), 1_204);
  assert.deepEqual(commits.map((operations) => operations.length), [500, 500, 204]);
  assert.deepEqual(
    commits.flat().map(({ id }) => id).sort(),
    [...mine].sort(),
  );
  assert.deepEqual(await idsOf(store, "owner-a"), []);
  assert.equal(othersBefore.every((ids) => ids.length === 1), true);
  assert.deepEqual(
    [await idsOf(store, "owner-ab"), await idsOf(store, "owner-b")],
    othersBefore,
  );
  assert.equal(await deleteAllMemorySuggestions("owner-a"), 0);
});

test("account deletion stops with the error when the database cannot delete", async (t) => {
  const store = createLocalDocumentStore();
  await seed(store, { expiresAt: new Date(START).toISOString() });
  useStore(t, {
    ...store,
    async commitOperations() {
      throw Object.assign(new Error("Firestore заявката е неуспешна (503)."), {
        code: "FIRESTORE_UNAVAILABLE",
      });
    },
  });
  await assert.rejects(deleteAllMemorySuggestions("owner-a"), {
    code: "FIRESTORE_UNAVAILABLE",
  });
  assert.equal((await idsOf(store, "owner-a")).length, 1);
});

test("a suggestion goes in the cleanup 30 days after it was made, not before", async (t) => {
  const store = useStore(t);
  const made = await suggestMemory(
    { ownerId: "owner-a", fact: "Работя от София." },
    { now: () => START },
  );
  const due = START + MEMORY_SUGGESTION_TTL_MS;
  assert.equal(await removeExpiredMemorySuggestions({ now: due }), 0);
  assert.ok(await store.get(COLLECTION, made.id));
  assert.equal(await removeExpiredMemorySuggestions({ now: due + 1 }), 1);
  assert.equal(await store.get(COLLECTION, made.id), null);
});

test("the site-wide cleanup deletes only expired suggestions, at most `limit` a run", async (t) => {
  const store = createLocalDocumentStore();
  const { store: watched, queries } = recorded(store);
  useStore(t, watched);
  const now = START;
  const at = (offset) => new Date(now + offset).toISOString();
  const expired = [];
  for (const [ownerId, days] of [
    ["owner-a", 1],
    ["owner-b", 2],
    ["owner-a", 40],
    ["owner-c", 3],
    ["owner-b", 5],
  ]) {
    expired.push(await seed(store, { ownerId, expiresAt: at(-days * DAY) }));
  }
  const waiting = [
    // Due exactly now: it goes at a later run.
    await seed(store, { expiresAt: at(0) }),
    await seed(store, { expiresAt: at(1) }),
    await seed(store, { ownerId: "owner-b", expiresAt: at(29 * DAY) }),
  ];

  assert.equal(await removeExpiredMemorySuggestions({ now, limit: 2 }), 2);
  assert.deepEqual(queries[0], {
    filters: [{ field: "expiresAt", op: "LESS_THAN", value: at(0) }],
    limit: 2,
    includeMetadata: true,
  });
  assert.equal(await removeExpiredMemorySuggestions({ now, limit: 2 }), 2);
  assert.equal(await removeExpiredMemorySuggestions({ now, limit: 2 }), 1);
  assert.equal(await removeExpiredMemorySuggestions({ now, limit: 2 }), 0);
  for (const id of expired) assert.equal(await store.get(COLLECTION, id), null);
  for (const id of waiting) assert.ok(await store.get(COLLECTION, id));

  for (let index = 0; index < 60; index += 1) {
    await seed(store, { expiresAt: at(-DAY) });
  }
  assert.equal(await removeExpiredMemorySuggestions({ now }), 50);
  assert.equal(await removeExpiredMemorySuggestions({ now }), 10);
  assert.equal(await removeExpiredMemorySuggestions({ now, limit: 10_000 }), 0);
  assert.equal(queries.at(-1).limit, 500);
});

test("the cleanup goes by the time, not by how the text sorts", async (t) => {
  const store = useStore(t);
  // Sorts before today's date as text, but means the year 10000.
  const farFuture = await seed(store, { expiresAt: "+010000-01-01T00:00:00.000Z" });
  const expired = await seed(store, { expiresAt: new Date(START - DAY).toISOString() });
  assert.equal(await removeExpiredMemorySuggestions({ now: START }), 1);
  assert.ok(await store.get(COLLECTION, farFuture));
  assert.equal(await store.get(COLLECTION, expired), null);
});

test("a fact suggested again while the cleanup runs stays", async (t) => {
  const store = createLocalDocumentStore();
  let clock = START;
  const now = () => clock;
  setMemorySuggestionStoreForTests(store);
  const first = await suggestMemory({ ownerId: "owner-a", fact: "Работя от София." }, { now });
  const other = await suggestMemory({ ownerId: "owner-b", fact: "Работя от Пловдив." }, { now });
  clock += 31 * DAY;
  const renewed = new Date(clock + MEMORY_SUGGESTION_TTL_MS).toISOString();
  // Right after the cleanup reads, the same fact is suggested again: same
  // id, new 30 days.
  useStore(t, {
    ...store,
    async query(collection, options) {
      const found = await store.query(collection, options);
      const { data } = await store.get(COLLECTION, first.id);
      await store.set(COLLECTION, first.id, { ...data, expiresAt: renewed });
      return found;
    },
  });
  const errors = t.mock.method(console, "error", () => {});

  assert.equal(await removeExpiredMemorySuggestions({ now: clock }), 0);
  assert.equal(errors.mock.callCount(), 1);
  assert.equal(
    errors.mock.calls[0].arguments[1].upstreamErrorStatus,
    "FAILED_PRECONDITION",
  );
  assert.equal((await store.get(COLLECTION, first.id)).data.expiresAt, renewed);

  // The next run removes what is left and keeps the fact made again.
  setMemorySuggestionStoreForTests(store);
  assert.equal(await removeExpiredMemorySuggestions({ now: clock }), 1);
  assert.equal(await store.get(COLLECTION, other.id), null);
  assert.equal((await store.get(COLLECTION, first.id)).data.expiresAt, renewed);
});

test("the site-wide cleanup never throws", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  // No suggestion database (local development): nothing stored, nothing logged.
  setMemorySuggestionStoreForTests(null);
  assert.equal(await removeExpiredMemorySuggestions({ env: {} }), 0);
  assert.equal(errors.mock.callCount(), 0);

  // A database failure is logged without any data, and the run ends.
  useStore(t, {
    ...createLocalDocumentStore(),
    async query() {
      throw Object.assign(new Error("Firestore заявката е неуспешна (503)."), {
        code: "FIRESTORE_UNAVAILABLE",
        status: 503,
      });
    },
  });
  assert.equal(await removeExpiredMemorySuggestions(), 0);
  assert.deepEqual(
    errors.mock.calls.map(({ arguments: args }) => args),
    [
      [
        "[Memory inbox] Expired cleanup failure",
        { name: "Error", code: "FIRESTORE_UNAVAILABLE", status: 503 },
      ],
    ],
  );
});

test("the inbox list deletes the expired suggestions it hides, in the background", async (t) => {
  const store = useStore(t);
  let clock = START;
  const now = () => clock;
  const old = await suggestMemory({ ownerId: "owner-a", fact: "Работя от София." }, { now });
  const oldInProject = await suggestMemory(
    { ownerId: "owner-a", fact: "Книгата е за морето.", projectId: "book-1" },
    { now },
  );
  const othersOld = await suggestMemory({ ownerId: "owner-b", fact: "Работя от Пловдив." }, { now });
  clock += 10 * DAY;
  const waiting = await suggestMemory({ ownerId: "owner-a", fact: "Имам куче." }, { now });
  clock += 21 * DAY;

  assert.deepEqual(
    await listMemorySuggestions("owner-a", { now, projectId: "book-1" }),
    [],
  );
  await settle();
  assert.equal(await store.get(COLLECTION, old.id), null);
  assert.equal(await store.get(COLLECTION, oldInProject.id), null);
  assert.ok(await store.get(COLLECTION, waiting.id));
  // Another person's suggestions go with their own list or the cleanup.
  assert.ok(await store.get(COLLECTION, othersOld.id));
});

test("the background delete never fails the list and keeps a fact suggested again", async (t) => {
  const store = createLocalDocumentStore();
  let clock = START;
  const now = () => clock;
  setMemorySuggestionStoreForTests(store);
  const old = await suggestMemory({ ownerId: "owner-a", fact: "Работя от София." }, { now });
  clock += 31 * DAY;

  // A database that cannot delete: the list still answers.
  useStore(t, {
    ...store,
    commitOperations() {
      throw new Error("Firestore заявката е неуспешна (503).");
    },
  });
  assert.deepEqual(await listMemorySuggestions("owner-a", { now }), []);
  await settle();
  assert.ok(await store.get(COLLECTION, old.id));

  // The delete lands only after the same fact was suggested again (same id,
  // new 30 days): the new suggestion stays.
  let land;
  const landed = new Promise((resolve) => {
    land = resolve;
  });
  useStore(t, {
    ...store,
    async commitOperations(operations) {
      await landed;
      return store.commitOperations(operations);
    },
  });
  const again = await suggestMemory({ ownerId: "owner-a", fact: "Работя от София." }, { now });
  assert.equal(again.id, old.id);
  land();
  await settle();
  assert.deepEqual(
    (await listMemorySuggestions("owner-a", { now })).map(({ id }) => id),
    [old.id],
  );
});
