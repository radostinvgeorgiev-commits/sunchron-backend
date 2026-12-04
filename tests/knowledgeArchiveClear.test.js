import assert from "node:assert/strict";
import test from "node:test";

import { createFirestoreDocumentStore } from "../src/services/firestoreDocumentStore.js";
import {
  KNOWLEDGE_CONFIG,
  createInMemoryKnowledgeStore,
  deleteAllApprovedKnowledge,
  listApprovedKnowledge,
  listApprovedKnowledgeForExport,
  saveApprovedKnowledgeItems,
  setFirestoreKnowledgeStoreForTests,
} from "../src/services/knowledgeService.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";

const COLLECTION = KNOWLEDGE_CONFIG.collection;
const ALICE = "identity-platform:alice";
// Another person whose id starts with Alice's: a prefix match would take it.
const ALICE_LONGER = "identity-platform:alice2";
const BOB = "identity-platform:bob";

test.afterEach(() => setFirestoreKnowledgeStoreForTests(null));

const item = (text, extra = {}) => ({
  text,
  sourceId: "chat-1",
  sourceTitle: "Стар разговор",
  ...extra,
});

// Writes `count` items of one person straight into the store, in commits of
// up to 500. Ids sort in the order they are made.
async function seed(store, ownerId, count) {
  const label = ownerId.replace(/[^a-z0-9]/gu, "-");
  const operations = Array.from({ length: count }, (_, index) => ({
    type: "set",
    collection: COLLECTION,
    id: `knowledge-${label}-${String(index).padStart(5, "0")}`,
    data: {
      ownerId,
      text: `Бележка ${index} на ${label}.`,
      status: "approved",
      createdAt: new Date(Date.UTC(2026, 10, 1) + index * 1000).toISOString(),
    },
  }));
  for (let start = 0; start < operations.length; start += 500) {
    await store.commitOperations(operations.slice(start, start + 500));
  }
  return operations.map(({ id }) => id);
}

// The local store, remembering every query and commit it is asked for.
function recordingStore() {
  const local = createLocalDocumentStore();
  const queries = [];
  const commits = [];
  const store = {
    ...local,
    query(collection, options) {
      queries.push({ collection, ...options });
      return local.query(collection, options);
    },
    async commitOperations(operations) {
      commits.push(operations);
      return local.commitOperations(operations);
    },
  };
  return { store, queries, commits };
}

const textsOf = async (ownerId, store) =>
  (await listApprovedKnowledgeForExport(ownerId, { store })).map(
    ({ text }) => text,
  );

test("account deletion removes every archive knowledge item of the person and nothing of anyone else", async () => {
  const store = createInMemoryKnowledgeStore();
  setFirestoreKnowledgeStoreForTests(store);
  await saveApprovedKnowledgeItems({
    ownerId: ALICE,
    items: [
      item("Алиса тренира всяка сутрин в седем."),
      item("Проектът започва със здраве и тренировки.", { scope: "project" }),
    ],
  });
  await saveApprovedKnowledgeItems({
    ownerId: ALICE_LONGER,
    items: [item("Друг човек с подобен профил.")],
  });
  await saveApprovedKnowledgeItems({
    ownerId: BOB,
    items: [item("Боб пише книга за морето.")],
  });
  // An item of another status is the person's too.
  await store.commitOperations([
    {
      type: "set",
      collection: COLLECTION,
      id: "knowledge-archived-alice",
      data: { ownerId: ALICE, text: "Стара бележка.", status: "archived" },
    },
  ]);

  // Only the exact id counts: one with a space around it names nobody.
  assert.equal(await deleteAllApprovedKnowledge(` ${ALICE}`), 0);
  assert.equal(store._documents.size, 5);

  // The way account deletion calls it: the owner id alone.
  assert.equal(await deleteAllApprovedKnowledge(ALICE), 3);
  assert.deepEqual(await listApprovedKnowledgeForExport(ALICE), []);
  assert.deepEqual(await listApprovedKnowledge({ ownerId: ALICE }), []);
  assert.deepEqual(
    (await listApprovedKnowledge({ ownerId: ALICE_LONGER })).map(
      ({ text }) => text,
    ),
    ["Друг човек с подобен профил."],
  );
  assert.deepEqual(
    (await listApprovedKnowledge({ ownerId: BOB })).map(({ text }) => text),
    ["Боб пише книга за морето."],
  );
  assert.equal(store._documents.size, 2);
  // A second run finds nothing left.
  assert.equal(await deleteAllApprovedKnowledge(ALICE), 0);
});

