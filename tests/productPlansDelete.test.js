import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import {
  ACCOUNT_COLLECTION,
  createProductPlansService,
  deletePlanData,
  exportPlanData,
  getProductPlansService,
  productAccountId,
} from "../src/services/productPlansService.js";

// The module functions use the runtime service, here on the in-process store.
process.env.NODE_ENV = "test";
process.env.PERSISTENCE_BACKEND = "local";
process.env.MEMORY_BACKEND = "local";

const LEDGER = "synchron-product-events-v1";
const DAY = 86_400_000;
const alice = { id: "uid-alice", role: "member", memoryOwnerId: "identity-platform:alice" };
const bob = { id: "uid-bob", role: "member", memoryOwnerId: "identity-platform:bob" };
// Starts like Alice's owner id: the hashed account ids share nothing.
const alicia = { id: "uid-alicia", role: "member", memoryOwnerId: "identity-platform:alice2" };
const firstCounterDay = Date.UTC(2026, 10, 26, 10);
const laterDay = Date.UTC(2026, 10, 30, 12);
const today = Date.UTC(2026, 11, 3, 9);
// A request a moment after midnight writes tomorrow's counter.
const tomorrow = Date.UTC(2026, 11, 4, 0, 0, 1);

// The local store keeps the Firestore contract; this wrapper records every
// query and commit, and every key written, for the checks below.
function recordingStore() {
  const local = createLocalDocumentStore();
  const keys = new Set();
  const queries = [];
  const commits = [];
  let reads = 0;
  return {
    keys,
    queries,
    commits,
    reads: () => reads,
    get(collection, id, options) {
      reads += 1;
      return local.get(collection, id, options);
    },
    query(collection, options = {}) {
      queries.push({ collection, ...structuredClone(options) });
      return local.query(collection, options);
    },
    queryEqual(collection, field, value, limit, options = {}) {
      return this.query(collection, { filters: [{ field, value }], limit, ...options });
    },
    async commitOperations(operations) {
      commits.push(operations.length);
      const result = await local.commitOperations(operations);
      for (const operation of operations)
        if (operation.type === "set") keys.add(`${operation.collection}/${operation.id}`);
      return result;
    },
    async snapshot() {
      const rows = {};
      for (const key of [...keys].sort()) {
        const [collection, id] = key.split("/");
        const row = await local.get(collection, id);
        if (row) rows[key] = row.data;
      }
      return rows;
    },
  };
}

function paidSession(person, name) {
  return {
    id: `cs_live_${name}`,
    mode: "payment",
    payment_status: "paid",
    currency: "eur",
    amount_total: 299,
    metadata: { account: productAccountId(person), plan: "personal" },
  };
}

// Real use through the service on four days: units, a refund, a payment,
// free chat turns and memory checks.
async function useTheSite(store, person, name) {
  const at = (time) => createProductPlansService({ store, now: () => time });
  await at(firstCounterDay).useFreeChat(person);
  await at(firstCounterDay).useFreeChat(person);
  await at(firstCounterDay).reserve(person, 3, { provider: "claude", model: "claude-haiku-5-5" });
  await at(laterDay).useMemoryCheck(person);
  await at(laterDay).useFreeChat(person);
  await at(laterDay).reserve(person, 2, { provider: "openai", model: "gpt-5-mini" });
  await at(laterDay).fulfill(paidSession(person, name));
  const video = await at(today).reserve(person, 100, { provider: "gemini", model: "veo" });
  assert.equal(await at(today).refund(person, video), true);
  await at(today).useFreeChat(person);
  await at(tomorrow).useMemoryCheck(person);
}

function assertIndexSafeQueries(store, accountId) {
  assert.ok(store.queries.length > 0);
  for (const query of store.queries) {
    assert.equal(query.collection, LEDGER);
    assert.equal(query.filters.length, 1, "one filter only");
    assert.equal(query.filters[0].field, "account");
    assert.equal(query.filters[0].op || "EQUAL", "EQUAL");
    assert.equal(query.filters[0].value, accountId, "the exact account id");
    assert.deepEqual(query.orderBy, { field: "__name__", direction: "ASCENDING" });
    assert.ok(query.limit >= 1 && query.limit <= 1000);
  }
  for (const size of store.commits) assert.ok(size >= 1 && size <= 500, `commit of ${size}`);
}

