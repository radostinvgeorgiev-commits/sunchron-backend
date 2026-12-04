import assert from "node:assert/strict";
import test from "node:test";

import { createFirestoreOperationalStore } from "../src/services/firestoreOperationalStore.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import {
  AUDIT_RETENTION_DAYS,
  auditIdentifiersFor,
  deleteAuditEntriesFor,
  executeAuditedWriteAction,
  listAuditEntriesForExport,
  listAuditEvents,
  recordAuditEvent,
  removeExpiredAuditEntries,
  resetAuditFallbackForTests,
  setFirestoreAuditStoreForTests,
} from "../src/services/permissionService.js";

const ENV_NAMES = ["NODE_ENV", "PERSISTENCE_BACKEND", "MEMORY_OWNER_ID"];
const ORIGINAL_ENV = Object.freeze(
  Object.fromEntries(ENV_NAMES.map((name) => [name, process.env[name]])),
);
const DAY_MS = 24 * 60 * 60 * 1000;
const AUDIT_COLLECTION = "synchron-action-audit-v1";

const ANA = Object.freeze({
  id: "uidAna0000000000000000000001",
  memoryOwnerId: "identity-platform:uidAna0000000000000000000001",
  role: "member",
});
const BOB = Object.freeze({
  id: "uidBob0000000000000000000002",
  memoryOwnerId: "identity-platform:uidBob0000000000000000000002",
  role: "member",
});

// The local document store, with every query and commit written down.
function recordingDocumentStore() {
  const local = createLocalDocumentStore();
  const queries = [];
  const commits = [];
  return {
    queries,
    commits,
    async query(collection, options) {
      queries.push({ collection, ...structuredClone(options) });
      return local.query(collection, options);
    },
    queryEqual(collection, field, value, limit, options = {}) {
      return this.query(collection, {
        filters: [{ field, value }],
        limit,
        orderBy: options.orderBy,
        startAfterId: options.startAfterId,
      });
    },
    get: (...args) => local.get(...args),
    set: (...args) => local.set(...args),
    delete: (...args) => local.delete(...args),
    async commitOperations(operations) {
      commits.push(operations.length);
      return local.commitOperations(operations);
    },
  };
}

function useRecordingStore() {
  const documents = recordingDocumentStore();
  const operational = createFirestoreOperationalStore({
    env: {},
    documentStore: documents,
  });
  setFirestoreAuditStoreForTests(operational);
  return { documents, operational };
}

let sequence = 0;
// An entry in the shape recordAuditEvent stores, with a chosen time.
async function saveEntry(operational, fields) {
  sequence += 1;
  const entry = {
    id: `entry-${String(sequence).padStart(6, "0")}`,
    auditId: null,
    timestamp: new Date().toISOString(),
    actor: "novarium",
    action: "memory.read",
    capability: null,
    ownerId: null,
    decision: "allow",
    phase: null,
    outcome: "succeeded",
    resource: null,
    details: null,
    sessionId: null,
    confirmationRef: null,
    ...fields,
  };
  await operational.saveAuditEntry(entry.id, entry);
  return entry;
}

