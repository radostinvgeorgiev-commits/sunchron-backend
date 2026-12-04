import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import express from "express";
import request from "supertest";

import {
  createEarlyAccessRouter,
  deleteEarlyAccessFor,
  EARLY_ACCESS_RETENTION_DAYS,
  exportEarlyAccessFor,
  removeExpiredEarlyAccess,
} from "../src/routes/earlyAccessRouter.js";
import {
  CONTACT_COLLECTION,
  CONTACT_RETENTION_MS,
  createContactRouter,
  deleteContactMessagesFor,
  listContactMessagesFor,
  removeExpiredContactMessages,
} from "../src/routes/contactRouter.js";
import {
  approveTesterAccess,
  approveTesterEmail,
  assertPublicAccountAccess,
  assertTesterAccess,
  clearPrimaryOwnerCacheForTests,
  exportTesterAccess,
  forgetTesterAccess,
  isPrimaryOwnerAccount,
  linkPrimaryOwnerAccount,
} from "../src/services/testerAccessService.js";
import { createFirestoreTesterAccessStore } from "../src/services/firestoreTesterAccessStore.js";
import {
  ACTIVITY_MARKER_KEEP_DAYS,
  createActivityService,
  exportActivityMarkers,
  forgetActivityMarkers,
  removeOldActivityMarkers,
  setActivityServiceForTests,
} from "../src/services/activityService.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";

// Functions called with no store use the in-process store, never Firestore.
process.env.PERSISTENCE_BACKEND = "local";

const EARLY_ACCESS = "synchron-early-access-v1";
const SEEN = "activity_seen";
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-03T10:00:00Z");
const ACCESS_ENV = { MCP_ACCESS_TOKEN: "test-access-secret-with-enough-entropy" };

// The in-process store, checked like Firestore: every query must be one the
// automatic single-field indexes serve (one filter; ordering only by
// document name and only with an equality filter), at most 1000 per query
// and at most 500 writes per commit.
function indexCheckedStore() {
  const base = createLocalDocumentStore();
  const commits = [];
  return {
    ...base,
    commits,
    async query(collection, options = {}) {
      const { filters = [], orderBy, limit } = options;
      assert.equal(filters.length, 1, "one filter per query");
      if (orderBy?.field) {
        assert.equal(orderBy.field, "__name__");
        assert.equal(String(filters[0].op || "EQUAL").toUpperCase(), "EQUAL");
      }
      assert.ok(limit >= 1 && limit <= 1000);
      return base.query(collection, options);
    },
    async commitOperations(operations) {
      assert.ok(operations.length <= 500, "a commit takes at most 500 writes");
      commits.push(operations.length);
      return base.commitOperations(operations);
    },
  };
}

function failingStore() {
  const fail = async () => {
    const error = new Error("down for person@example.com");
    error.code = "FIRESTORE_UNAVAILABLE";
    throw error;
  };
  return { query: fail, get: fail, set: fail, delete: fail, commitOperations: fail };
}

// Collects what the code under test logs, one entry per log call.
async function captureLogs(run) {
  const lines = [];
  const original = { error: console.error, warn: console.warn };
  console.error = (...args) =>
    lines.push(
      args
        .map((part) => (typeof part === "string" ? part : JSON.stringify(part)))
        .join(" "),
    );
  console.warn = console.error;
  try {
    await run();
  } finally {
    console.error = original.error;
    console.warn = original.warn;
  }
  return lines;
}

// A: the question form on /plans.