test("deleting one person's plan data removes only theirs and keeps receipts and site totals", async () => {
  const store = recordingStore();
  await useTheSite(store, alice, "alice");
  await useTheSite(store, bob, "bob");
  await useTheSite(store, alicia, "alicia");
  const aliceId = productAccountId(alice);
  const before = await store.snapshot();
  const alicesData = Object.entries(before)
    .filter(
      ([key, data]) =>
        key === `${ACCOUNT_COLLECTION}/${aliceId}` ||
        (key.startsWith(`${LEDGER}/ai_`) && data.account === aliceId) ||
        key.endsWith(`-${aliceId}`),
    )
    .map(([key]) => key);
  // One plan, three usage records, five daily counters.
  assert.equal(alicesData.length, 9);
  for (const siteTotal of [
    "public-2026-11",
    "public-2026-12",
    "free-2026-11-26-all",
    "check-2026-11-30-all",
    "free-2026-12-03-all",
    "check-2026-12-04-all",
  ])
    assert.ok(before[`${LEDGER}/${siteTotal}`], siteTotal);

  store.queries.length = 0;
  store.commits.length = 0;
  const service = createProductPlansService({ store, now: () => today });
  assert.deepEqual(await service.deletePlanData(alice), {
    account: 1,
    reservations: 3,
    counters: 5,
    receiptsKept: 1,
  });
  assertIndexSafeQueries(store, aliceId);

  const after = await store.snapshot();
  for (const [key, data] of Object.entries(before)) {
    if (alicesData.includes(key)) assert.equal(after[key], undefined, `${key} is deleted`);
    else assert.deepEqual(after[key], data, `${key} is unchanged`);
  }
  // The receipt stays as it was, for accounting.
  assert.deepEqual(after[`${LEDGER}/cs_live_alice`], {
    account: aliceId,
    plan: "personal",
    amountCents: 299,
    credits: 300,
    createdAt: laterDay,
  });

  // A second run finds nothing more and does not fail.
  assert.deepEqual(await service.deletePlanData(alice), {
    account: 0,
    reservations: 0,
    counters: 0,
    receiptsKept: 1,
  });
  // Charging works as before: a new start with the free allocation.
  await service.reserve(alice, 1);
  assert.equal((await service.usage(alice)).remaining, 99);
  assert.equal((await service.usage(bob)).remaining, 395);
});

// More receipts than one page: they are never deleted, so only a moving
// cursor gets past them (the timeout turns a stuck loop into a failure).
test("deletion pages through more usage records than one query or one commit holds", { timeout: 20_000 }, async () => {
  const store = recordingStore();
  const aliceId = productAccountId(alice);
  const bobId = productAccountId(bob);
  const receiptIds = Array.from({ length: 600 }, (_, i) => `cs_live_seed${String(i).padStart(3, "0")}`);
  const seed = [
    ...Array.from({ length: 1203 }, (_, i) => ({ id: `ai_${randomUUID()}`, account: aliceId, credits: 1, createdAt: today + i })),
    ...receiptIds.map((id) => ({ id, account: aliceId, plan: "personal", amountCents: 299, credits: 300, createdAt: today })),
    ...Array.from({ length: 600 }, (_, i) => ({ id: `ai_${randomUUID()}`, account: bobId, credits: 1, createdAt: today + i })),
  ];
  for (let start = 0; start < seed.length; start += 500)
    await store.commitOperations(
      seed.slice(start, start + 500).map(({ id, ...data }) => ({ type: "set", collection: LEDGER, id, data })),
    );
  await store.commitOperations([
    { type: "set", collection: ACCOUNT_COLLECTION, id: aliceId, data: { plan: "free", remaining: 3, expiresAt: today + DAY, createdAt: today } },
    { type: "set", collection: ACCOUNT_COLLECTION, id: bobId, data: { plan: "free", remaining: 7, expiresAt: today + DAY, createdAt: today } },
  ]);
  store.queries.length = 0;
  store.commits.length = 0;

  const service = createProductPlansService({ store, now: () => today });
  assert.deepEqual(await service.deletePlanData(alice), {
    account: 1,
    reservations: 1203,
    counters: 0,
    receiptsKept: 600,
  });
  assertIndexSafeQueries(store, aliceId);
  assert.equal(store.queries.length, 4, "pages of 500, 500, 500 and 303");

  const left = await store.query(LEDGER, { filters: [{ field: "account", value: aliceId }], limit: 1000 });
  assert.deepEqual(left.map((entry) => entry.id).sort(), receiptIds);
  const bobs = await store.query(LEDGER, { filters: [{ field: "account", value: bobId }], limit: 1000 });
  assert.equal(bobs.length, 600);
  assert.equal(await store.get(ACCOUNT_COLLECTION, aliceId), null);
  assert.equal((await store.get(ACCOUNT_COLLECTION, bobId)).data.remaining, 7);
});