test("deletion pages past the 500 one query returns, with one equality filter and commits of up to 500", async () => {
  const { store, queries, commits } = recordingStore();
  const aliceIds = await seed(store, ALICE, 1_234);
  await seed(store, ALICE_LONGER, 3);
  await seed(store, BOB, 500);
  queries.length = 0;
  commits.length = 0;

  assert.equal(await deleteAllApprovedKnowledge(ALICE, { store }), 1_234);

  assert.equal(queries.length, 3);
  for (const query of queries) {
    assert.equal(query.collection, COLLECTION);
    assert.deepEqual(query.filters, [{ field: "ownerId", value: ALICE }]);
    assert.deepEqual(query.orderBy, {
      field: "__name__",
      direction: "ASCENDING",
    });
    assert.equal(query.limit, 500);
  }
  assert.deepEqual(
    queries.map(({ startAfterId }) => startAfterId),
    [undefined, aliceIds[499], aliceIds[999]],
  );
  assert.deepEqual(
    commits.map((operations) => operations.length),
    [500, 500, 234],
  );
  const deletedIds = commits.flat().map(({ type, collection, id }) => {
    assert.equal(type, "delete");
    assert.equal(collection, COLLECTION);
    return id;
  });
  assert.deepEqual(deletedIds, aliceIds);

  assert.deepEqual(await textsOf(ALICE, store), []);
  assert.equal((await textsOf(ALICE_LONGER, store)).length, 3);
  assert.equal((await textsOf(BOB, store)).length, 500);

  // Exactly one full page: a second query finds nothing more.
  queries.length = 0;
  assert.equal(await deleteAllApprovedKnowledge(BOB, { store }), 500);
  assert.equal(queries.length, 2);
  assert.equal((await textsOf(ALICE_LONGER, store)).length, 3);
});