test("early access: only the person's own request goes, and the copy shows it first", async () => {
  const store = indexCheckedStore();
  const app = express().use(
    "/api/early-access",
    createEarlyAccessRouter({ getStore: () => store }),
  );
  for (const email of [" Maria@Example.com ", "ivan@example.com", "maria@example.co"]) {
    await request(app)
      .post("/api/early-access")
      .type("form")
      .send({ email, consent: "yes" })
      .expect(303)
      .expect("Location", "/plans?request=received#early-access");
  }

  const copy = await exportEarlyAccessFor("MARIA@example.com", { store });
  assert.deepEqual(Object.keys(copy).sort(), ["email", "noticeVersion", "source", "submittedAt"]);
  assert.equal(copy.email, "maria@example.com");
  assert.equal(copy.source, "direct");

  assert.equal(await deleteEarlyAccessFor(" maria@EXAMPLE.com", { store }), 1);
  assert.equal(await exportEarlyAccessFor("maria@example.com", { store }), null);
  assert.equal(await deleteEarlyAccessFor("maria@example.com", { store }), 0);
  assert.equal((await exportEarlyAccessFor("ivan@example.com", { store }))?.email, "ivan@example.com");
  assert.equal((await exportEarlyAccessFor("maria@example.co", { store }))?.email, "maria@example.co");

  // No address, nothing to match.
  assert.equal(await deleteEarlyAccessFor("", { store }), 0);
  assert.equal(await exportEarlyAccessFor(undefined, { store }), null);
});

test("early access: the cleanup deletes requests older than a year, bounded per run", async () => {
  const store = indexCheckedStore();
  assert.equal(EARLY_ACCESS_RETENTION_DAYS, 365);
  const sentAt = (days) => new Date(NOW - days * DAY_MS).toISOString();
  await store.set(EARLY_ACCESS, "old", { email: "old@example.com", submittedAt: sentAt(366) });
  await store.set(EARLY_ACCESS, "edge", { email: "edge@example.com", submittedAt: sentAt(365) });
  await store.set(EARLY_ACCESS, "new", { email: "new@example.com", submittedAt: sentAt(364) });

  assert.equal(await removeExpiredEarlyAccess({ now: NOW, store }), 1);
  assert.equal(await store.get(EARLY_ACCESS, "old"), null);
  assert.ok(await store.get(EARLY_ACCESS, "edge"));
  assert.ok(await store.get(EARLY_ACCESS, "new"));

  for (let index = 0; index < 1100; index += 1) {
    await store.set(EARLY_ACCESS, `bulk-${String(index).padStart(4, "0")}`, {
      email: `p${index}@example.com`,
      submittedAt: sentAt(400),
    });
  }
  // Up to 20 rounds of 50 per run; the rest goes at the next run.
  assert.equal(await removeExpiredEarlyAccess({ now: NOW, store }), 1000);
  assert.ok(store.commits.every((size) => size <= 50));
  assert.equal(await removeExpiredEarlyAccess({ now: NOW, store }), 100);
  assert.equal(await removeExpiredEarlyAccess({ now: NOW, store }), 0);
  assert.ok(await store.get(EARLY_ACCESS, "new"));
});

test("early access: the cleanup never throws and logs one safe line", async () => {
  let result;
  const lines = await captureLogs(async () => {
    result = await removeExpiredEarlyAccess({ now: NOW, store: failingStore() });
  });
  assert.equal(result, 0);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /\[Early access\]/u);
  assert.doesNotMatch(lines[0], /person@example\.com/u);

  // A wrong retention deletes nothing.
  const store = indexCheckedStore();
  await store.set(EARLY_ACCESS, "new", { email: "a@example.com", submittedAt: new Date(NOW).toISOString() });
  const wrong = await captureLogs(async () => {
    result = await removeExpiredEarlyAccess({ now: NOW + DAY_MS, maxAgeDays: 0, store });
  });
  assert.equal(result, 0);
  assert.equal(wrong.length, 1);
  assert.ok(await store.get(EARLY_ACCESS, "new"));

  // The timer calls it with no arguments.
  assert.equal(typeof (await removeExpiredEarlyAccess()), "number");
});

// B: the contact form on /help.