test("daily counters from the first counter day on are found by exact id, also without a plan", async () => {
  const store = recordingStore();
  // Carol only ever talked for free: no plan, no usage records.
  const carol = { id: "uid-carol", role: "member", memoryOwnerId: "identity-platform:carol" };
  const muchLater = Date.UTC(2027, 11, 31, 23, 59);
  await createProductPlansService({ store, now: () => firstCounterDay }).useFreeChat(carol);
  await createProductPlansService({ store, now: () => muchLater }).useMemoryCheck(carol);
  await createProductPlansService({ store, now: () => muchLater }).useFreeChat(bob);
  const before = await store.snapshot();
  const readsBefore = store.reads();

  const later = createProductPlansService({ store, now: () => Date.UTC(2028, 0, 2, 8) });
  const exported = await later.exportPlanData(carol);
  assert.deepEqual(exported.dailyCounts, [
    { day: "2026-11-26", freeChats: 1, memoryChecks: 0 },
    { day: "2027-12-31", freeChats: 0, memoryChecks: 1 },
  ]);
  assert.deepEqual(await later.deletePlanData(carol), {
    account: 0,
    reservations: 0,
    counters: 2,
    receiptsKept: 0,
  });
  const after = await store.snapshot();
  const carolId = productAccountId(carol);
  assert.equal(after[`${LEDGER}/free-2026-11-26-${carolId}`], undefined);
  assert.equal(after[`${LEDGER}/check-2027-12-31-${carolId}`], undefined);
  for (const [key, data] of Object.entries(before))
    if (!key.endsWith(`-${carolId}`)) assert.deepEqual(after[key], data, `${key} is unchanged`);
  // Two names a day from 2026-11-26 through tomorrow, for the copy and the
  // deletion, plus the plan reads: a bounded number of single reads.
  const days = (Date.UTC(2028, 0, 3) - Date.UTC(2026, 10, 26)) / DAY + 1;
  assert.equal(store.reads() - readsBefore, 2 * (2 * days) + 2);
});

test("the data copy holds the plan, receipts, usage and daily counts as plain values without ids", async () => {
  const store = recordingStore();
  await useTheSite(store, alice, "alice");
  await useTheSite(store, bob, "bob");
  await createProductPlansService({ store, now: () => today }).reserve(bob, 5, { provider: "grok", model: "grok-3" });
  store.queries.length = 0;

  const service = createProductPlansService({ store, now: () => today });
  const copy = await service.exportPlanData(alice);
  assertIndexSafeQueries(store, productAccountId(alice));
  assert.deepEqual(copy, {
    plan: "personal",
    remaining: 395,
    expiresAt: laterDay + 30 * DAY,
    starterCredits: 100,
    createdAt: firstCounterDay,
    updatedAt: today,
    receipts: [{ plan: "personal", amountCents: 299, credits: 300, createdAt: laterDay }],
    usage: [
      { createdAt: firstCounterDay, credits: 3, provider: "claude", model: "claude-haiku-5-5", refundedAt: null },
      { createdAt: laterDay, credits: 2, provider: "openai", model: "gpt-5-mini", refundedAt: null },
      { createdAt: today, credits: 100, provider: "gemini", model: "veo", refundedAt: today },
    ],
    dailyCounts: [
      { day: "2026-11-26", freeChats: 2, memoryChecks: 0 },
      { day: "2026-11-30", freeChats: 1, memoryChecks: 1 },
      { day: "2026-12-03", freeChats: 1, memoryChecks: 0 },
      { day: "2026-12-04", freeChats: 0, memoryChecks: 1 },
    ],
  });
  // Plain JSON, with no account code, record id or payment id in it.
  assert.deepEqual(JSON.parse(JSON.stringify(copy)), copy);
  const text = JSON.stringify(copy);
  for (const hidden of [productAccountId(alice), productAccountId(bob), "cs_live", "ai_", "account", "grok"])
    assert.equal(text.includes(hidden), false, hidden);
  // The copy shows the same plan, units and end date as the plans page.
  const shown = await service.usage(alice);
  assert.deepEqual(
    { plan: copy.plan, remaining: copy.remaining, expiresAt: copy.expiresAt },
    { plan: shown.plan, remaining: shown.remaining, expiresAt: shown.expiresAt },
  );
});

