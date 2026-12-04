import assert from "node:assert/strict";
import test from "node:test";

import {
  GMAIL_RETENTION_DAYS,
  GMAIL_RETENTION_MS,
  createGmailSweeper,
  gmailDataReadThisTurn,
  gmailRetentionFields,
  isExpiredGmailRecord,
  markGmailDataRead,
  runInGmailTurnScope,
} from "../src/services/gmailRetentionService.js";
import {
  decodeFirestoreValue,
  encodeFirestoreValue,
} from "../src/services/firestoreDocumentStore.js";
import { createFirestoreMemoryStore } from "../src/services/firestoreMemoryStore.js";
import {
  deleteGmailDerivedData,
  saveConversationTurn,
  setFirestoreMemoryStoreForTests,
} from "../src/services/memoryService.js";
import { createGoogleDisconnectHandler } from "../src/routes/googleDriveRouter.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-03T12:00:00.000Z");

// A small in-memory stand-in for the Firestore document store.
function fakeDocumentStore(documents = []) {
  const rows = new Map(documents.map((document) => [document.id, document]));
  const deleted = [];
  const queries = [];
  return {
    rows,
    deleted,
    queries,
    async queryEqual(_collection, field, value, limit, { startAfterId } = {}) {
      const all = [...rows.values()]
        .filter((document) => document.data?.[field] === value)
        .sort((left, right) => left.id.localeCompare(right.id));
      const start = startAfterId ? all.findIndex(({ id }) => id === startAfterId) + 1 : 0;
      return all.slice(start, start + limit);
    },
    async query(collection, { filters, limit }) {
      queries.push({ collection, filters, limit });
      const [{ field, value }] = filters;
      return [...rows.values()]
        .filter((document) => {
          const stored = document.data?.[field];
          return stored instanceof Date && stored.getTime() <= value.getTime();
        })
        .slice(0, limit);
    },
    async commitOperations(operations) {
      for (const operation of operations) {
        if (operation.type === "delete") {
          rows.delete(operation.id);
          deleted.push(operation.id);
        } else {
          rows.set(operation.id, { id: operation.id, data: operation.data });
        }
      }
    },
  };
}

function conversation(id, ownerId, extra = {}) {
  return {
    id,
    data: {
      ownerId,
      sessionId: "s1",
      role: "assistant",
      content: `reply ${id}`,
      createdAt: new Date(NOW - DAY).toISOString(),
      ...extra,
    },
  };
}

test("Gmail data is kept 30 days at most", () => {
  assert.equal(GMAIL_RETENTION_DAYS, 30);
  const fields = gmailRetentionFields(NOW);
  assert.equal(fields.gmailDerived, true);
  assert.ok(fields.gmailExpiresAt instanceof Date);
  assert.equal(fields.gmailExpiresAt.getTime() - NOW, 30 * DAY);
  assert.equal(GMAIL_RETENTION_MS, 30 * DAY);
});

test("a Gmail record expires after its date; other records never do", () => {
  const fresh = gmailRetentionFields(NOW);
  assert.equal(isExpiredGmailRecord(fresh, NOW + 29 * DAY), false);
  assert.equal(isExpiredGmailRecord(fresh, NOW + 30 * DAY), true);
  assert.equal(
    isExpiredGmailRecord({ gmailDerived: true, gmailExpiresAt: new Date(NOW - 1).toISOString() }, NOW),
    true,
    "a date read back from Firestore as text works too",
  );
  assert.equal(isExpiredGmailRecord({ gmailDerived: true }, NOW), true, "no date: it goes");
  assert.equal(isExpiredGmailRecord({ gmailDerived: true, gmailExpiresAt: "broken" }, NOW), true);
  assert.equal(isExpiredGmailRecord({ role: "assistant" }, NOW + 1000 * DAY), false);
  assert.equal(isExpiredGmailRecord(null, NOW), false);
});

test("a Gmail read marks only its own request", async () => {
  assert.equal(gmailDataReadThisTurn(), false, "outside a request nothing is marked");
  markGmailDataRead();
  assert.equal(gmailDataReadThisTurn(), false);
  const [withMail, withoutMail] = await Promise.all([
    runInGmailTurnScope(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      markGmailDataRead();
      await new Promise((resolve) => setTimeout(resolve, 5));
      return gmailDataReadThisTurn();
    }),
    runInGmailTurnScope(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      return gmailDataReadThisTurn();
    }),
  ]);
  assert.equal(withMail, true);
  assert.equal(withoutMail, false);
});

test("Firestore stores a Date as a timestamp, so a TTL policy can remove it", () => {
  const date = new Date(NOW);
  assert.deepEqual(encodeFirestoreValue(date), { timestampValue: "2026-12-03T12:00:00.000Z" });
  assert.equal(decodeFirestoreValue({ timestampValue: "2026-12-03T12:00:00.000Z" }), "2026-12-03T12:00:00.000Z");
  assert.deepEqual(encodeFirestoreValue({ when: date }), {
    mapValue: { fields: { when: { timestampValue: "2026-12-03T12:00:00.000Z" } } },
  });
});

