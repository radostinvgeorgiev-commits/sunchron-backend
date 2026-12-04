import assert from "node:assert/strict";
import test from "node:test";

import {
  createDurableConfirmation,
  denyConfirmation,
  markDurableConfirmationUsed,
  removeStaleConfirmations,
  resetConfirmationsForTests,
  setFirestoreConfirmationStoreForTests,
  validateDurableConfirmation,
} from "../src/services/confirmationService.js";
import {
  listAuditEvents,
  recordDurableAuditEvent,
  resetAuditFallbackForTests,
  setFirestoreAuditStoreForTests,
} from "../src/services/permissionService.js";
import { createFirestoreOperationalStore } from "../src/services/firestoreOperationalStore.js";

const ENV_NAMES = [
  "PERSISTENCE_BACKEND",
  "NODE_ENV",
  "GITHUB_SESSION_ENCRYPTION_KEY",
];
const ORIGINAL_ENV = Object.freeze(
  Object.fromEntries(ENV_NAMES.map((name) => [name, process.env[name]])),
);

function createOperationalStoreDouble() {
  const confirmations = new Map();
  const audits = new Map();
  return {
    async saveConfirmation(id, data) {
      confirmations.set(id, structuredClone(data));
    },
    async getConfirmation(id) {
      const data = confirmations.get(id);
      return data ? { id, data: structuredClone(data) } : null;
    },
    async deleteConfirmation(id) {
      return confirmations.delete(id);
    },
    async saveAuditEntry(id, data) {
      audits.set(id, structuredClone(data));
    },
    async listAuditEntries(limit) {
      return [...audits.values()]
        .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
        .slice(0, limit)
        .map((entry) => structuredClone(entry));
    },
    confirmations,
    audits,
  };
}

test.beforeEach(() => {
  process.env.PERSISTENCE_BACKEND = "firestore";
  process.env.NODE_ENV = "production";
  process.env.GITHUB_SESSION_ENCRYPTION_KEY = "g".repeat(48);
  resetConfirmationsForTests();
  resetAuditFallbackForTests();
});