test("contact: a person's messages are listed and deleted by their exact address only", async () => {
  const store = indexCheckedStore();
  let next = 0;
  const app = express().use(
    "/api/contact",
    createContactRouter({
      getStore: () => store,
      now: () => NOW,
      newTicket: () => `T${String((next += 1)).padStart(7, "0")}`,
      limit: 100,
    }),
  );
  const send = (email, message) =>
    request(app)
      .post("/api/contact?lang=bg")
      .type("form")
      .send({ name: "Мария", email, topic: "data", message, website: "" })
      .expect(303);
  await send(" Maria@Example.com ", "Първото съобщение на Мария.");
  await send("maria@example.com", "Второто съобщение на Мария.");
  await send("ivan@example.com", "Съобщение от Иван, не от Мария.");
  await send("maria@example.com.bg", "Адрес, който само прилича.");

  const copy = await listContactMessagesFor("MARIA@example.com", { store });
  assert.equal(copy.length, 2);
  assert.deepEqual(Object.keys(copy[0]).sort(), [
    "email",
    "lang",
    "message",
    "name",
    "status",
    "submittedAt",
    "ticket",
    "topic",
  ]);
  assert.ok(copy.every(({ email }) => email === "maria@example.com"));
  assert.deepEqual(copy.map(({ message }) => message).sort(), [
    "Второто съобщение на Мария.",
    "Първото съобщение на Мария.",
  ]);

  assert.equal(await deleteContactMessagesFor(" maria@EXAMPLE.com", { store }), 2);
  assert.deepEqual(await listContactMessagesFor("maria@example.com", { store }), []);
  assert.equal((await listContactMessagesFor("ivan@example.com", { store })).length, 1);
  assert.equal((await listContactMessagesFor("maria@example.com.bg", { store })).length, 1);
  assert.equal(await deleteContactMessagesFor("", { store }), 0);
  assert.deepEqual(await listContactMessagesFor(null, { store }), []);
});

test("contact: more than a page of one person's messages all go, nobody else's", async () => {
  const store = indexCheckedStore();
  const submittedAt = new Date(NOW).toISOString();
  for (let index = 0; index < 1203; index += 1) {
    await store.set(CONTACT_COLLECTION, `M${String(index).padStart(6, "0")}`, {
      email: "busy@example.com",
      message: "Достатъчно дълго съобщение.",
      submittedAt,
    });
  }
  // Ids of the other person sit between the busy person's ids.
  await store.set(CONTACT_COLLECTION, "M000600X", { email: "other@example.com", submittedAt });
  await store.set(CONTACT_COLLECTION, "M001202X", { email: "other@example.com", submittedAt });

  assert.equal((await listContactMessagesFor("busy@example.com", { store })).length, 1203);
  assert.equal(await deleteContactMessagesFor("busy@example.com", { store }), 1203);
  assert.ok(store.commits.every((size) => size <= 500));
  assert.deepEqual(await listContactMessagesFor("busy@example.com", { store }), []);
  assert.equal((await listContactMessagesFor("other@example.com", { store })).length, 2);
});

test("contact: the timer cleanup keeps the one-year rule, is bounded and never throws", async () => {
  const store = indexCheckedStore();
  const old = new Date(NOW - CONTACT_RETENTION_MS - 1000).toISOString();
  for (let index = 0; index < 1050; index += 1) {
    await store.set(CONTACT_COLLECTION, `OLD${String(index).padStart(5, "0")}`, {
      email: "old@example.com",
      submittedAt: old,
    });
  }
  await store.set(CONTACT_COLLECTION, "EDGE0001", {
    email: "edge@example.com",
    submittedAt: new Date(NOW - CONTACT_RETENTION_MS).toISOString(),
  });
  await store.set(CONTACT_COLLECTION, "NEW00001", {
    email: "new@example.com",
    submittedAt: new Date(NOW).toISOString(),
  });

  assert.equal(await removeExpiredContactMessages({ now: NOW, store }), 1000);
  assert.equal(await removeExpiredContactMessages({ now: () => NOW, store }), 50);
  assert.equal(await removeExpiredContactMessages({ now: NOW, store }), 0);
  assert.ok(await store.get(CONTACT_COLLECTION, "EDGE0001"));
  assert.ok(await store.get(CONTACT_COLLECTION, "NEW00001"));

  let result;
  const lines = await captureLogs(async () => {
    result = await removeExpiredContactMessages({ now: NOW, store: failingStore() });
  });
  assert.equal(result, 0);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /\[Contact\]/u);
  assert.doesNotMatch(lines[0], /person@example\.com/u);

  // The timer calls it with no arguments.
  assert.equal(typeof (await removeExpiredContactMessages()), "number");
});

// C: sign-in approval records.