// One entry of every kind the site writes for a member (see the callers of
// recordAuditEvent and executeAuditedWriteAction).
async function writeMemberLog(person, chatSessionId, label) {
  // The site's chat: only the chat session.
  await recordAuditEvent({
    action: "image.read",
    decision: "allow",
    outcome: "succeeded",
    resource: `${label}-photo.jpg`,
    sessionId: chatSessionId,
  });
  // A task step in the chat: the chat session and the data owner.
  await recordAuditEvent({
    action: "calendar.read",
    decision: "allow",
    outcome: "succeeded",
    resource: "google-calendar",
    sessionId: chatSessionId,
    ownerId: person.memoryOwnerId,
  });
  // The MCP connector: owner and session are the data owner id.
  await recordAuditEvent({
    ownerId: person.memoryOwnerId,
    actor: "chatgpt-mcp",
    action: "mail.send",
    outcome: "succeeded",
    resource: "send_gmail_message",
    sessionId: person.memoryOwnerId,
  });
  // A confirmed Gmail send over MCP: intent and outcome, session only.
  await executeAuditedWriteAction({
    action: "mail.send",
    capability: "mail.send:message",
    actor: "novarium-google",
    sessionId: person.memoryOwnerId,
    confirmationId: `${label}-confirmation-secret`,
    resource: "gmail-message",
    details: "mail.send:message",
    writeAudit: recordAuditEvent,
    execute: async () => ({ ok: true }),
  });
  // „В кошчето“ in the Gmail panel: its own session per person.
  await executeAuditedWriteAction({
    action: "mail.delete",
    capability: "mail.delete:message",
    actor: "novarium-google",
    sessionId: `gmail-panel:${person.memoryOwnerId}`,
    confirmationId: `${label}-bin-confirmation`,
    resource: `${label}-message-1`,
    details: "mail.delete:message",
    writeAudit: recordAuditEvent,
    execute: async () => ({ ok: true }),
  });
  // „Прекъсни“ in the connections list: the sign-in id as actor and session.
  await recordAuditEvent({
    actor: person.id,
    action: "oauth.revoke",
    capability: "oauth.manage",
    decision: "confirmed",
    outcome: "succeeded",
    resource: "mcp-connection",
    details: "single_grant",
    sessionId: person.id,
  });
  // The memory panel: the chat session the page holds.
  await recordAuditEvent({
    action: "memory.archive",
    decision: "confirmed",
    outcome: "archived",
    resource: "profile-memory",
    details: `api:archive:${label}-memory`,
    sessionId: `${chatSessionId}-panel`,
  });
}
const MEMBER_LOG_SIZE = 9;

async function writeOthers() {
  // The owner's MCP log, under the owner's data id.
  await recordAuditEvent({
    ownerId: "primary-user",
    actor: "chatgpt-mcp",
    action: "mail.send",
    resource: "send_gmail_message",
    sessionId: "primary-user",
  });
  await recordAuditEvent({
    actor: "novarium-google",
    action: "mail.send",
    resource: "owner-draft",
    sessionId: "primary-user",
  });
  // Read tools of the connector name nobody; a memory archive without a
  // session gets the shared default.
  await recordAuditEvent({
    actor: "chatgpt-mcp",
    action: "memory.read",
    resource: "get_personal_context",
  });
  await recordAuditEvent({
    action: "memory.archive",
    resource: "profile-memory",
    sessionId: "memory-archive",
  });
}

async function allEntries() {
  return listAuditEvents(100);
}

test.beforeEach(() => {
  process.env.NODE_ENV = "test";
  process.env.PERSISTENCE_BACKEND = "local";
  delete process.env.MEMORY_OWNER_ID;
  resetAuditFallbackForTests();
});

