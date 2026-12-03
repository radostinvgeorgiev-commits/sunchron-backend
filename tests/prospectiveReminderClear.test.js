import assert from "node:assert/strict";
import test from "node:test";

import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import {
  createProspectiveReminderService,
  PROSPECTIVE_REMINDERS_COLLECTION,
} from "../src/services/prospectiveReminderService.js";

const NOW = "2026-08-22T07:00:00.000Z";

// The real local store (it refuses a commit over 500 writes and returns at
// most 1000 documents a query), recording every query and commit size.
function recordingStore() {
  const store = createLocalDocumentStore();
  const queries = [];
  const commits = [];
  return {
    store: {
      ...store,
      query(collection, options) {
        queries.push(options);
        return store.query(collection, options);
      },
      commitOperations(operations) {
        commits.push(operations.length);
        return store.commitOperations(operations);
      },
    },
    queries,
    commits,
  };
}

function reminderAt(index) {
  return {
    title: `Напомняне ${index}`,
    dueAt: new Date(Date.UTC(2026, 8, 1) + index * 60_000).toISOString(),
    idempotencyKey: `key-${index}`,
  };
}

test("clear removes every reminder of one person, delivered or not, and keeps the others", async () => {
  const { store } = recordingStore();
  const service = createProspectiveReminderService({ store, now: () => NOW });
  const later = await service.create("owner-one", {
    title: "Плати сметката",
    dueAt: "2026-08-25T09:00:00.000Z",
    idempotencyKey: "bill",
  });
  const done = await service.create("owner-one", {
    title: "Провери отчета",
    dueAt: "2026-08-22T06:00:00.000Z",
    idempotencyKey: "report",
  });
  const soon = await service.create("owner-one", {
    title: "Обади се на Мария",
    dueAt: "2026-08-22T06:30:00.000Z",
    idempotencyKey: "call",
  });
  await service.markDelivered("owner-one", done.id);
  // The second person uses the same key for a reminder of their own.
  const otherDone = await service.create("owner-two", {
    title: "Провери отчета",
    dueAt: "2026-08-22T06:00:00.000Z",
    idempotencyKey: "report",
  });
  await service.create("owner-two", {
    title: "Купи хляб",
    dueAt: "2026-08-23T08:00:00.000Z",
    idempotencyKey: "bread",
  });
  await service.markDelivered("owner-two", otherDone.id);

  // The download holds every reminder, the delivered one too, in time order.
  const exported = await service.exportAll("owner-one");
  assert.deepEqual(exported, [
    {
      id: done.id,
      title: "Провери отчета",
      dueAt: "2026-08-22T06:00:00.000Z",
      status: "delivered",
      createdAt: NOW,
      updatedAt: NOW,
      deliveredAt: NOW,
    },
    {
      id: soon.id,
      title: "Обади се на Мария",
      dueAt: "2026-08-22T06:30:00.000Z",
      status: "scheduled",
      createdAt: NOW,
      updatedAt: NOW,
      deliveredAt: null,
    },
    {
      id: later.id,
      title: "Плати сметката",
      dueAt: "2026-08-25T09:00:00.000Z",
      status: "scheduled",
      createdAt: NOW,
      updatedAt: NOW,
      deliveredAt: null,
    },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(exported)), exported);
  const otherBefore = await service.list("owner-two");
  assert.equal(otherBefore.length, 2);

  assert.equal(await service.clear("owner-one"), 3);
  assert.deepEqual(await service.list("owner-one"), []);
  assert.deepEqual(await service.exportAll("owner-one"), []);
  for (const { id } of [done, soon, later]) {
    assert.equal(await store.get(PROSPECTIVE_REMINDERS_COLLECTION, id), null);
  }
  // The second person's reminders stay, the delivered one too.
  assert.deepEqual(await service.list("owner-two"), otherBefore);
  assert.deepEqual(
    (await service.exportAll("owner-two")).map(({ status }) => status),
    ["delivered", "scheduled"],
  );
  assert.equal(await service.clear("owner-one"), 0);
});

test("clear and export page through more reminders than one query returns", async () => {
  const { store, queries, commits } = recordingStore();
  const service = createProspectiveReminderService({ store, now: () => NOW });
  const first = await service.create("owner-one", reminderAt(0));
  for (let index = 1; index < 1001; index += 1) {
    await service.create("owner-one", reminderAt(index));
  }
  for (let index = 0; index < 500; index += 1) {
    await service.create("owner-two", reminderAt(index));
  }
  const ownKey = (await store.get(PROSPECTIVE_REMINDERS_COLLECTION, first.id))
    .data.ownerHash;

  const exported = await service.exportAll("owner-one");
  assert.equal(exported.length, 1001);
  assert.equal(new Set(exported.map(({ id }) => id)).size, 1001);
  assert.deepEqual(
    exported.map(({ title }) => title),
    Array.from({ length: 1001 }, (_, index) => `Напомняне ${index}`),
  );

  queries.length = 0;
  assert.equal(await service.clear("owner-one"), 1001);
  assert.deepEqual(commits, [500, 500, 1]);
  // Every query asked only for this person's key, exactly as it is stored.
  assert.equal(queries.length, 3);
  for (const options of queries) {
    assert.deepEqual(options.filters, [{ field: "ownerHash", value: ownKey }]);
  }
  assert.deepEqual(await service.exportAll("owner-one"), []);
  assert.equal((await service.exportAll("owner-two")).length, 500);

  // An exact page ends on an empty query, with no empty commit.
  commits.length = 0;
  assert.equal(await service.clear("owner-two"), 500);
  assert.deepEqual(commits, [500]);
  assert.deepEqual(await service.list("owner-two"), []);
});

test("clear and export need a profile, so they never reach anyone's reminders", async () => {
  const { store, queries, commits } = recordingStore();
  const service = createProspectiveReminderService({ store, now: () => NOW });
  await service.create("owner-one", reminderAt(1));
  for (const ownerId of ["", "   ", undefined]) {
    await assert.rejects(
      () => service.clear(ownerId),
      (error) =>
        error.code === "REMINDER_OWNER_REQUIRED" && error.status === 401,
    );
    await assert.rejects(
      () => service.exportAll(ownerId),
      (error) => error.code === "REMINDER_OWNER_REQUIRED",
    );
  }
  assert.equal(queries.length, 0);
  assert.equal(commits.length, 0);
  assert.equal((await service.list("owner-one")).length, 1);
});