function accessClient() {
  return createFirestoreTesterAccessStore({
    env: {},
    documentStore: indexCheckedStore(),
  });
}

const MARIA = Object.freeze({
  id: "maria-id",
  memoryOwnerId: "identity-platform:maria-id",
  email: "Maria@Example.com",
  authProvider: "identity-platform",
  role: "member",
});

async function seedAccess(client) {
  await approveTesterAccess({ id: "maria-id", email: "maria@example.com" }, { client, env: ACCESS_ENV });
  const { emailHash } = await approveTesterEmail("maria@example.com", { client, env: ACCESS_ENV });
  await approveTesterAccess({ id: "ivan-id", email: "ivan@example.com" }, { client, env: ACCESS_ENV });
  await approveTesterEmail("ivan@example.com", { client, env: ACCESS_ENV });
  // Someone whose id starts with Maria's id.
  await approveTesterAccess({ id: "maria-id-2", email: "maria2@example.com" }, { client, env: ACCESS_ENV });
  await linkPrimaryOwnerAccount({ id: "owner-google-id" }, { client, env: ACCESS_ENV });
  return { mariaApprovalId: `email:${emailHash}` };
}

// Wraps a client and notes every id it reads, writes and deletes.
function watchedClient(client) {
  const seen = { read: [], written: [], deleted: [] };
  return {
    seen,
    client: {
      ...client,
      async get(id) {
        seen.read.push(id);
        return client.get(id);
      },
      async set(id, ...rest) {
        seen.written.push(id);
        return client.set(id, ...rest);
      },
      async delete(id) {
        seen.deleted.push(id);
        return client.delete(id);
      },
    },
  };
}

test("sign-in records: forgetting one person leaves everyone else's access as it was", async () => {
  const client = accessClient();
  const { mariaApprovalId } = await seedAccess(client);

  const copy = await exportTesterAccess(MARIA, { client, env: ACCESS_ENV });
  assert.deepEqual(copy.signIn.map(({ authProvider }) => authProvider), ["identity-platform"]);
  assert.ok(copy.signIn.every(({ status }) => status === "approved"));
  assert.equal(copy.emailApproval.status, "approved");
  // No keyed hash of the address in the copy.
  assert.doesNotMatch(JSON.stringify(copy), /[a-f0-9]{32}/u);

  const watched = watchedClient(client);
  assert.equal(await forgetTesterAccess(MARIA, { client: watched.client, env: ACCESS_ENV }), 2);
  assert.deepEqual(watched.seen.written, [], "nothing is written in place of the records");
  // Only her own exact ids are read and deleted. Her id is not a UUID, so
  // the retired sign-in's bare-id form is not even looked up.
  const herIds = ["identity-platform:maria-id", mariaApprovalId];
  assert.deepEqual(watched.seen.read, herIds);
  assert.deepEqual(watched.seen.deleted, herIds);
  assert.equal(await client.get("identity-platform:maria-id"), null);
  assert.deepEqual(await exportTesterAccess(MARIA, { client, env: ACCESS_ENV }), {
    signIn: [],
    emailApproval: null,
  });
  // The pre-approval for her address is gone too.
  await assert.rejects(
    assertTesterAccess({ id: "another-id", email: "maria@example.com" }, { client, env: ACCESS_ENV }),
    { code: "TESTER_ACCESS_NOT_APPROVED" },
  );

  // Everyone else keeps their access.
  assert.equal(await assertTesterAccess({ id: "ivan-id" }, { client, env: ACCESS_ENV }), true);
  assert.equal(
    await assertTesterAccess({ id: "ivan-second", email: "ivan@example.com" }, { client, env: ACCESS_ENV }),
    true,
  );
  assert.equal(await assertTesterAccess({ id: "maria-id-2" }, { client, env: ACCESS_ENV }), true);
  clearPrimaryOwnerCacheForTests();
  assert.equal(await isPrimaryOwnerAccount({ id: "owner-google-id" }, { client, env: ACCESS_ENV }), true);

  // A second run finds nothing left.
  assert.equal(await forgetTesterAccess(MARIA, { client, env: ACCESS_ENV }), 0);
});