test("the data copy has every item of the person, of any status, with its saved fields and no owner key", async () => {
  const store = createLocalDocumentStore();
  await saveApprovedKnowledgeItems({
    ownerId: ALICE,
    store,
    now: () => "2026-11-02T09:30:00.000Z",
    items: [
      item("Решихме да започнем с тренировките.", {
        category: "decision",
        scope: "project",
        sourceId: "chat-7",
        sourceTitle: "План",
        sourceType: "chatgpt",
        sourceCreatedAt: "2024-05-01T10:00:00.000Z",
        confidence: "high",
      }),
    ],
  });
  await saveApprovedKnowledgeItems({
    ownerId: ALICE,
    store,
    now: () => "2026-11-01T08:00:00.000Z",
    items: [item("Моят часовник мери пулса.")],
  });
  // An item saved before today's fields, with another status.
  await store.set(COLLECTION, "knowledge-legacy", {
    ownerId: ALICE,
    text: "Отпаднала бележка.",
    status: "archived",
    createdAt: "2026-10-01T00:00:00.000Z",
  });
  await saveApprovedKnowledgeItems({
    ownerId: BOB,
    store,
    items: [item("Чуждо знание на Боб.")],
  });

  const copy = await listApprovedKnowledgeForExport(ALICE, { store });
  assert.deepEqual(
    copy.map(({ text }) => text),
    [
      "Отпаднала бележка.",
      "Моят часовник мери пулса.",
      "Решихме да започнем с тренировките.",
    ],
  );

  const decision = copy[2];
  // Every field the save writes is in the copy, except the owner key.
  const saved = (await store.get(COLLECTION, decision.id)).data;
  assert.equal(saved.ownerId, ALICE);
  assert.deepEqual(
    Object.keys(decision).sort(),
    ["id", ...Object.keys(saved).filter((key) => key !== "ownerId")].sort(),
  );
  assert.match(decision.id, /^knowledge-[0-9a-f]{48}$/u);
  assert.deepEqual(decision, {
    id: decision.id,
    text: "Решихме да започнем с тренировките.",
    category: "decision",
    scope: "project",
    sourceId: "chat-7",
    sourceTitle: "План",
    sourceType: "chatgpt",
    sourceCreatedAt: "2024-05-01T10:00:00.000Z",
    confidence: "high",
    status: "approved",
    source: "archive-import-approved",
    createdAt: "2026-11-02T09:30:00.000Z",
    updatedAt: "2026-11-02T09:30:00.000Z",
    approvedAt: "2026-11-02T09:30:00.000Z",
  });
  // Fields an older item never had are empty, not missing.
  assert.equal(copy[0].id, "knowledge-legacy");
  assert.equal(copy[0].status, "archived");
  assert.equal(copy[0].category, null);
  assert.equal(copy[0].approvedAt, null);

  // Plain JSON, without the owner key or anything of Bob.
  assert.deepEqual(JSON.parse(JSON.stringify(copy)), copy);
  assert.doesNotMatch(JSON.stringify(copy), /identity-platform|ownerId|Боб/u);
  // The copy only reads.
  assert.equal(
    (await listApprovedKnowledgeForExport(ALICE, { store })).length,
    3,
  );
  assert.deepEqual(await textsOf(BOB, store), ["Чуждо знание на Боб."]);
});

test("the data copy reads past the first page", async () => {
  const { store, queries, commits } = recordingStore();
  const aliceIds = await seed(store, ALICE, 1_001);
  await seed(store, BOB, 2);
  commits.length = 0;
  queries.length = 0;

  const copy = await listApprovedKnowledgeForExport(ALICE, { store });
  assert.deepEqual(
    copy.map(({ id }) => id),
    aliceIds,
  );
  assert.equal(queries.length, 3);
  assert.equal(commits.length, 0);
});

test("nothing is read or deleted without an exact owner id", async () => {
  const untouchable = {
    queryEqual() {
      throw new Error("no read without an owner");
    },
    commitOperations() {
      throw new Error("no delete without an owner");
    },
  };
  for (const owner of [undefined, null, "", "   ", 42, { id: ALICE }]) {
    await assert.rejects(
      deleteAllApprovedKnowledge(owner, { store: untouchable }),
      { code: "KNOWLEDGE_OWNER_REQUIRED", status: 400 },
    );
    await assert.rejects(
      listApprovedKnowledgeForExport(owner, { store: untouchable }),
      { code: "KNOWLEDGE_OWNER_REQUIRED", status: 400 },
    );
  }
});

test("items of other people never go, even from a store that ignores the owner filter", async () => {
  const inner = createInMemoryKnowledgeStore();
  await saveApprovedKnowledgeItems({
    ownerId: ALICE,
    store: inner,
    items: [item("Алиса има куче на име Рекс.")],
  });
  await saveApprovedKnowledgeItems({
    ownerId: BOB,
    store: inner,
    items: [item("Боб живее във Варна."), item("Боб обича планините.")],
  });
  const careless = {
    ...inner,
    // Answers every query with everyone's items, in id order.
    queryEqual: (collection, _field, _value, limit, options) =>
      inner.queryEqual(collection, "status", "approved", limit, options),
  };

  assert.deepEqual(await textsOf(ALICE, careless), [
    "Алиса има куче на име Рекс.",
  ]);
  assert.equal(await deleteAllApprovedKnowledge(ALICE, { store: careless }), 1);
  assert.deepEqual((await textsOf(BOB, inner)).sort(), [
    "Боб живее във Варна.",
    "Боб обича планините.",
  ]);
  assert.equal(inner._documents.size, 2);
});

