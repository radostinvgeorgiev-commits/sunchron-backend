import assert from "node:assert/strict";
import test from "node:test";

import { createFirestoreMemoryStore } from "../src/services/firestoreMemoryStore.js";

test("conversation reads use the owner index and preserve newest session context", async () => {
  const calls = [];
  const documents = [
    {
      id: "old",
      data: {
        ownerId: "owner-a",
        sessionId: "session-a",
        role: "user",
        content: "Стар въпрос",
        createdAt: "2026-08-21T10:00:00.000Z",
      },
    },
    {
      id: "other-session",
      data: {
        ownerId: "owner-a",
        sessionId: "session-b",
        role: "assistant",
        content: "Друг разговор",
        createdAt: "2026-08-21T12:00:00.000Z",
      },
    },
    {
      id: "new",
      data: {
        ownerId: "owner-a",
        sessionId: "session-a",
        role: "assistant",
        content: "Да я изпълня ли?",
        createdAt: "2026-08-21T11:00:00.000Z",
      },
    },
  ];
  const documentStore = {
    async queryEqual(collection, field, value, limit, options = {}) {
      calls.push({ collection, field, value, limit, options });
      return structuredClone(
        documents.filter((document) => document.data[field] === value),
      );
    },
  };
  const store = createFirestoreMemoryStore({
    env: {
      GOOGLE_CLOUD_PROJECT: "test-project",
      FIRESTORE_DATABASE_ID: "(default)",
    },
    documentStore,
  });

  const all = await store.listConversationDocuments("owner-a", 2);
  const session = await store.listConversationSessionDocuments(
    "owner-a",
    "session-a",
    2,
  );

  assert.deepEqual(
    all.map(({ id }) => id),
    ["other-session", "new"],
  );
  assert.deepEqual(
    session.map(({ id }) => id),
    ["new", "old"],
  );
  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map(({ field, value, limit }) => ({ field, value, limit })),
    [
      { field: "ownerId", value: "owner-a", limit: 1_000 },
      { field: "sessionId", value: "session-a", limit: 250 },
    ],
  );
  assert.deepEqual(calls[1].options.orderBy, {
    field: "__name__",
    direction: "ASCENDING",
  });
});

// A stand-in that pages like Firestore: equality on one field, ordered by
// the document number, `limit` at a time after `startAfterId`.
function pagingDocumentStore(documents) {
  const calls = [];
  return {
    calls,
    async queryEqual(_collection, field, value, limit, { startAfterId } = {}) {
      calls.push({ field, value, limit, startAfterId });
      const all = documents
        .filter((document) => document.data?.[field] === value)
        .sort((left, right) => left.id.localeCompare(right.id));
      const start = startAfterId
        ? all.findIndex(({ id }) => id === startAfterId) + 1
        : 0;
      return structuredClone(all.slice(start, start + limit));
    },
  };
}

test("a busy person's current chat is read by its own number, every page, only their own messages", async () => {
  const documents = [];
  const at = (minute) => new Date(Date.UTC(2026, 11, 1, 0, minute)).toISOString();
  // 1 200 older messages in other chats come first by document number, so
  // the person's first 1 000 messages hold none of the current chat.
  for (let index = 0; index < 1_200; index += 1) {
    documents.push({
      id: `a${String(index).padStart(5, "0")}`,
      data: { ownerId: "owner-a", sessionId: `old-${index % 7}`, role: "user", content: `стар ${index}`, createdAt: at(index) },
    });
  }
  // The current chat: 300 messages (two pages), and two of another account
  // that went on under the same number before 2026-12-03.
  for (let index = 0; index < 300; index += 1) {
    documents.push({
      id: `b${String(index).padStart(5, "0")}`,
      data: { ownerId: "owner-a", sessionId: "now", role: index % 2 ? "assistant" : "user", content: `ново ${index}`, createdAt: at(2_000 + index) },
    });
  }
  documents.push(
    { id: "c-other-1", data: { ownerId: "owner-b", sessionId: "now", role: "user", content: "чуждо", createdAt: at(9_000) } },
    { id: "c-other-2", data: { ownerId: "owner-b", sessionId: "now", role: "assistant", content: "чуждо", createdAt: at(9_001) } },
  );
  const documentStore = pagingDocumentStore(documents);
  const store = createFirestoreMemoryStore({
    env: { GOOGLE_CLOUD_PROJECT: "test-project", FIRESTORE_DATABASE_ID: "(default)" },
    documentStore,
  });

  const session = await store.listConversationSessionDocuments("owner-a", "now", 20);

  assert.deepEqual(
    session.map(({ data }) => data.content),
    Array.from({ length: 20 }, (_, index) => `ново ${299 - index}`),
    "the newest 20 of the current chat, newest first",
  );
  assert.ok(session.every(({ data }) => data.ownerId === "owner-a"));
  assert.deepEqual(
    documentStore.calls.map(({ field, value, startAfterId }) => ({ field, value, startAfterId })),
    [
      { field: "sessionId", value: "now", startAfterId: undefined },
      { field: "sessionId", value: "now", startAfterId: "b00249" },
    ],
  );
});

test("a chat longer than the page bound is read in part and says so in the log", async () => {
  const documents = [];
  for (let index = 0; index < 5_100; index += 1) {
    documents.push({
      id: `m${String(index).padStart(5, "0")}`,
      data: { ownerId: "owner-a", sessionId: "long", role: "user", content: `${index}`, createdAt: new Date(Date.UTC(2026, 0, 1) + index * 1_000).toISOString() },
    });
  }
  const documentStore = pagingDocumentStore(documents);
  const store = createFirestoreMemoryStore({
    env: { GOOGLE_CLOUD_PROJECT: "test-project", FIRESTORE_DATABASE_ID: "(default)" },
    documentStore,
  });
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  try {
    const session = await store.listConversationSessionDocuments("owner-a", "long", 5);
    assert.equal(session.length, 5);
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(documentStore.calls.length, 20, "at most 20 pages");
  assert.deepEqual(warnings, ["[Memory] a very long chat was read only in part."]);
});