test("sign-in records: a later registration with the same email works as for anyone new", async () => {
  const client = accessClient();
  await seedAccess(client);
  await forgetTesterAccess(MARIA, { client, env: ACCESS_ENV });

  // Public registration (Google, GitHub or password) makes a new account id.
  const approved = await approveTesterAccess(
    { id: "maria-new-id", email: "maria@example.com" },
    { client, env: ACCESS_ENV, createOnly: true },
  );
  assert.equal(approved.userId, "maria-new-id");
  assert.equal(await assertPublicAccountAccess({ id: "maria-new-id" }, { client, env: ACCESS_ENV }), true);
  assert.equal(await assertTesterAccess({ id: "maria-new-id" }, { client, env: ACCESS_ENV }), true);
  // The owner can pre-approve the address again.
  await approveTesterEmail("maria@example.com", { client, env: ACCESS_ENV });
  assert.equal(
    await assertTesterAccess({ id: "maria-third", email: "maria@example.com" }, { client, env: ACCESS_ENV }),
    true,
  );
  // No record is left that could block the old id either.
  assert.equal(await assertPublicAccountAccess({ id: "maria-id" }, { client, env: ACCESS_ENV }), true);
});

// Accounts moved from the retired Supabase sign-in kept their id, a UUID.
const PETAR = Object.freeze({
  id: "6f1c2a9e-0000-4000-8000-000000000001",
  memoryOwnerId: "identity-platform:6f1c2a9e-0000-4000-8000-000000000001",
  email: "petar@example.com",
  authProvider: "identity-platform",
  role: "member",
});

test("sign-in records: the retired sign-in's old record goes with its own person only", async () => {
  const client = accessClient();
  const approvedAt = "2026-08-01T00:00:00.000Z";
  // The retired sign-in kept its record under the bare id, with no provider.
  await client.set(PETAR.id, { userId: PETAR.id, status: "approved", approvedAt });
  await approveTesterAccess(PETAR, { client, env: ACCESS_ENV });
  const { emailHash } = await approveTesterEmail(PETAR.email, { client, env: ACCESS_ENV });
  // Another moved person's old record, and a bare-id document that does not
  // hold its own id.
  const otherId = "0b7d4e21-5c3a-4f6e-9a1b-2c3d4e5f6a7b";
  const oddId = "9c8b7a65-4321-4fed-8cba-0123456789ab";
  await client.set(otherId, { userId: otherId, status: "approved", approvedAt });
  await client.set(oddId, { userId: otherId, status: "approved", approvedAt });

  const copy = await exportTesterAccess(PETAR, { client, env: ACCESS_ENV });
  assert.deepEqual(copy.signIn.map(({ authProvider }) => authProvider), ["identity-platform", "supabase"]);
  assert.deepEqual(copy.signIn[1], { authProvider: "supabase", status: "approved", approvedAt });
  assert.equal(copy.emailApproval.status, "approved");
  assert.doesNotMatch(JSON.stringify(copy), /[a-f0-9]{32}/u);

  const watched = watchedClient(client);
  assert.equal(await forgetTesterAccess(PETAR, { client: watched.client, env: ACCESS_ENV }), 3);
  assert.deepEqual(watched.seen.written, []);
  assert.deepEqual(watched.seen.deleted, [`identity-platform:${PETAR.id}`, PETAR.id, `email:${emailHash}`]);
  assert.equal(await client.get(PETAR.id), null);
  assert.deepEqual(await exportTesterAccess(PETAR, { client, env: ACCESS_ENV }), {
    signIn: [],
    emailApproval: null,
  });
  assert.equal(await forgetTesterAccess(PETAR, { client, env: ACCESS_ENV }), 0);
  // Nothing is left that could block the same account.
  assert.equal(await assertPublicAccountAccess(PETAR, { client, env: ACCESS_ENV }), true);

  // The other person's old record stays as it was.
  assert.deepEqual((await client.get(otherId))?.data, { userId: otherId, status: "approved", approvedAt });
  // A bare-id document that holds another id is neither copied nor deleted.
  const odd = { id: oddId, email: "odd@example.com", authProvider: "identity-platform", role: "member" };
  assert.deepEqual((await exportTesterAccess(odd, { client, env: ACCESS_ENV })).signIn, []);
  assert.equal(await forgetTesterAccess(odd, { client, env: ACCESS_ENV }), 0);
  assert.ok(await client.get(oddId));
});