test("expired Gmail replies are never returned and are deleted when met", async () => {
  const documents = fakeDocumentStore([
    conversation("a-plain", "owner-1"),
    conversation("b-gmail-fresh", "owner-1", gmailRetentionFields(NOW - 10 * DAY)),
    conversation("c-gmail-old", "owner-1", gmailRetentionFields(NOW - 31 * DAY)),
  ]);
  const store = createFirestoreMemoryStore({ documentStore: documents, now: () => NOW });
  const listed = await store.listConversationDocuments("owner-1");
  assert.deepEqual(listed.map(({ id }) => id).sort(), ["a-plain", "b-gmail-fresh"]);
  assert.deepEqual(documents.deleted, ["c-gmail-old"]);

  documents.rows.set("d-gmail-old", conversation("d-gmail-old", "owner-1", gmailRetentionFields(NOW - 40 * DAY)));
  const session = await store.listConversationSessionDocuments("owner-1", "s1");
  assert.ok(!session.some(({ id }) => id === "d-gmail-old"));
  documents.rows.set("e-gmail-old", conversation("e-gmail-old", "owner-1", gmailRetentionFields(NOW - 40 * DAY)));
  const all = await store.listAllConversationDocuments("owner-1");
  assert.ok(!all.some(({ id }) => id === "e-gmail-old"));
  assert.deepEqual(documents.deleted, ["c-gmail-old", "d-gmail-old", "e-gmail-old"]);
});

test("a failed delete still keeps expired Gmail data out of every answer", async () => {
  const documents = fakeDocumentStore([
    conversation("a-gmail-old", "owner-1", gmailRetentionFields(NOW - 31 * DAY)),
  ]);
  documents.commitOperations = async () => {
    throw new Error("Firestore down");
  };
  const store = createFirestoreMemoryStore({ documentStore: documents, now: () => NOW });
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    assert.deepEqual(await store.listConversationDocuments("owner-1"), []);
  } finally {
    console.warn = originalWarn;
  }
});

test("disconnecting deletes every Gmail reply of the person, on every page", async () => {
  const rows = [];
  for (let index = 0; index < 600; index += 1) {
    const id = `m${String(index).padStart(4, "0")}`;
    rows.push(conversation(id, "owner-1", index % 3 === 0 ? gmailRetentionFields(NOW) : {}));
  }
  rows.push(conversation("other-gmail", "owner-2", gmailRetentionFields(NOW)));
  const documents = fakeDocumentStore(rows);
  const store = createFirestoreMemoryStore({ documentStore: documents, now: () => NOW });
  const result = await store.deleteGmailConversationDocuments("owner-1");
  assert.equal(result.deleted, 200);
  const left = [...documents.rows.values()];
  assert.ok(!left.some((row) => row.data.ownerId === "owner-1" && row.data.gmailDerived));
  assert.equal(left.filter((row) => row.data.ownerId === "owner-1").length, 400, "other replies stay");
  assert.ok(documents.rows.has("other-gmail"), "another person's data is not touched");
});

test("the sweep removes anyone's Gmail data whose 30 days are over", async () => {
  const documents = fakeDocumentStore([
    conversation("old-1", "owner-1", gmailRetentionFields(NOW - 31 * DAY)),
    conversation("old-2", "owner-2", gmailRetentionFields(NOW - 30 * DAY)),
    conversation("fresh", "owner-1", gmailRetentionFields(NOW - DAY)),
    conversation("plain", "owner-1"),
  ]);
  const store = createFirestoreMemoryStore({ documentStore: documents, now: () => NOW });
  const result = await store.deleteExpiredGmailConversationDocuments(NOW);
  assert.equal(result.deleted, 2);
  assert.deepEqual([...documents.rows.keys()].sort(), ["fresh", "plain"]);
  assert.equal(documents.queries[0].filters[0].field, "gmailExpiresAt");
  assert.equal(documents.queries[0].filters[0].op, "LESS_THAN_OR_EQUAL");
  assert.ok(documents.queries[0].filters[0].value instanceof Date);
});

test("the sweep goes on round after round until no expired Gmail reply is left, with a bound per run", async () => {
  const rows = [];
  for (let index = 0; index < 450; index += 1) {
    rows.push(conversation(`old-${String(index).padStart(3, "0")}`, `owner-${index % 3}`, gmailRetentionFields(NOW - 31 * DAY)));
  }
  rows.push(conversation("fresh", "owner-1", gmailRetentionFields(NOW - DAY)));
  const documents = fakeDocumentStore(rows);
  const store = createFirestoreMemoryStore({ documentStore: documents, now: () => NOW });

  const bounded = await store.deleteExpiredGmailConversationDocuments(NOW, 200, 2);
  assert.deepEqual(bounded, { deleted: 400, complete: false }, "two rounds at most when asked");
  const rest = await store.deleteExpiredGmailConversationDocuments(NOW);
  assert.deepEqual(rest, { deleted: 50, complete: true });
  assert.deepEqual([...documents.rows.keys()], ["fresh"]);
});