test("a store that does not move past its cursor stops the run instead of looping", async () => {
  const inner = createInMemoryKnowledgeStore();
  await seed(inner, ALICE, 501);
  const stuck = {
    ...inner,
    queryEqual: (collection, field, value, limit) =>
      inner.queryEqual(collection, field, value, limit, {
        orderBy: { field: "__name__", direction: "ASCENDING" },
      }),
  };
  await assert.rejects(
    listApprovedKnowledgeForExport(ALICE, { store: stuck }),
    {
      code: "KNOWLEDGE_PAGINATION_STALLED",
    },
  );
});

test("the Firestore query is one equality filter on ownerId ordered by document id", async () => {
  const base = "projects/novarium-test/databases/(default)/documents";
  const names = Array.from(
    { length: 502 },
    (_, index) => `knowledge-${String(index).padStart(4, "0")}`,
  );
  const requests = [];
  const reply = (payload) => ({
    ok: true,
    status: 200,
    json: async () => payload,
  });
  const fetchImpl = async (url, init = {}) => {
    const target = String(url);
    if (target.startsWith("http://metadata.google.internal/")) {
      return reply({ access_token: "fake-access", expires_in: 3600 });
    }
    const body = JSON.parse(init.body || "{}");
    requests.push({ target, body });
    if (target.endsWith(":runQuery")) {
      const query = body.structuredQuery;
      const after = query.startAt?.values?.[0]?.referenceValue
        ?.split("/")
        .at(-1);
      return reply(
        names
          .filter((name) => !after || name > after)
          .slice(0, query.limit)
          .map((name) => ({
            document: {
              name: `${base}/${COLLECTION}/${name}`,
              fields: {
                ownerId: { stringValue: ALICE },
                text: { stringValue: `Бележка ${name}.` },
              },
            },
          })),
      );
    }
    if (target.endsWith(":commit")) return reply({ writeResults: [] });
    throw new Error(`Unexpected request ${target}`);
  };
  const store = createFirestoreDocumentStore({
    env: {
      GOOGLE_CLOUD_PROJECT: "novarium-test",
      PERSISTENCE_BACKEND: "firestore",
    },
    fetchImpl,
  });

  const copy = await listApprovedKnowledgeForExport(ALICE, { store });
  assert.equal(copy.length, 502);
  assert.equal(copy[0].text, "Бележка knowledge-0000.");
  assert.ok(requests.every(({ target }) => target.endsWith(":runQuery")));

  requests.length = 0;
  assert.equal(await deleteAllApprovedKnowledge(ALICE, { store }), 502);
  const queries = requests
    .filter(({ target }) => target.endsWith(":runQuery"))
    .map(({ body }) => body.structuredQuery);
  assert.equal(queries.length, 2);
  for (const query of queries) {
    assert.deepEqual(query.from, [{ collectionId: COLLECTION }]);
    assert.deepEqual(query.where, {
      fieldFilter: {
        field: { fieldPath: "ownerId" },
        op: "EQUAL",
        value: { stringValue: ALICE },
      },
    });
    assert.deepEqual(query.orderBy, [
      { field: { fieldPath: "__name__" }, direction: "ASCENDING" },
    ]);
    assert.equal(query.limit, 500);
  }
  assert.equal(queries[0].startAt, undefined);
  assert.deepEqual(queries[1].startAt, {
    values: [{ referenceValue: `${base}/${COLLECTION}/knowledge-0499` }],
    before: false,
  });
  const commits = requests
    .filter(({ target }) => target.endsWith(":commit"))
    .map(({ body }) => body.writes);
  assert.deepEqual(
    commits.map((writes) => writes.length),
    [500, 2],
  );
  assert.deepEqual(
    commits.flat(),
    names.map((name) => ({ delete: `${base}/${COLLECTION}/${name}` })),
  );
});