test("sign-in records: the owner and broken identities are refused; a storage failure is a 503", async () => {
  const client = accessClient();
  await seedAccess(client);
  await assert.rejects(forgetTesterAccess({ ...MARIA, role: "owner" }, { client, env: ACCESS_ENV }), {
    code: "OWNER_ACCOUNT_PROTECTED",
    status: 403,
  });
  await assert.rejects(
    forgetTesterAccess(MARIA, { client, env: { ...ACCESS_ENV, SYNCHRON_PRIMARY_USER_ID: "maria-id" } }),
    { code: "OWNER_ACCOUNT_PROTECTED" },
  );
  for (const id of ["", "   ", "a/b", undefined]) {
    await assert.rejects(forgetTesterAccess({ id, email: "x@example.com" }, { client, env: ACCESS_ENV }), {
      code: "TESTER_ACCESS_INVALID_USER",
      status: 400,
    });
  }
  assert.ok(await client.get("identity-platform:maria-id"), "refused calls delete nothing");

  // A provider name never turns into an id of another kind: Ivan's email
  // pre-approval and an owner link stay, whatever provider is passed. An id
  // that is another record's whole id does not remove that record either.
  const { emailHash } = await approveTesterEmail("ivan@example.com", { client, env: ACCESS_ENV });
  await forgetTesterAccess({ id: emailHash, authProvider: "email", role: "member" }, { client, env: ACCESS_ENV });
  await linkPrimaryOwnerAccount({ id: "linked-id" }, { client, env: ACCESS_ENV });
  await approveTesterAccess({ id: "linked-id" }, { client, env: ACCESS_ENV });
  for (const authProvider of ["primary-owner", "Bad/Provider", 42]) {
    await forgetTesterAccess(
      { id: "identity-platform:linked-id", authProvider, role: "member" },
      { client, env: ACCESS_ENV },
    );
  }
  assert.ok(await client.get(`email:${emailHash}`));
  assert.ok(await client.get("primary-owner:identity-platform:linked-id"));
  assert.ok(await client.get("identity-platform:linked-id"));
  assert.ok(await client.get("identity-platform:ivan-id"));

  // Without the approval key only the pre-approval part is skipped.
  await approveTesterAccess({ id: "nokey-id" }, { client, env: {} });
  assert.equal(await forgetTesterAccess({ id: "nokey-id", email: "nokey@example.com" }, { client, env: {} }), 1);

  const lines = await captureLogs(async () => {
    await assert.rejects(forgetTesterAccess({ id: "x-id" }, { client: failingStore(), env: ACCESS_ENV }), {
      code: "TESTER_ACCESS_PERSISTENCE_FAILED",
      status: 503,
    });
  });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /FIRESTORE_UNAVAILABLE/u);
  assert.doesNotMatch(lines[0], /person@example\.com/u);
});

// D: daily activity markers.

const markerHash = (id) =>
  createHash("sha256").update(`aicore-activity\0${id}`).digest("hex").slice(0, 24);

async function markAt(store, iso, accountId) {
  await createActivityService({ store, now: () => Date.parse(iso) }).markActive(accountId);
}

async function storedDays(store) {
  const rows = await store.query(SEEN, { filters: [{ field: "day", op: "GREATER_THAN", value: "" }], limit: 1000 });
  return rows.map(({ data }) => data.day).sort();
}

test("activity: the cleanup keeps today's and yesterday's markers only, in Sofia days", async () => {
  const store = indexCheckedStore();
  for (const iso of [
    "2026-11-30T10:00:00Z",
    "2026-12-01T10:00:00Z",
    "2026-12-02T10:00:00Z",
    "2026-12-03T10:00:00Z",
  ]) {
    await markAt(store, iso, "user-1");
    await markAt(store, iso, "user-2");
  }
  // 23:30 in Sofia on 1 December, then 00:30 in Sofia on 2 December.
  await markAt(store, "2026-12-01T21:30:00Z", "user-3");
  await markAt(store, "2026-12-01T22:30:00Z", "user-3");

  const service = createActivityService({ store, now: () => NOW });
  assert.equal(ACTIVITY_MARKER_KEEP_DAYS, 2);
  assert.equal(await service.removeOldMarkers(), 5);
  assert.deepEqual(await storedDays(store), [
    "2026-12-02",
    "2026-12-02",
    "2026-12-02",
    "2026-12-03",
    "2026-12-03",
  ]);
  // The daily counts are numbers only and stay.
  const [today] = await service.summary(1);
  assert.equal(today.active, 2);
});