test("the sweep runs at most once an hour and never makes the request wait for an error", async () => {
  let clock = NOW;
  const runs = [];
  const sweep = createGmailSweeper({
    sweep: async (now) => {
      runs.push(now);
      if (runs.length === 2) throw new Error("Firestore down");
    },
    now: () => clock,
    onError: () => {},
  });
  await sweep();
  await sweep();
  assert.equal(runs.length, 1);
  clock += 60 * 60 * 1000;
  await sweep();
  assert.equal(runs.length, 2, "a failing sweep is swallowed");
  clock += 60 * 60 * 1000;
  await sweep();
  assert.equal(runs.length, 3);
});

test("a reply made from Gmail is saved with its 30-day end; other replies are not", async () => {
  const committed = [];
  setFirestoreMemoryStoreForTests({
    async commitConversationDocuments(documents) {
      committed.push(...documents);
    },
  });
  try {
    await runInGmailTurnScope(async () => {
      await saveConversationTurn("s1", "покажи пощата ми", "Последни съобщения в Gmail: …", "owner-1");
    });
    await runInGmailTurnScope(async () => {
      markGmailDataRead();
      await saveConversationTurn("s1", "покажи пощата ми", "Последни съобщения в Gmail: …", "owner-1");
    });
  } finally {
    setFirestoreMemoryStoreForTests(null);
  }
  const [plainUser, plainReply, mailUser, mailReply] = committed;
  assert.equal(plainReply.data.gmailDerived, undefined);
  assert.equal(plainUser.data.gmailDerived, undefined);
  assert.equal(mailUser.data.gmailDerived, undefined, "the person's own words are not Gmail data");
  assert.equal(mailReply.data.gmailDerived, true);
  const savedAt = Date.parse(mailReply.data.createdAt);
  const days = (mailReply.data.gmailExpiresAt.getTime() - savedAt) / DAY;
  assert.ok(days > 29.99 && days <= 30, `kept ${days} days`);
});

test("deleteGmailDerivedData deletes for the given person only", async () => {
  const calls = [];
  setFirestoreMemoryStoreForTests({
    async deleteGmailConversationDocuments(ownerId) {
      calls.push(ownerId);
      return { deleted: 3 };
    },
  });
  try {
    assert.deepEqual(await deleteGmailDerivedData("owner-1"), { deleted: 3 });
    assert.deepEqual(await deleteGmailDerivedData(""), { deleted: 0 });
  } finally {
    setFirestoreMemoryStoreForTests(null);
  }
  assert.deepEqual(calls, ["owner-1"]);
});

function fakeResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(name, value) {
      this.headers[name] = value;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test("disconnect deletes the Gmail data first, then cuts the Google link", async () => {
  const order = [];
  const handler = createGoogleDisconnectHandler({
    deleteGmailData: async (ownerId) => order.push(`delete:${ownerId}`),
    disconnect: async (id, owner) => order.push(`disconnect:${id}:${owner.memoryOwnerId}`),
    currentSessionId: async () => "google-session-1",
  });
  const res = fakeResponse();
  await handler({ owner: { memoryOwnerId: "owner-1" } }, res);
  assert.deepEqual(order, ["delete:owner-1", "disconnect:google-session-1:owner-1"]);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { connected: false, gmailDataDeleted: true });
  assert.match(res.headers["Set-Cookie"], /synchron_google_session=;.*Max-Age=0/);
});

test("when the Gmail data cannot be deleted, the link is not cut and the person can try again", async () => {
  let disconnected = false;
  const handler = createGoogleDisconnectHandler({
    deleteGmailData: async () => {
      throw new Error("Firestore down");
    },
    disconnect: async () => {
      disconnected = true;
    },
    currentSessionId: async () => "google-session-1",
  });
  const res = fakeResponse();
  const originalError = console.error;
  const originalWarn = console.warn;
  console.error = () => {};
  console.warn = () => {};
  try {
    await handler({ owner: { memoryOwnerId: "owner-1" } }, res);
  } finally {
    console.error = originalError;
    console.warn = originalWarn;
  }
  assert.equal(disconnected, false);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "GMAIL_DATA_DELETE_FAILED");
  assert.equal(res.headers["Set-Cookie"], undefined, "the Google cookie stays");
});

test("a failed Google disconnect still reports the old error after the Gmail data is gone", async () => {
  const handler = createGoogleDisconnectHandler({
    deleteGmailData: async () => ({ deleted: 1 }),
    disconnect: async () => {
      throw new Error("Google down");
    },
    currentSessionId: async () => "google-session-1",
  });
  const res = fakeResponse();
  const originalError = console.error;
  const originalWarn = console.warn;
  console.error = () => {};
  console.warn = () => {};
  try {
    await handler({ owner: { memoryOwnerId: "owner-1" } }, res);
  } finally {
    console.error = originalError;
    console.warn = originalWarn;
  }
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "GOOGLE_DISCONNECT_FAILED");
});
