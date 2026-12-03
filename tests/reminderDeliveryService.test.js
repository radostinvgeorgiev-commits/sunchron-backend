import test from "node:test";
import assert from "node:assert/strict";

import { createProspectiveReminderService } from "../src/services/prospectiveReminderService.js";
import { createReminderDeliveryService } from "../src/services/reminderDeliveryService.js";

function createMemoryStore() {
  const collections = new Map();
  const bucket = (name) => {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name);
  };
  return {
    async get(collection, id) {
      const data = bucket(collection).get(id);
      return data ? { id, data: structuredClone(data) } : null;
    },
    async set(collection, id, data) {
      bucket(collection).set(id, structuredClone(data));
    },
    async queryEqual(collection, field, value) {
      const out = [];
      for (const [id, data] of bucket(collection).entries()) {
        if (data?.[field] === value) out.push({ id, data: structuredClone(data) });
      }
      return out;
    },
  };
}

test("deliverDueReminders skips future reminders and delivers only due ones idempotently", async () => {
  const store = createMemoryStore();
  const now = () => "2026-12-03T10:00:00.000Z";
  const reminderService = createProspectiveReminderService({ store, now });

  await reminderService.create("owner-1", {
    title: "Обади се на счетоводителя",
    dueAt: "2026-12-03T09:30:00.000Z",
    idempotencyKey: "k-due",
  });
  await reminderService.create("owner-1", {
    title: "Среща утре",
    dueAt: "2026-12-04T09:00:00.000Z",
    idempotencyKey: "k-future",
  });

  const pushed = [];
  const delivery = createReminderDeliveryService({
    reminderService,
    now,
    sendPush: async (sub, payload) => {
      pushed.push({ sub, payload });
    },
  });

  const first = await delivery.deliverDueReminders("owner-1", {
    pushSubscription: { endpoint: "https://push.example/1" },
  });
  assert.equal(first.checked, 2);
  assert.equal(first.due, 1);
  assert.equal(first.delivered, 1);
  assert.equal(first.failed, 0);
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].payload.body, "Обади се на счетоводителя");

  const second = await delivery.deliverDueReminders("owner-1", {
    pushSubscription: { endpoint: "https://push.example/1" },
  });
  assert.equal(second.due, 0);
  assert.equal(second.delivered, 0);
});

test("deliverDueReminders falls back to email when push fails and stays fail-closed if all channels fail", async () => {
  const store = createMemoryStore();
  const now = () => "2026-12-03T10:00:00.000Z";
  const reminderService = createProspectiveReminderService({ store, now });

  await reminderService.create("owner-2", {
    title: "Спри пробния Workspace",
    dueAt: "2026-12-03T09:00:00.000Z",
    idempotencyKey: "k-fallback",
  });

  const sentEmails = [];
  const deliveryWithFallback = createReminderDeliveryService({
    reminderService,
    now,
    sendPush: async () => {
      throw new Error("PUSH_ENDPOINT_GONE");
    },
    sendEmail: async (mail) => {
      sentEmails.push(mail);
    },
  });

  const res = await deliveryWithFallback.deliverDueReminders("owner-2", {
    pushSubscription: { endpoint: "https://push.example/dead" },
    recipientEmail: "test@example.com",
  });
  assert.equal(res.delivered, 1);
  assert.equal(res.results[0].channel, "email");
  assert.equal(sentEmails.length, 1);
  assert.match(sentEmails[0].subject, /Спри пробния Workspace/);

  await reminderService.create("owner-2", {
    title: "Неуспешна доставка",
    dueAt: "2026-12-03T09:15:00.000Z",
    idempotencyKey: "k-fail",
  });
  const failingDelivery = createReminderDeliveryService({
    reminderService,
    now,
    sendEmail: async () => {
      throw new Error("SMTP_DOWN");
    },
  });
  const failRes = await failingDelivery.deliverDueReminders("owner-2", {
    recipientEmail: "test@example.com",
  });
  assert.equal(failRes.delivered, 0);
  assert.equal(failRes.failed, 1);
  const stillScheduled = await reminderService.list("owner-2", {
    includeCompleted: false,
  });
  assert.equal(stillScheduled.length, 1);
  assert.equal(stillScheduled[0].title, "Неуспешна доставка");
});

test("deliverDueReminders supports dryRun without mutating reminder state", async () => {
  const store = createMemoryStore();
  const now = () => "2026-12-03T10:00:00.000Z";
  const reminderService = createProspectiveReminderService({ store, now });

  await reminderService.create("owner-3", {
    title: "Преглед на PR",
    dueAt: "2026-12-03T09:50:00.000Z",
    idempotencyKey: "k-dry",
  });

  let called = false;
  const delivery = createReminderDeliveryService({
    reminderService,
    now,
    sendEmail: async () => {
      called = true;
    },
  });
  const res = await delivery.deliverDueReminders("owner-3", {
    recipientEmail: "test@example.com",
    dryRun: true,
  });
  assert.equal(called, false);
  assert.equal(res.due, 1);
  assert.equal(res.delivered, 0);
  assert.equal(res.skipped, 1);
  assert.equal(res.results[0].status, "dry_run");
});