test("activity: the timer cleanup is bounded per run and never throws", async () => {
  const store = indexCheckedStore();
  for (let index = 0; index < 1100; index += 1) {
    await store.set(SEEN, `2026-11-01_${String(index).padStart(24, "0")}`, { day: "2026-11-01" });
  }
  await markAt(store, "2026-12-03T09:00:00Z", "user-1");
  setActivityServiceForTests(createActivityService({ store, now: () => NOW }));
  try {
    // The timer calls it with no arguments.
    assert.equal(await removeOldActivityMarkers(), 1000);
    assert.ok(store.commits.every((size) => size <= 50));
    assert.equal(await removeOldActivityMarkers({ now: NOW }), 100);
    assert.equal(await removeOldActivityMarkers(), 0);
    assert.deepEqual(await storedDays(store), ["2026-12-03"]);

    let result;
    const wrong = await captureLogs(async () => {
      result = await removeOldActivityMarkers({ keepDays: 0 });
    });
    assert.equal(result, 0);
    assert.equal(wrong.length, 1);
    assert.deepEqual(await storedDays(store), ["2026-12-03"]);

    setActivityServiceForTests(createActivityService({ store: failingStore(), now: () => NOW }));
    const lines = await captureLogs(async () => {
      result = await removeOldActivityMarkers();
    });
    assert.equal(result, 0);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /\[Activity\]/u);
    assert.doesNotMatch(lines[0], /person@example\.com/u);
  } finally {
    setActivityServiceForTests(null);
  }
});

test("activity: forgetting one person removes only their markers, with the same hash", async () => {
  const store = indexCheckedStore();
  for (const iso of ["2026-12-01T10:00:00Z", "2026-12-02T10:00:00Z", "2026-12-03T09:00:00Z"]) {
    await markAt(store, iso, "user-1");
    await markAt(store, iso, "user-2");
  }
  const days = ["2026-12-01", "2026-12-02", "2026-12-03"];
  // The stored id is still the day and the same one-way hash.
  assert.ok(await store.get(SEEN, `2026-12-03_${markerHash("user-2")}`));

  setActivityServiceForTests(createActivityService({ store, now: () => NOW }));
  try {
    assert.deepEqual(await exportActivityMarkers("user-1"), days);
    assert.equal(await forgetActivityMarkers("user-1"), 3);
    assert.deepEqual(await exportActivityMarkers("user-1"), []);
    assert.deepEqual(await exportActivityMarkers("user-2"), days);
    assert.equal(await forgetActivityMarkers("user-1"), 0);
    assert.equal(await forgetActivityMarkers(""), 0);
    assert.deepEqual(await exportActivityMarkers(undefined), []);
  } finally {
    setActivityServiceForTests(null);
  }
});

test("activity: day counting survives the clock change", async () => {
  const store = indexCheckedStore();
  // Sofia's 29 March 2026 has 23 hours; 21:30 UTC is already 00:30 on 30 March.
  await markAt(store, "2026-03-29T12:00:00Z", "user-1");
  await markAt(store, "2026-03-29T12:00:00Z", "user-2");
  const service = createActivityService({ store, now: () => Date.parse("2026-03-29T21:30:00Z") });
  assert.deepEqual(await service.markerDays("user-1"), ["2026-03-29"]);
  assert.equal(await service.removeOldMarkers(), 0);
  assert.equal(await service.forgetMarkers("user-1"), 1);
  assert.deepEqual(await storedDays(store), ["2026-03-29"]);
  assert.deepEqual(await service.markerDays("user-2"), ["2026-03-29"]);
});