test("the data copy of a person with nothing stored invents no dates", async () => {
  const store = recordingStore();
  const service = createProductPlansService({ store, now: () => today });
  assert.deepEqual(await service.exportPlanData(alice), {
    plan: "free",
    remaining: 100,
    expiresAt: today + 30 * DAY,
    starterCredits: null,
    createdAt: null,
    updatedAt: null,
    receipts: [],
    usage: [],
    dailyCounts: [],
  });
  const owner = await service.exportPlanData({ id: "owner", role: "owner", memoryOwnerId: "owner:main" });
  assert.equal(owner.plan, "owner");
  assert.equal(owner.remaining, null);
  assert.equal(owner.expiresAt, null);
  assert.equal(store.commits.length, 0, "a copy writes nothing");
});

test("an ended paid plan is copied as the plans page shows it, with the stored dates", async () => {
  const store = recordingStore();
  await store.commitOperations([
    {
      type: "set",
      collection: ACCOUNT_COLLECTION,
      id: productAccountId(bob),
      data: { plan: "personal", remaining: 5, expiresAt: today - 1, createdAt: firstCounterDay, starterCredits: 100, updatedAt: laterDay },
    },
  ]);
  const service = createProductPlansService({ store, now: () => today });
  const copy = await service.exportPlanData(bob);
  const shown = await service.usage(bob);
  assert.deepEqual(
    { plan: copy.plan, remaining: copy.remaining, expiresAt: copy.expiresAt },
    { plan: "free", remaining: 100, expiresAt: shown.expiresAt },
  );
  assert.equal(copy.createdAt, firstCounterDay);
  assert.equal(copy.updatedAt, laterDay);
  assert.equal(copy.starterCredits, 100);
});

test("without a signed-in owner id nothing is read or deleted", async () => {
  const store = recordingStore();
  await useTheSite(store, alice, "alice");
  const before = await store.snapshot();
  store.queries.length = 0;
  store.commits.length = 0;
  const service = createProductPlansService({ store, now: () => today });
  for (const identity of [{ role: "member" }, { role: "member", memoryOwnerId: " " }, null]) {
    await assert.rejects(() => service.deletePlanData(identity), { code: "AUTH_REQUIRED" });
    await assert.rejects(() => service.exportPlanData(identity), { code: "AUTH_REQUIRED" });
  }
  assert.equal(store.queries.length, 0);
  assert.equal(store.commits.length, 0);
  assert.deepEqual(await store.snapshot(), before);
});

test("the module functions copy and delete through the runtime service", async () => {
  const runtime = getProductPlansService();
  await runtime.reserve(alice, 2, { provider: "claude", model: "claude-haiku-5-5" });
  await runtime.useFreeChat(alice);
  await runtime.reserve(bob, 1);
  const copy = await exportPlanData(alice);
  assert.equal(copy.remaining, 98);
  assert.equal(copy.usage.length, 1);
  assert.equal(copy.dailyCounts.length, 1);
  assert.deepEqual(await deletePlanData(alice), {
    account: 1,
    reservations: 1,
    counters: 1,
    receiptsKept: 0,
  });
  assert.deepEqual((await exportPlanData(alice)).usage, []);
  assert.equal((await exportPlanData(bob)).usage.length, 1);
});