test.after(() => {
  resetAuditFallbackForTests();
  for (const [name, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test("the ids of a member cover every way the site writes their entries", () => {
  assert.deepEqual(auditIdentifiersFor(ANA, ["sess-ana-1"]), {
    ownerIds: [ANA.memoryOwnerId],
    sessionIds: [
      ANA.memoryOwnerId,
      `gmail-panel:${ANA.memoryOwnerId}`,
      ANA.id,
      "sess-ana-1",
    ],
    actors: [ANA.id],
  });
  assert.deepEqual(auditIdentifiersFor(null), {
    ownerIds: [],
    sessionIds: [],
    actors: [],
  });
});

test("account deletion removes only that person's entries", async () => {
  useRecordingStore();
  await writeMemberLog(ANA, "sess-ana-1", "ana");
  await writeMemberLog(BOB, "sess-bob-1", "bob");
  await writeOthers();
  const before = await allEntries();
  assert.equal(before.length, 2 * MEMBER_LOG_SIZE + 4);

  const deleted = await deleteAuditEntriesFor(
    auditIdentifiersFor(ANA, ["sess-ana-1", "sess-ana-1-panel"]),
  );

  assert.equal(deleted, MEMBER_LOG_SIZE);
  const after = await allEntries();
  assert.equal(after.length, before.length - MEMBER_LOG_SIZE);
  const text = JSON.stringify(after);
  assert.doesNotMatch(text, /uidAna|sess-ana-1|ana-photo|ana-message/u);
  assert.equal(
    after.filter((entry) => /bob/iu.test(JSON.stringify(entry))).length,
    MEMBER_LOG_SIZE,
  );
  assert.ok(after.some((entry) => entry.resource === "owner-draft"));
  assert.ok(after.some((entry) => entry.sessionId === "memory-archive"));
  assert.ok(after.some((entry) => entry.resource === "get_personal_context"));

  // A second run finds nothing more.
  assert.equal(
    await deleteAuditEntriesFor(
      auditIdentifiersFor(ANA, ["sess-ana-1", "sess-ana-1-panel"]),
    ),
    0,
  );
});

// Until the rename of 2026-11-27 the same writers stored these actor names;
// such entries are kept for a year, so they are still in the log.
const LEGACY_ACTORS = [
  "synchron-x",
  "synchron-x-google",
  "synchron-x-google-cloud",
  "synchron-x-github",
  "synchron-x-knowledge-import",
  "synchron-x-memory",
  "synchron-x-tasks",
  "ai-core-avatar",
  "ai-core-code-task",
];

test("entries written under the old server names are the person's too", async () => {
  const { documents, operational } = useRecordingStore();
  // Ana's entries of before the rename: her chat, her MCP and Gmail panel
  // sessions, and a task step that names her.
  for (const [index, actor] of LEGACY_ACTORS.entries()) {
    const sessionId = [
      "sess-ana-old",
      ANA.memoryOwnerId,
      `gmail-panel:${ANA.memoryOwnerId}`,
    ][index % 3];
    await saveEntry(operational, {
      actor,
      resource: `ana-old-${index}`,
      sessionId,
    });
  }
  await saveEntry(operational, {
    actor: "ai-core-avatar",
    resource: "ana-old-step",
    ownerId: ANA.memoryOwnerId,
    sessionId: ANA.memoryOwnerId,
  });
  // Bob's entries of the same time stay with Bob.
  for (const actor of LEGACY_ACTORS) {
    await saveEntry(operational, {
      actor,
      resource: "bob-old",
      sessionId: "sess-bob-old",
    });
  }
  await saveEntry(operational, {
    actor: "synchron-x-google",
    resource: "bob-old-mcp",
    sessionId: BOB.memoryOwnerId,
  });
  const anaCount = LEGACY_ACTORS.length + 1;
  const ids = auditIdentifiersFor(ANA, ["sess-ana-old"]);

  const copy = await listAuditEntriesForExport(ids);
  assert.equal(copy.length, anaCount);
  assert.ok(copy.every(({ resource }) => resource.startsWith("ana-old")));

  assert.equal(await deleteAuditEntriesFor(ids), anaCount);
  const left = await allEntries();
  assert.equal(left.length, LEGACY_ACTORS.length + 1);
  assert.ok(left.every(({ resource }) => resource.startsWith("bob-old")));

  // The old names are shared: as actors they find nothing and query nothing.
  documents.queries.length = 0;
  assert.equal(await deleteAuditEntriesFor({ actors: LEGACY_ACTORS }), 0);
  assert.deepEqual(
    await listAuditEntriesForExport({ actors: LEGACY_ACTORS }),
    [],
  );
  assert.equal(documents.queries.length, 0);
});

// Two accounts that signed in one after the other in one browser wrote
// under the same chat id. The caller leaves out chats another account saved
// messages under; when the log itself shows the other account, the shared
// chat's entries that name nobody stay with neither account.
async function writeSharedChat() {
  await writeMemberLog(ANA, "sess-shared", "ana");
  await recordAuditEvent({
    action: "image.read",
    resource: "bob-private-scan.jpg",
    sessionId: "sess-shared",
  });
  await recordAuditEvent({
    actor: "novarium-google",
    action: "mail.send",
    resource: "bob-gmail-msg-id",
    sessionId: "sess-shared",
  });
  // Bob's task step in that chat names him.
  await recordAuditEvent({
    action: "calendar.read",
    resource: "bob-step",
    sessionId: "sess-shared",
    ownerId: BOB.memoryOwnerId,
  });
}

for (const backend of ["firestore", "memory"]) {
  test(`a chat another account also wrote under gives only the entries that name the person (${backend})`, async () => {
    if (backend === "firestore") useRecordingStore();
    else process.env.NODE_ENV = "production";
    await writeSharedChat();
    await writeMemberLog(BOB, "sess-bob-1", "bob");
    const total = (await allEntries()).length;
    const ids = auditIdentifiersFor(ANA, ["sess-shared", "sess-shared-panel"]);

    const copy = await listAuditEntriesForExport(ids);
    // Ana's photo in the shared chat names nobody: it stays out with Bob's.
    assert.equal(copy.length, MEMBER_LOG_SIZE - 1);
    assert.doesNotMatch(JSON.stringify(copy), /bob|ana-photo/u);
    assert.ok(copy.some(({ action }) => action === "calendar.read"));

    assert.equal(await deleteAuditEntriesFor(ids), MEMBER_LOG_SIZE - 1);
    const left = await allEntries();
    assert.equal(left.length, total - (MEMBER_LOG_SIZE - 1));
    assert.deepEqual(
      left
        .filter(({ sessionId }) => sessionId === "sess-shared")
        .map(({ resource }) => resource)
        .sort(),
      ["ana-photo.jpg", "bob-gmail-msg-id", "bob-private-scan.jpg", "bob-step"],
    );
    assert.equal(
      left.filter((entry) => /bob/iu.test(JSON.stringify(entry))).length,
      MEMBER_LOG_SIZE + 3,
    );
    assert.doesNotMatch(
      JSON.stringify(left.filter(({ sessionId }) => sessionId !== "sess-shared")),
      /uidAna|ana-/u,
    );
  });
}

test("another account's entry under the person's own ids holds nothing back", async () => {
  useRecordingStore();
  await writeMemberLog(ANA, "sess-ana-1", "ana");
  // Bob named a chat after Ana's ids; his step there names him.
  for (const sessionId of [
    ANA.memoryOwnerId,
    `gmail-panel:${ANA.memoryOwnerId}`,
    ANA.id,
  ]) {
    await recordAuditEvent({
      action: "calendar.read",
      resource: "bob-step",
      sessionId,
      ownerId: BOB.memoryOwnerId,
    });
  }
  const ids = auditIdentifiersFor(ANA, ["sess-ana-1", "sess-ana-1-panel"]);
  const copy = await listAuditEntriesForExport(ids);
  assert.equal(copy.length, MEMBER_LOG_SIZE);
  assert.doesNotMatch(JSON.stringify(copy), /bob/u);
  assert.equal(await deleteAuditEntriesFor(ids), MEMBER_LOG_SIZE);
  assert.deepEqual(
    (await allEntries()).map(({ resource }) => resource),
    ["bob-step", "bob-step", "bob-step"],
  );
});

test("a chat the owner also wrote under counts as shared", async () => {
  useRecordingStore();
  await writeMemberLog(ANA, "sess-owner-browser", "ana");
  await recordAuditEvent({
    action: "calendar.read",
    resource: "owner-step",
    sessionId: "sess-owner-browser",
    ownerId: "primary-user",
  });
  const ids = auditIdentifiersFor(ANA, ["sess-owner-browser"]);
  const copy = await listAuditEntriesForExport(ids);
  assert.doesNotMatch(JSON.stringify(copy), /owner-step|ana-photo/u);
  // Ana's 9 minus the photo in the shared chat and minus the memory archive
  // entry of her other chat ("sess-owner-browser-panel"), not passed here.
  assert.equal(copy.length, MEMBER_LOG_SIZE - 2);
  assert.equal(await deleteAuditEntriesFor(ids), MEMBER_LOG_SIZE - 2);
  assert.deepEqual(
    (await allEntries()).map(({ resource }) => resource).sort(),
    ["ana-photo.jpg", "owner-step", "profile-memory"],
  );
});

test("a chat session named like someone else's id reaches no one else", async () => {
  process.env.MEMORY_OWNER_ID = "radko-owner";
  useRecordingStore();
  await writeMemberLog(ANA, "sess-ana-1", "ana");
  await writeMemberLog(BOB, "sess-bob-1", "bob");
  await writeOthers();
  await recordAuditEvent({
    actor: "novarium-google",
    action: "mail.send",
    resource: "configured-owner-draft",
    sessionId: "radko-owner",
  });
  // Anyone can start a chat under any name; Ana's chats carry these.
  const crafted = [
    "sess-ana-1",
    "sess-ana-1-panel",
    "primary-user",
    "radko-owner",
    BOB.id,
    BOB.memoryOwnerId,
    `gmail-panel:${BOB.memoryOwnerId}`,
    "archive-preview",
    "memory-archive",
  ];
  const ids = auditIdentifiersFor(ANA, crafted);
  ids.actors.push("novarium", "novarium-google", "chatgpt-mcp");
  ids.ownerIds.push("primary-user", "radko-owner");

  const copy = await listAuditEntriesForExport(ids);
  assert.equal(copy.length, MEMBER_LOG_SIZE);
  assert.doesNotMatch(
    JSON.stringify(copy),
    /bob|owner-draft|get_personal_context|memory-archive/u,
  );

  const total = (await allEntries()).length;
  assert.equal(await deleteAuditEntriesFor(ids), MEMBER_LOG_SIZE);
  const left = await allEntries();
  assert.equal(left.length, total - MEMBER_LOG_SIZE);
  assert.equal(
    left.filter((entry) => /bob/iu.test(JSON.stringify(entry))).length,
    MEMBER_LOG_SIZE,
  );
  assert.ok(left.some((entry) => entry.resource === "configured-owner-draft"));
  assert.ok(left.some((entry) => entry.resource === "owner-draft"));
});

test("shared values alone delete nothing and query nothing", async () => {
  const { documents } = useRecordingStore();
  await writeOthers();
  assert.equal(await deleteAuditEntriesFor(), 0);
  assert.equal(
    await deleteAuditEntriesFor({
      ownerIds: ["", "   ", "primary-user", 42],
      sessionIds: ["archive-preview", "memory-archive", BOB.memoryOwnerId],
      actors: [
        "novarium",
        "novarium-memory",
        "novarium-account",
        "chatgpt-mcp",
        "synchron-x",
        "ai-core-avatar",
      ],
    }),
    0,
  );
  assert.deepEqual(await listAuditEntriesForExport({ actors: ["novarium"] }), []);
  assert.equal(documents.queries.length, 0);
  assert.equal((await allEntries()).length, 4);
});

test("the data copy lists each entry once, newest first, without ids or secrets", async () => {
  const { operational } = useRecordingStore();
  const older = await saveEntry(operational, {
    timestamp: "2026-11-01T10:00:00.000Z",
    action: "mail.send",
    capability: "mail.send:message",
    decision: "confirmed",
    outcome: "succeeded",
    resource: "gmail-message",
    details: "mail.send:message",
    actor: "novarium-google",
    sessionId: ANA.memoryOwnerId,
    auditId: "audit-ana-1",
    confirmationRef: "a".repeat(64),
  });
  // Found by its owner and by its session: listed once.
  await saveEntry(operational, {
    timestamp: "2026-12-01T10:00:00.000Z",
    action: "calendar.read",
    resource: "list_calendar_events",
    actor: "chatgpt-mcp",
    ownerId: ANA.memoryOwnerId,
    sessionId: ANA.memoryOwnerId,
  });
  await saveEntry(operational, {
    timestamp: "2026-11-15T10:00:00.000Z",
    action: "oauth.revoke",
    capability: "oauth.manage",
    decision: "confirmed",
    resource: "mcp-connection",
    details: "single_grant",
    actor: ANA.id,
    sessionId: ANA.id,
  });
  await saveEntry(operational, {
    timestamp: "2026-12-02T10:00:00.000Z",
    action: "calendar.read",
    resource: "bob-calendar",
    ownerId: BOB.memoryOwnerId,
    sessionId: BOB.memoryOwnerId,
  });

  const copy = await listAuditEntriesForExport(auditIdentifiersFor(ANA));

  assert.deepEqual(
    copy.map(({ timestamp }) => timestamp),
    [
      "2026-12-01T10:00:00.000Z",
      "2026-11-15T10:00:00.000Z",
      "2026-11-01T10:00:00.000Z",
    ],
  );
  assert.deepEqual(copy.at(-1), {
    action: older.action,
    capability: older.capability,
    decision: older.decision,
    outcome: older.outcome,
    resource: older.resource,
    details: older.details,
    timestamp: older.timestamp,
  });
  for (const entry of copy) {
    assert.deepEqual(Object.keys(entry), [
      "action",
      "capability",
      "decision",
      "outcome",
      "resource",
      "details",
      "timestamp",
    ]);
  }
  assert.doesNotMatch(
    JSON.stringify(copy),
    /uidAna|identity-platform|entry-|audit-ana|a{64}|bob/u,
  );
});

test("a person with more than a page of entries is copied and deleted whole, in commits of at most 500", async () => {
  const { documents, operational } = useRecordingStore();
  for (let index = 0; index < 1_203; index += 1) {
    await saveEntry(operational, {
      action: "image.read",
      resource: `photo-${index}.jpg`,
      sessionId: "sess-ana-big",
    });
  }
  await saveEntry(operational, { resource: "bob-1", sessionId: "sess-bob-1" });
  await saveEntry(operational, {
    resource: "bob-2",
    ownerId: BOB.memoryOwnerId,
  });

  const copy = await listAuditEntriesForExport({ sessionIds: ["sess-ana-big"] });
  assert.equal(copy.length, 1_203);

  documents.queries.length = 0;
  assert.equal(
    await deleteAuditEntriesFor({ sessionIds: ["sess-ana-big"] }),
    1_203,
  );
  // A chat is read whole first (is it shared?), then deleted: one exact
  // filter per query, in id order, a page of 500 at a time.
  assert.equal(documents.queries.length, 6);
  for (const query of documents.queries) {
    assert.equal(query.collection, AUDIT_COLLECTION);
    assert.deepEqual(query.filters, [
      { field: "sessionId", value: "sess-ana-big" },
    ]);
    assert.deepEqual(query.orderBy, { field: "__name__", direction: "ASCENDING" });
    assert.ok(query.limit <= 1_000);
  }
  for (const start of [0, 3]) {
    assert.equal(documents.queries[start].startAfterId, undefined);
    assert.ok(documents.queries[start + 1].startAfterId);
    assert.ok(documents.queries[start + 2].startAfterId);
  }
  assert.ok(documents.commits.every((size) => size <= 500));
  assert.deepEqual(
    (await allEntries()).map(({ resource }) => resource).sort(),
    ["bob-1", "bob-2"],
  );
});

test("store reads and deletes for one person take one exact person field", async () => {
  const { operational } = useRecordingStore();
  await assert.rejects(
    () => operational.deleteAuditEntriesBy("details", "x"),
    { code: "AUDIT_INVALID_QUERY" },
  );
  await assert.rejects(
    () => operational.deleteAuditEntriesBy("sessionId", "   "),
    { code: "AUDIT_INVALID_QUERY" },
  );
  await assert.rejects(
    () => operational.listAuditEntriesBy("ownerId", ""),
    { code: "AUDIT_INVALID_QUERY" },
  );
  await assert.rejects(
    () => operational.removeAuditEntriesBefore("not a time"),
    { code: "AUDIT_INVALID_QUERY" },
  );
});

test("the cleanup removes entries older than a year, 20 batches of 50 per run", async () => {
  assert.equal(AUDIT_RETENTION_DAYS, 365);
  const { documents, operational } = useRecordingStore();
  // The real clock, as the call with no arguments below uses it.
  const now = Date.now();
  const daysAgo = (days) => new Date(now - days * DAY_MS).toISOString();
  for (let index = 0; index < 1_100; index += 1) {
    await saveEntry(operational, {
      timestamp: daysAgo(400),
      resource: `old-${index}`,
      sessionId: `sess-${index % 7}`,
    });
  }
  for (let index = 0; index < 5; index += 1) {
    await saveEntry(operational, { timestamp: daysAgo(364), resource: "young" });
    await saveEntry(operational, { timestamp: daysAgo(0), resource: "today" });
  }

  assert.equal(await removeExpiredAuditEntries({ now }), 1_000);
  const cutoff = daysAgo(365);
  assert.equal(documents.queries.length, 20);
  for (const query of documents.queries) {
    assert.deepEqual(query, {
      collection: AUDIT_COLLECTION,
      filters: [{ field: "timestamp", op: "LESS_THAN", value: cutoff }],
      limit: 50,
    });
  }
  assert.ok(documents.commits.every((size) => size <= 50));

  // The rest goes at the next run; then nothing is left to remove.
  assert.equal(await removeExpiredAuditEntries({ now: new Date(now) }), 100);
  assert.equal(await removeExpiredAuditEntries({ now: () => now }), 0);
  const left = await allEntries();
  assert.equal(left.length, 10);
  assert.ok(left.every(({ resource }) => ["young", "today"].includes(resource)));

  // The timer calls it with no arguments.
  assert.equal(await removeExpiredAuditEntries(), 0);
});

test("a keeping time under a day falls back to a year; a shorter one in days works", async () => {
  const { operational } = useRecordingStore();
  const now = Date.parse("2026-12-03T10:00:00.000Z");
  await saveEntry(operational, {
    timestamp: new Date(now - 31 * DAY_MS).toISOString(),
    resource: "month-old",
  });
  for (const maxAgeDays of [0, -5, Number.NaN, "abc", 0.5]) {
    assert.equal(await removeExpiredAuditEntries({ now, maxAgeDays }), 0);
  }
  assert.equal(await removeExpiredAuditEntries({ now, maxAgeDays: 30 }), 1);
  assert.equal((await allEntries()).length, 0);
});

test("the cleanup never throws and logs one line when the log fails", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  let calls = 0;
  setFirestoreAuditStoreForTests({
    async removeAuditEntriesBefore() {
      calls += 1;
      if (calls === 1) return 50;
      const error = new Error("Firestore down: secret detail");
      error.code = "FIRESTORE_UNAVAILABLE";
      throw error;
    },
  });
  assert.equal(await removeExpiredAuditEntries(), 50);
  assert.equal(errors.mock.callCount(), 1);
  assert.doesNotMatch(
    JSON.stringify(errors.mock.calls[0].arguments),
    /secret detail/u,
  );

  setFirestoreAuditStoreForTests({});
  assert.equal(await removeExpiredAuditEntries(), 0);
  assert.equal(errors.mock.callCount(), 1);
});

test("account deletion and the copy fail loudly when the log cannot be reached", async () => {
  const failure = Object.assign(new Error("Firestore down"), {
    code: "FIRESTORE_UNAVAILABLE",
  });
  setFirestoreAuditStoreForTests({
    async deleteAuditEntriesBy() {
      throw failure;
    },
    async listAuditEntriesBy() {
      throw failure;
    },
  });
  const ids = auditIdentifiersFor(ANA, ["sess-ana-1", "sess-ana-2"]);
  await assert.rejects(() => deleteAuditEntriesFor(ids), failure);
  await assert.rejects(() => listAuditEntriesForExport(ids), failure);
});

test("without a persistent log the in-memory entries follow the same rules", async () => {
  process.env.NODE_ENV = "production";
  process.env.PERSISTENCE_BACKEND = "local";
  await writeMemberLog(ANA, "sess-ana-1", "ana");
  await writeMemberLog(BOB, "sess-bob-1", "bob");
  await writeOthers();
  const total = (await allEntries()).length;
  assert.equal(total, 2 * MEMBER_LOG_SIZE + 4);
  const ids = auditIdentifiersFor(ANA, [
    "sess-ana-1",
    "sess-ana-1-panel",
    "primary-user",
    BOB.memoryOwnerId,
  ]);

  const copy = await listAuditEntriesForExport(ids);
  assert.equal(copy.length, MEMBER_LOG_SIZE);
  assert.doesNotMatch(JSON.stringify(copy), /bob|owner-draft/u);

  assert.equal(await deleteAuditEntriesFor(ids), MEMBER_LOG_SIZE);
  const left = await allEntries();
  assert.equal(left.length, total - MEMBER_LOG_SIZE);
  assert.doesNotMatch(JSON.stringify(left), /uidAna|ana-/u);

  assert.equal(await removeExpiredAuditEntries(), 0);
  assert.equal(
    await removeExpiredAuditEntries({ now: Date.now() + 400 * DAY_MS }),
    left.length,
  );
  assert.equal((await allEntries()).length, 0);
});
