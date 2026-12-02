import assert from "node:assert/strict";
import test from "node:test";

import {
  createProspectiveReminderService,
  isProspectiveReminderRequest,
  parseProspectiveReminderText,
  PROSPECTIVE_REMINDERS_COLLECTION,
} from "../src/services/prospectiveReminderService.js";

function fakeStore() {
  const rows = new Map();
  let version = 0;
  return {
    rows,
    async get(collection, id, options = {}) {
      const current = rows.get(`${collection}/${id}`);
      if (!current) return null;
      return {
        id,
        data: structuredClone(current.data),
        ...(options.includeMetadata ? { updateTime: current.updateTime } : {}),
      };
    },
    async set(collection, id, data, options = {}) {
      const key = `${collection}/${id}`;
      const existing = rows.get(key);
      if (options.createOnly && existing) {
        throw Object.assign(new Error("exists"), { code: "ALREADY_EXISTS" });
      }
      if (options.updateTime && existing?.updateTime !== options.updateTime) {
        throw Object.assign(new Error("stale"), {
          code: "FAILED_PRECONDITION",
        });
      }
      rows.set(key, {
        data: structuredClone(data),
        updateTime: String(++version),
      });
    },
    async queryEqual(collection, field, value) {
      return [...rows.entries()]
        .filter(
          ([key, row]) =>
            key.startsWith(`${collection}/`) && row.data[field] === value,
        )
        .map(([key, row]) => ({
          id: key.split("/").at(-1),
          data: structuredClone(row.data),
        }));
    },
  };
}

test("reminders persist, deduplicate by idempotency key and isolate accounts", async () => {
  const store = fakeStore();
  const options = {
    store,
    now: () => "2026-08-21T10:00:00.000Z",
  };
  const service = createProspectiveReminderService(options);
  const details = {
    title: "Провери отчета",
    dueAt: "2026-08-22T06:00:00.000Z",
    idempotencyKey: "galaxy-report-check-2026-08",
  };
  const created = await service.create("owner-one", details);
  const repeated = await service.create("owner-one", details);
  assert.equal(created.id, repeated.id);
  assert.equal(created.status, "scheduled");
  assert.equal(created.dueAt, details.dueAt);

  const otherAccount = await service.create("owner-two", details);
  assert.notEqual(otherAccount.id, created.id);
  assert.deepEqual(
    (await service.list("owner-two")).map(({ id }) => id),
    [otherAccount.id],
  );
  await assert.rejects(
    () => service.markDelivered("owner-two", created.id),
    (error) => error.code === "REMINDER_NOT_FOUND" && error.status === 404,
  );

  const restartedService = createProspectiveReminderService({
    ...options,
    now: () => "2026-08-22T06:00:00.000Z",
  });
  const restored = await restartedService.list("owner-one");
  assert.equal(restored.length, 1);
  assert.equal(restored[0].idempotencyKey.length, 64);
  const delivered = await restartedService.markDelivered(
    "owner-one",
    created.id,
  );
  assert.equal(delivered.status, "delivered");
  assert.equal(
    (await restartedService.markDelivered("owner-one", created.id)).deliveredAt,
    delivered.deliveredAt,
  );
  assert.equal(
    store.rows.get(`${PROSPECTIVE_REMINDERS_COLLECTION}/${created.id}`).data
      .status,
    "delivered",
  );
});

test("a reminder idempotency key cannot be reused with different details", async () => {
  const service = createProspectiveReminderService({ store: fakeStore() });
  await service.create("owner", {
    title: "Едно",
    dueAt: "2026-08-22T06:00:00.000Z",
    idempotencyKey: "same-key",
  });

  await assert.rejects(
    () =>
      service.create("owner", {
        title: "Друго",
        dueAt: "2026-08-22T06:00:00.000Z",
        idempotencyKey: "same-key",
      }),
    (error) =>
      error.code === "REMINDER_IDEMPOTENCY_CONFLICT" && error.status === 409,
  );
});

test("Bulgarian reminder phrases resolve tomorrow's local time to a durable timestamp", () => {
  const parsed = parseProspectiveReminderText(
    "Утре в 9 ми напомни да проверя отчета на Галакси.",
    { now: "2026-08-21T10:00:00.000Z" },
  );
  assert.deepEqual(parsed, {
    title: "проверя отчета на Галакси",
    dueAt: "2026-08-22T06:00:00.000Z",
  });
  assert.equal(parseProspectiveReminderText("Сравни двата отчета."), null);
  assert.equal(
    isProspectiveReminderRequest(
      "Запомни: утре съм на зъболекар в 10 напомни ми довечера",
    ),
    false,
  );
  assert.throws(
    () => parseProspectiveReminderText("Напомни ми да проверя отчета."),
    (error) => error.code === "REMINDER_TIME_REQUIRED",
  );
});