test.after(() => {
  resetConfirmationsForTests();
  resetAuditFallbackForTests();
  for (const [name, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test("Firestore keeps confirmations encrypted, durable and one-time", async () => {
  const store = createOperationalStoreDouble();
  setFirestoreConfirmationStoreForTests(store);
  const created = await createDurableConfirmation({
    sessionId: "session-a",
    action: "memory.delete:profile",
    resource: { ownerId: "owner-a", fact: "точен факт" },
  });

  assert.equal(store.confirmations.size, 1);
  assert.doesNotMatch(
    JSON.stringify(store.confirmations.get(created.id)),
    /session-a|точен факт/u,
  );

  resetConfirmationsForTests();
  setFirestoreConfirmationStoreForTests(store);
  const loaded = await validateDurableConfirmation(created.id, "session-a");
  assert.equal(loaded.id, created.id);
  await markDurableConfirmationUsed(created.id);
  assert.equal(store.confirmations.size, 0);

  resetConfirmationsForTests();
  setFirestoreConfirmationStoreForTests(store);
  await assert.rejects(
    () => validateDurableConfirmation(created.id, "session-a"),
    (error) => error.code === "CONFIRMATION_NOT_FOUND",
  );
});

test("pending actions never used are removed 15 minutes later, at most every 10 minutes", async (t) => {
  const store = createOperationalStoreDouble();
  const cleanups = [];
  store.removeStaleConfirmations = async (before) => {
    cleanups.push(before);
    return 0;
  };
  setFirestoreConfirmationStoreForTests(store);
  const start = Date.parse("2026-12-03T10:00:00.000Z");
  let now = start;
  t.mock.method(Date, "now", () => now);

  await createDurableConfirmation({
    sessionId: "session-a",
    action: "memory.delete:profile",
    resource: { ownerId: "owner-a", fact: "първи" },
  });
  now += 5 * 60 * 1000;
  await createDurableConfirmation({
    sessionId: "session-a",
    action: "memory.delete:profile",
    resource: { ownerId: "owner-a", fact: "втори" },
  });
  assert.deepEqual(cleanups, ["2026-12-03T09:45:00.000Z"]);

  now = start + 11 * 60 * 1000;
  store.removeStaleConfirmations = async () => {
    throw new Error("store down");
  };
  const quiet = t.mock.method(console, "error", () => {});
  const third = await createDurableConfirmation({
    sessionId: "session-a",
    action: "memory.delete:profile",
    resource: { ownerId: "owner-a", fact: "трети" },
  });
  assert.equal(quiet.mock.callCount(), 1);
  assert.ok(store.confirmations.has(third.id), "a failed cleanup keeps the new action");
});

test("a cancelled or expired pending action loses its stored copy at once", async (t) => {
  const store = createOperationalStoreDouble();
  setFirestoreConfirmationStoreForTests(store);
  let now = Date.parse("2026-12-03T10:00:00.000Z");
  t.mock.method(Date, "now", () => now);
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  const cancelled = await createDurableConfirmation({
    sessionId: "session-a",
    action: "memory.delete:profile",
    resource: { ownerId: "owner-a", fact: "отказано" },
  });
  assert.ok(store.confirmations.has(cancelled.id));
  denyConfirmation(cancelled.id, "session-a");
  await settle();
  assert.equal(store.confirmations.has(cancelled.id), false);

  const expired = await createDurableConfirmation({
    sessionId: "session-a",
    action: "memory.delete:profile",
    resource: { ownerId: "owner-a", fact: "изтекло" },
  });
  const kept = await createDurableConfirmation({
    sessionId: "session-a",
    action: "memory.delete:profile",
    resource: { ownerId: "owner-a", fact: "още важи" },
  });
  now += 11 * 60 * 1000;
  await assert.rejects(validateDurableConfirmation(expired.id, "session-a"), {
    code: "CONFIRMATION_EXPIRED",
  });
  await settle();
  assert.equal(store.confirmations.has(expired.id), false);
  assert.ok(store.confirmations.has(kept.id), "only the action found expired goes");
});

test("the cleanup at start and on the timer clears an old backlog in batches and never throws", async (t) => {
  const store = createOperationalStoreDouble();
  const batches = [];
  let left = 120;
  store.removeStaleConfirmations = async (before, limit) => {
    batches.push([before, limit]);
    const count = Math.min(limit, left);
    left -= count;
    return count;
  };
  setFirestoreConfirmationStoreForTests(store);
  t.mock.method(Date, "now", () => Date.parse("2026-12-03T10:00:00.000Z"));

  assert.equal(await removeStaleConfirmations(), 120);
  assert.deepEqual(batches, [
    ["2026-12-03T09:45:00.000Z", 50],
    ["2026-12-03T09:45:00.000Z", 50],
    ["2026-12-03T09:45:00.000Z", 50],
  ]);
  // The start and the timer do not wait for the 10 minutes between saves.
  assert.equal(await removeStaleConfirmations(), 0);
  assert.equal(batches.length, 4);

  // A backlog bigger than one cleanup stops at 20 batches; the rest goes next time.
  left = Number.POSITIVE_INFINITY;
  batches.length = 0;
  assert.equal(await removeStaleConfirmations(), 1000);
  assert.equal(batches.length, 20);

  store.removeStaleConfirmations = async () => {
    throw new Error("store down");
  };
  const quiet = t.mock.method(console, "error", () => {});
  assert.equal(await removeStaleConfirmations(), 0);
  assert.equal(quiet.mock.callCount(), 1);
});

test("the stale cleanup reads only the saved time and removes what it finds", async () => {
  const calls = [];
  const operational = createFirestoreOperationalStore({
    documentStore: {
      async query(collection, options) {
        calls.push(["query", collection, options]);
        return [{ id: "old-1" }, { id: "old-2" }];
      },
      async delete(collection, id) {
        calls.push(["delete", collection, id]);
      },
    },
  });
  assert.equal(await operational.removeStaleConfirmations("2026-12-03T09:00:00.000Z"), 2);
  assert.deepEqual(calls, [
    [
      "query",
      "synchron-confirmations-v1",
      {
        filters: [{ field: "updatedAt", op: "LESS_THAN", value: "2026-12-03T09:00:00.000Z" }],
        limit: 50,
      },
    ],
    ["delete", "synchron-confirmations-v1", "old-1"],
    ["delete", "synchron-confirmations-v1", "old-2"],
  ]);
});

test("Firestore stores the durable audit without raw confirmation ids", async () => {
  const store = createOperationalStoreDouble();
  setFirestoreAuditStoreForTests(store);
  const confirmationId = "private-confirmation-id";
  const saved = await recordDurableAuditEvent({
    action: "memory.delete",
    capability: "memory.delete",
    outcome: "succeeded",
    ownerId: "owner-a",
    confirmationId,
  });

  const events = await listAuditEvents(10);
  assert.equal(events.length, 1);
  assert.equal(events[0].id, saved.id);
  assert.equal(events[0].confirmationRef.length, 64);
  assert.doesNotMatch(JSON.stringify(events), /private-confirmation-id/u);
});

test("Firestore audit read falls back when the composite index is missing", async () => {
  const calls = [];
  const documentStore = {
    async queryEqual(collection, field, value, limit, options) {
      calls.push({ collection, field, value, limit, options });
      const error = new Error("missing index");
      error.code = "FIRESTORE_UNAVAILABLE";
      error.upstreamErrorStatus = "FAILED_PRECONDITION";
      throw error;
    },
    async query(collection, options) {
      calls.push({ collection, options });
      // Newest first, as the single-field index on timestamp returns them;
      // another partition in the same collection is left out.
      return [
        {
          id: "newer",
          data: {
            id: "newer",
            firestorePartition: "synchron-audit",
            timestamp: "2026-08-23T11:00:00.000Z",
            outcome: "failed",
          },
        },
        {
          id: "elsewhere",
          data: {
            id: "elsewhere",
            firestorePartition: "other",
            timestamp: "2026-08-23T10:30:00.000Z",
            outcome: "succeeded",
          },
        },
        {
          id: "older",
          data: {
            id: "older",
            firestorePartition: "synchron-audit",
            timestamp: "2026-08-23T10:00:00.000Z",
            outcome: "succeeded",
          },
        },
      ];
    },
  };
  const store = createFirestoreOperationalStore({
    env: {
      GOOGLE_CLOUD_PROJECT: "synchron-project",
      FIRESTORE_DATABASE_ID: "(default)",
      FIRESTORE_AUDIT_COLLECTION: "synchron-action-audit-v1",
    },
    documentStore,
  });

  assert.deepEqual(await store.listAuditEntries(1), [
    {
      id: "newer",
      timestamp: "2026-08-23T11:00:00.000Z",
      outcome: "failed",
    },
  ]);
  assert.deepEqual(
    (await store.listAuditEntries(5)).map(({ id }) => id),
    ["newer", "older"],
  );
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[0].options.orderBy, {
    field: "timestamp",
    direction: "DESCENDING",
  });
  // The fallback still reads newest first, with the single-field index.
  assert.equal(calls[1].options.limit, 1_000);
  assert.deepEqual(calls[1].options.filters, [
    { field: "timestamp", op: "GREATER_THAN", value: "" },
  ]);
  assert.deepEqual(calls[1].options.orderBy, {
    field: "timestamp",
    direction: "DESCENDING",
  });
});

test("Firestore audit read supports owner-scoped lookup", async () => {
  const calls = [];
  const documentStore = {
    async queryEqual(collection, field, value, limit, options) {
      calls.push({ collection, field, value, limit, options });
      if (field === "ownerId") {
        return [
          {
            id: "owner-entry",
            data: {
              id: "owner-entry",
              firestorePartition: "synchron-audit",
              ownerId: "owner-a",
              timestamp: "2026-08-23T11:00:00.000Z",
              outcome: "succeeded",
            },
          },
        ];
      }
      if (field === "sessionId") {
        return [
          {
            id: "owner-from-session",
            data: {
              id: "owner-from-session",
              firestorePartition: "synchron-audit",
              sessionId: "owner-a",
              timestamp: "2026-08-23T10:30:00.000Z",
              outcome: "succeeded",
            },
          },
        ];
      }
      return [
        {
          id: "other-entry",
          data: {
            id: "other-entry",
            firestorePartition: "synchron-audit",
            ownerId: "owner-b",
            timestamp: "2026-08-23T10:00:00.000Z",
            outcome: "failed",
          },
        },
      ];
    },
  };
  const store = createFirestoreOperationalStore({
    env: {
      GOOGLE_CLOUD_PROJECT: "synchron-project",
      FIRESTORE_DATABASE_ID: "(default)",
      FIRESTORE_AUDIT_COLLECTION: "synchron-action-audit-v1",
    },
    documentStore,
  });

  const entries = await store.listAuditEntries(5, "owner-a");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].field, "ownerId");
  assert.equal(calls[0].value, "owner-a");
  assert.equal(calls[1].field, "sessionId");
  assert.equal(calls[1].value, "owner-a");
  assert.deepEqual(entries.map(({ id }) => id), [
    "owner-entry",
    "owner-from-session",
  ]);
});
