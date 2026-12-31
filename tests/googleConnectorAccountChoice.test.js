import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import express from "express";
import request from "supertest";
import {
  createSession,
  GOOGLE_MEMBER_SCOPES,
  GOOGLE_EXTRA_SCOPES,
  chooseGoogleConnectorAccount,
  listGoogleConnectorAccounts,
  revokeGoogleConnectorAccount,
  getLatestGoogleSessionId,
  GOOGLE_CONNECTOR_CHOICE_GUIDANCE,
  googleConnectionFor,
  accountGoogleSession,
  restoreGoogleSignInConnection,
  resetGoogleSessionsForTests,
  setFirestoreGoogleSessionStoreForTests,
  googleAccountKey,
  hasSession,
  finishGoogleConnection,
  googleFetch,
  listDriveFiles,
  listGoogleCalendarEvents,
  decryptGoogleSession,
  encryptGoogleSession,
} from "../src/services/googleDriveService.js";
import { createFirestoreOAuthSessionStore } from "../src/services/firestoreOAuthSessionStore.js";
import { createGoogleConnectorAccountRouter } from "../src/routes/googleDriveRouter.js";
import {
  prepareGmailDraftSend,
  confirmGoogleAction,
} from "../src/services/googleActionService.js";

const owner = { memoryOwnerId: "primary-user", role: "owner" },
  member = { memoryOwnerId: "other-member", role: "member" };
const baseScopes = [...GOOGLE_MEMBER_SCOPES, GOOGLE_EXTRA_SCOPES.youtube].join(
  " ",
);
function grant(name, sub, email, scope = baseScopes, extra = {}) {
  return {
    access_token: "synthetic-" + name,
    refresh_token: "synthetic-refresh-" + name,
    expires_in: 3600,
    scope,
    id_token: [
      "a",
      Buffer.from(
        JSON.stringify({
          iss: "accounts.google.com",
          aud: "test-client",
          sub,
          email,
          email_verified: true,
        }),
      ).toString("base64url"),
      "s",
    ].join("."),
    ...extra,
  };
}
process.env.GOOGLE_CLIENT_ID = "test-client";
process.env.GOOGLE_CLIENT_SECRET = "synthetic-secret";
process.env.GOOGLE_REDIRECT_URI = "https://cloudaicore.com/api/google/callback";
process.env.GOOGLE_SESSION_ENCRYPTION_KEY = "synthetic-encryption-key";
process.env.MEMORY_OWNER_ID = owner.memoryOwnerId;
process.env.PERSISTENCE_BACKEND = "firestore";
function fixture() {
  resetGoogleSessionsForTests();
  const records = new Map(),
    writes = [],
    key = (c, id) => c + "/" + id;
  let rev = 0,
    hook = null,
    readHook = null;
  function put(c, id, data) {
    records.set(key(c, id), {
      id,
      data: structuredClone(data),
      updateTime: new Date(
        Date.parse("2026-12-28T12:00:00Z") + ++rev,
      ).toISOString(),
    });
  }
  const docStore = {
    backend: "firestore",
    async get(c, id) {
      if (readHook) {
        const fn = readHook;
        readHook = null;
        await fn(c, id);
      }
      return structuredClone(records.get(key(c, id)) || null);
    },
    async set(c, id, data, opts = {}) {
      return docStore.commitOperations([
        { type: "set", collection: c, id, data, ...opts },
      ]);
    },
    async delete(c, id, opts = {}) {
      return docStore.commitOperations([
        { type: "delete", collection: c, id, ...opts },
      ]);
    },
    async query(c, opts) {
      assert.ok(opts.filters?.length, "bounded indexed query");
      return [...records.entries()]
        .filter(
          ([name, row]) =>
            name.startsWith(c + "/") &&
            opts.filters.every(
              (filter) => row.data[filter.field] === filter.value,
            ),
        )
        .slice(0, opts.limit)
        .map(([, row]) => structuredClone(row));
    },
    async commitOperations(ops) {
      if (hook) {
        const run = hook;
        hook = null;
        await run();
      }
      for (const op of ops) {
        const current = records.get(key(op.collection, op.id));
        if (
          (op.createOnly && current) ||
          (op.updateTime && current?.updateTime !== op.updateTime)
        )
          throw Error("conflict");
      }
      writes.push(structuredClone(ops));
      for (const op of ops)
        if (op.type === "set") put(op.collection, op.id, op.data);
        else if (op.type === "delete")
          records.delete(key(op.collection, op.id));
    },
  };
  const store = createFirestoreOAuthSessionStore({
    provider: "google",
    documentStore: docStore,
  });
  setFirestoreGoogleSessionStoreForTests(store);
  return {
    store,
    docStore,
    records,
    writes,
    beforeCommit(fn) {
      hook = fn;
    },
    beforeRead(fn) {
      readHook = fn;
    },
    deleteGrant(id) {
      records.delete(key(store.collection, id));
    },
  };
}
async function twoAccounts() {
  const f = fixture(),
    a = await createSession(
      grant("personal", "subject-a", "personal@example.test"),
      owner,
    ),
    b = await createSession(
      grant("company", "subject-b", "company@example.test"),
      owner,
    );
  return { ...f, a, b };
}
const pick = async (label) => {
  const view = await listGoogleConnectorAccounts(owner);
  return {
    choiceId: view.candidates.find((c) => c.label.startsWith(label)).choiceId,
    expectedRevision: view.revision,
    consent: true,
  };
};

test("owner chooses precise personal grant, preserves two browser accounts, no credentials exposed", async () => {
  const f = await twoAccounts();
  const other = await createSession(
    grant("foreign", "subject-c", "foreign@example.test"),
    member,
  );
  await createSession(
    grant(
      "save",
      "subject-a",
      "personal@example.test",
      "openid email " + GOOGLE_EXTRA_SCOPES.save,
    ),
    owner,
    { linkedKind: "save" },
  );
  await assert.rejects(getLatestGoogleSessionId(), {
    code: "GOOGLE_RESTORE_INCOMPLETE", message: GOOGLE_CONNECTOR_CHOICE_GUIDANCE,
  });
  const view = await listGoogleConnectorAccounts(owner);
  assert.equal(view.state, "unset");
  assert.equal(view.candidates.length, 2);
  assert.doesNotMatch(
    JSON.stringify(view),
    /synthetic-refresh|subject-a|personal@example.test|foreign@example.test/,
  );
  assert.ok(
    !JSON.stringify(view).includes(f.a) &&
      !JSON.stringify(view).includes(f.b) &&
      !JSON.stringify(view).includes(other),
  );
  await chooseGoogleConnectorAccount(owner, await pick("per"));
  assert.equal(await getLatestGoogleSessionId(), f.a);
  assert.equal((await accountGoogleSession(f.b, owner)).id, f.b);
  await assert.rejects(accountGoogleSession("", owner), {
    code: "GOOGLE_RESTORE_INCOMPLETE", message: "Избери Google профила си отново, за да потвърдим връзката.",
  });
  assert.ok(await googleConnectionFor(f.b, owner));
  assert.ok(await googleConnectionFor(other, member));
  const fence = await f.store.getConsentState(
    googleAccountKey(owner.memoryOwnerId),
  );
  assert.deepEqual(fence.entries, {});
  assert.equal(f.writes.at(-1).length, 2);
  assert.equal(f.writes.at(-1).filter((x) => x.type === "verify")[0].id, f.a);
  assert.equal(f.writes.at(-1).filter((x) => x.type === "set").length, 1);
});
test("switch and connector-only revoke preserve grants; no automatic fallback", async () => {
  const f = await twoAccounts();
  await chooseGoogleConnectorAccount(owner, await pick("per"));
  const stale = await pick("per");
  await chooseGoogleConnectorAccount(owner, await pick("com"));
  assert.equal(await getLatestGoogleSessionId(), f.b);
  await assert.rejects(chooseGoogleConnectorAccount(owner, stale), {
    code: "GOOGLE_RESTORE_INCOMPLETE",
  });
  const current = await listGoogleConnectorAccounts(owner);
  await revokeGoogleConnectorAccount(owner, {
    expectedRevision: current.revision,
    consent: true,
  });
  await assert.rejects(getLatestGoogleSessionId(), {
    code: "GOOGLE_RESTORE_INCOMPLETE",
  });
  assert.ok(await googleConnectionFor(f.a, owner));
  assert.ok(await googleConnectionFor(f.b, owner));
  f.deleteGrant(f.b);
  await assert.rejects(getLatestGoogleSessionId(), {
    code: "GOOGLE_RESTORE_INCOMPLETE",
  });
  await chooseGoogleConnectorAccount(owner, await pick("per"));
  assert.equal(await getLatestGoogleSessionId(), f.a);
});
test("selected exact grant deletion and concurrent selection CAS never choose another account", async () => {
  const f = await twoAccounts();
  const candidate = await pick("per");
  f.beforeCommit(() => f.deleteGrant(f.a));
  await assert.rejects(chooseGoogleConnectorAccount(owner, candidate), {
    code: "GOOGLE_RESTORE_INCOMPLETE",
  });
  assert.equal((await listGoogleConnectorAccounts(owner)).state, "unset");
  await chooseGoogleConnectorAccount(owner, await pick("com"));
  f.deleteGrant(f.b);
  await assert.rejects(getLatestGoogleSessionId(), {
    code: "GOOGLE_RESTORE_INCOMPLETE",
  });
});
test("same exact subject renewal carries selection, partial denial stays unavailable, other login never selects", async () => {
  const f = await twoAccounts();
  await chooseGoogleConnectorAccount(owner, await pick("per"));
  await createSession(
    grant("new-company", "subject-b", "company@example.test"),
    owner,
  );
  assert.equal(await getLatestGoogleSessionId(), f.a);
  const old = await f.store.getVersion(f.a);
  const next = await createSession(
    grant("renew-personal", "subject-a", "personal@example.test"),
    owner,
    { previousId: f.a, previousVersion: old.updateTime },
  );
  assert.equal(await getLatestGoogleSessionId(), next);
  const nextVersion = await f.store.getVersion(next);
  const partial = await createSession(
    grant("denied", "subject-a", "personal@example.test", "openid email"),
    owner,
    {
      establishFence: true,
      previousId: next,
      previousVersion: nextVersion.updateTime,
    },
  );
  assert.ok(partial);
  assert.equal((await listGoogleConnectorAccounts(owner)).selectedGrantState, "no-data-scope");
  await assert.rejects(getLatestGoogleSessionId(), {
    code: "GOOGLE_RESTORE_INCOMPLETE",
  });
  assert.equal(await googleConnectionFor(next, owner), null);
  assert.ok(await googleConnectionFor(f.b, owner));
});
test("member, consumer host, wrong origin, wrong item, no consent and stale candidate denied", async () => {
  const f = await twoAccounts();
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.owner = req.get("x-member") ? member : owner;
    next();
  });
  app.use(
    "/api/google/connector-account",
    createGoogleConnectorAccountRouter(),
  );
  const path = "/api/google/connector-account";
  await request(app).get(path).set("Host", "novariumai.com").expect(403);
  await request(app)
    .get(path)
    .set("Host", "cloudaicore.com")
    .set("x-member", "1")
    .expect(403);
  const view = await request(app)
    .get(path)
    .set("Host", "cloudaicore.com")
    .expect(200);
  assert.equal(view.headers["cache-control"], "no-store");
  const body = {
    choiceId: view.body.candidates[0].choiceId,
    expectedRevision: view.body.revision,
    consent: true,
  };
  await request(app)
    .post(path)
    .set("Host", "cloudaicore.com")
    .set("Origin", "https://evil.test")
    .send(body)
    .expect(403);
  await request(app)
    .post(path)
    .set("Host", "cloudaicore.com")
    .set("Origin", "https://cloudaicore.com")
    .send({ ...body, ownerId: "other" })
    .expect(400);
  await request(app)
    .post(path)
    .set("Host", "novariumai.com")
    .set("Origin", "https://novariumai.com")
    .send(body)
    .expect(403);
  await request(app)
    .post(path)
    .set("Host", "cloudaicore.com")
    .set("Origin", "https://cloudaicore.com")
    .send({ ...body, consent: false })
    .expect(400);
  await request(app)
    .post(path)
    .set("Host", "cloudaicore.com")
    .set("Origin", "https://cloudaicore.com")
    .send(body)
    .expect(200);
  await assert.rejects(listGoogleConnectorAccounts(member), {
    code: "OWNER_ONLY",
  });
});
test("Google write confirmation prepared under first selection cannot execute after switch", async () => {
  const f = await twoAccounts();
  await chooseGoogleConnectorAccount(owner, await pick("per"));
  let confirmation;
  await prepareGmailDraftSend(
    {
      ownerId: owner.memoryOwnerId,
      googleSessionId: await getLatestGoogleSessionId(),
      sessionId: "synthetic",
      draftId: "d",
    },
    {
      getDraft: async () => ({
        id: "d",
        messageId: "m",
        to: "fake@example.test",
        subject: "test",
      }),
      createConfirmation: async (input) =>
        (confirmation = {
          ...input,
          id: "confirm",
          expiresAt: Date.now() + 1000,
        }),
    },
  );
  await chooseGoogleConnectorAccount(owner, await pick("com"));
  await assert.rejects(
    confirmGoogleAction(
      {
        ownerId: owner.memoryOwnerId,
        googleSessionId: await getLatestGoogleSessionId(),
        sessionId: "synthetic",
        confirmationId: "confirm",
      },
      {
        validateConfirmation: async () => confirmation,
        consumeConfirmation: async () => assert.fail("consumed"),
        sendDraft: async () => assert.fail("sent"),
      },
    ),
    { code: "GOOGLE_ACTION_SESSION_MISMATCH" },
  );
});

test("real Firestore adapter verifies selected grant version and creates/updates only the consent metadata", async () => {
  const { createFirestoreDocumentStore, decodeFirestoreFields } =
    await import("../src/services/firestoreDocumentStore.js");
  const env = {
    GOOGLE_CLOUD_PROJECT: "synthetic-choice-test",
    FIRESTORE_DATABASE_ID: "(default)",
  };
  const calls = [],
    version = "2026-12-28T12:00:00.001Z",
    stateVersion = "2026-12-28T12:00:00.002Z";
  const prefix =
    "projects/synthetic-choice-test/databases/(default)/documents/";
  let changed = false;
  const response = (data, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  const db = createFirestoreDocumentStore({
    env,
    fetchImpl: async (url, opts = {}) => {
      if (String(url).includes("metadata.google.internal"))
        return response({ access_token: "synthetic", expires_in: 3600 });
      const body = opts.body ? JSON.parse(opts.body) : null,
        method = String(url).split(":").at(-1);
      calls.push({ method, body });
      if (method === "beginTransaction") return response({ transaction: "TX" });
      if (method === "batchGet")
        return response([
          {
            found: {
              name: body.documents[0],
              updateTime: changed ? stateVersion : version,
            },
          },
        ]);
      if (method === "commit") return response({ writeResults: [{}] });
      if (method === "rollback") return response({});
      assert.fail("unexpected synthetic REST action");
    },
  });
  const store = createFirestoreOAuthSessionStore({
    provider: "google",
    env,
    documentStore: db,
  });
  const key = "a".repeat(32),
    id = "b".repeat(32),
    subject = "c".repeat(64);
  const choice = {
      state: "selected",
      subjectKey: subject,
      sessionId: id,
      updatedAt: version,
    },
    candidate = { id, updateTime: version };
  await store.setConnectorChoice(key, {}, choice, undefined, candidate);
  const first = calls.find((x) => x.method === "commit").body;
  assert.equal(first.transaction, "TX");
  assert.equal(first.writes.length, 1);
  assert.deepEqual(first.writes[0].currentDocument, { exists: false });
  assert.equal(
    first.writes[0].update.name,
    prefix + store.collection + "/consent." + key,
  );
  assert.deepEqual(
    decodeFirestoreFields(first.writes[0].update.fields).connectorChoice,
    choice,
  );
  assert.deepEqual(calls.find((x) => x.method === "batchGet").body.documents, [
    prefix + store.collection + "/" + id,
  ]);
  await store.setConnectorChoice(key, {}, choice, stateVersion, candidate);
  assert.deepEqual(
    calls.filter((x) => x.method === "commit").at(-1).body.writes[0]
      .currentDocument,
    { updateTime: stateVersion },
  );
  changed = true;
  const committed = calls.filter((x) => x.method === "commit").length;
  await assert.rejects(
    store.setConnectorChoice(key, {}, choice, stateVersion, candidate),
  );
  assert.equal(calls.filter((x) => x.method === "commit").length, committed);
  assert.equal(calls.at(-1).method, "rollback");
});

test("race: another selection or revoke between read and connector lookup does not choose stale grant", async () => {
  const f = await twoAccounts();
  await chooseGoogleConnectorAccount(owner, await pick("per"));
  const view = await listGoogleConnectorAccounts(owner);
  // Trigger revoke as the exact selected row is first read.
  let reads = 0;
  const original = f.docStore.get;
  f.docStore.get = async (c, id) => {
    if (id === f.a && ++reads === 1) {
      await revokeGoogleConnectorAccount(owner, {
        expectedRevision: view.revision,
        consent: true,
      });
    }
    return original(c, id);
  };
  await assert.rejects(getLatestGoogleSessionId(), {
    code: "GOOGLE_RESTORE_INCOMPLETE",
  });
  assert.equal((await listGoogleConnectorAccounts(owner)).state, "blocked");
});

// Stage12C reconstruction: fully synthetic encrypted grants and token responses.
const subjectHash = sub => createHash("sha256").update(JSON.stringify(["test-client", sub])).digest("hex");
const ownerKey = () => googleAccountKey(owner.memoryOwnerId);
const withoutYoutube = baseScopes.split(/\s+/u).filter(scope => scope !== GOOGLE_EXTRA_SCOPES.youtube).join(" ");
const tokenWithClaims = (overrides = {}) => ["a", Buffer.from(JSON.stringify({
  iss: "accounts.google.com", aud: "test-client", sub: "subject-a", email: "personal@example.test", email_verified: true, ...overrides,
})).toString("base64url"), "s"].join(".");
async function grantSnapshot(f, id) { const row = await f.store.getVersion(id); return { row, grant: decryptGoogleSession(row.payload) }; }
async function replaceGrant(f, id, patch) {
  const { row, grant } = await grantSnapshot(f, id);
  await f.store.set(id, encryptGoogleSession({ ...grant, ...patch }), { updateTime: row.updateTime });
}
async function selectTemporaryForFixture(f, id, sub) {
  const row = await f.store.getVersion(id);
  await f.store.setConnectorChoice(ownerKey(), {}, { state: "selected", subjectKey: subjectHash(sub), sessionId: id, updatedAt: new Date().toISOString() }, undefined, { id, updateTime: row.updateTime });
}
const tokenReply = data => Response.json(data);
const selectedView = () => listGoogleConnectorAccounts(owner);
const requirePending = () => assert.rejects(getLatestGoogleSessionId(), { code: "GOOGLE_RESTORE_INCOMPLETE" });
const readCalendar = (id, fetchImpl) => googleFetch(id, "https://www.googleapis.com/calendar/v3/calendars/primary/events", {}, fetchImpl, "Calendar");

test("existing temporary selected grant expires honestly; explicit same verified subject durable choice only", async t => {
  let clock = Date.parse("2026-12-29T00:00:00Z");
  t.mock.method(Date, "now", () => clock);
  const f = fixture();
  const temporary = await createSession(grant("temporary", "subject-a", "personal@example.test", baseScopes, { refresh_token: null, expires_in: 3600 }), owner);
  const durable = await createSession(grant("durable", "subject-a", "personal@example.test"), owner);
  const other = await createSession(grant("other", "subject-b", "company@example.test"), owner);
  await selectTemporaryForFixture(f, temporary, "subject-a");
  let view = await selectedView();
  assert.equal(view.selectedGrantState, "temporary"); assert.equal(view.selectedValid, true);
  assert.equal(view.selectedExpiresAt, "2026-12-29T01:00:00.000Z");
  assert.equal(await getLatestGoogleSessionId(), temporary);
  const temporaryChoice = view.candidates.find(row => row.selected);
  assert.equal(temporaryChoice.refreshability, "access-only");
  const writes = f.writes.length;
  await assert.rejects(chooseGoogleConnectorAccount(owner, { choiceId: temporaryChoice.choiceId, expectedRevision: view.revision, consent: true }), { code: "GOOGLE_CONNECTOR_TEMPORARY_GRANT" });
  assert.equal(f.writes.length, writes);
  clock += 3540_000;
  view = await selectedView();
  assert.equal(view.selectedGrantState, "refresh-window"); assert.equal(view.selectedValid, false);
  await requirePending();
  clock += 61_000;
  view = await selectedView();
  assert.equal(view.selectedGrantState, "expired-access-only"); assert.equal(view.selectedValid, false);
  const durableChoice = view.candidates.find(row => row.sameVerifiedSubject);
  assert.equal(durableChoice.refreshability, "refresh-token-present"); assert.equal(durableChoice.selected, false);
  assert.equal(view.candidates.find(row => row.label.startsWith("com")).sameVerifiedSubject, false);
  await requirePending();
  await chooseGoogleConnectorAccount(owner, { choiceId: durableChoice.choiceId, expectedRevision: view.revision, consent: true });
  assert.equal(await getLatestGoogleSessionId(), durable);
  assert.ok(await googleConnectionFor(other, owner));
});

test("new persistent selection rejects access-only even when same email other verified subject is durable", async () => {
  const f = fixture();
  await createSession(grant("temporary", "subject-a", "same@example.test", baseScopes, { refresh_token: " " }), owner);
  await createSession(grant("durable", "subject-b", "same@example.test"), owner);
  const view = await selectedView();
  const temporary = view.candidates.find(row => row.refreshability === "access-only");
  assert.ok(temporary); assert.equal(view.candidates.length, 2);
  const before = f.writes.length;
  await assert.rejects(chooseGoogleConnectorAccount(owner, { choiceId: temporary.choiceId, expectedRevision: view.revision, consent: true }), { code: "GOOGLE_CONNECTOR_TEMPORARY_GRANT" });
  assert.equal(f.writes.length, before);
  await requirePending();
});

test("normal exact selected refresh rotates tokens, preserves omitted identity, and persists pure narrower scope", async () => {
  const f = await twoAccounts();
  await chooseGoogleConnectorAccount(owner, await pick("per"));
  await replaceGrant(f, f.a, { expiresAt: Date.now() - 1 });
  const prior = await grantSnapshot(f, f.a);
  const calls = [];
  await readCalendar(await getLatestGoogleSessionId(), async (url, init) => {
    calls.push(url);
    if (calls.length === 1) return tokenReply({ access_token: "synthetic-rotated-access", refresh_token: "synthetic-rotated-refresh", expires_in: 3600, scope: withoutYoutube });
    assert.equal(init.headers.Authorization, "Bearer synthetic-rotated-access"); return Response.json({ items: [] });
  });
  const after = await grantSnapshot(f, f.a);
  assert.equal(calls.length, 2);
  assert.equal(after.grant.id_token, prior.grant.id_token);
  assert.equal(after.grant.scope, withoutYoutube);
  assert.equal(after.grant.refresh_token, "synthetic-rotated-refresh");
  assert.equal((await selectedView()).selectedGrantState, "refresh-token-present");
  assert.equal(await getLatestGoogleSessionId(), f.a);
  assert.ok(await googleConnectionFor(f.b, owner));
});

test("exact owner Calendar read refreshes once after transient failure, with no consent loss or cross-profile fallback", async () => {
  const failures = [
    () => Response.json({ error: "temporarily_unavailable" }, { status: 503 }),
    () => Response.json({ error: "server_error" }, { status: 429 }),
    () => Response.json({ error: "invalid_client" }, { status: 400 }),
    () => Response.json({ error: "invalid-grant" }, { status: 400 }),
    () => Response.json(null),
    () => Response.json({ access_token: " " }),
    () => { throw new Error("synthetic transport failure; never expose raw provider exception"); },
  ];
  for (const fail of failures) {
    const f = await twoAccounts();
    await chooseGoogleConnectorAccount(owner, await pick("per"));
    await replaceGrant(f, f.a, { expiresAt: Date.now() - 1 });
    const before = await f.store.getVersion(f.a);
    const otherBefore = await f.store.getVersion(f.b);
    const sessionId = await getLatestGoogleSessionId();
    let failedCalls = 0;
    await assert.rejects(listGoogleCalendarEvents(sessionId, 1, 1, async url => {
      failedCalls++;
      assert.equal(url, "https://oauth2.googleapis.com/token");
      return fail();
    }), { code: "GOOGLE_RESTORE_INCOMPLETE", status: 503 });
    assert.equal(failedCalls, 1);
    assert.deepEqual(await f.store.getVersion(f.a), before);
    assert.deepEqual(await f.store.getVersion(f.b), otherBefore);
    assert.equal((await selectedView()).selectedGrantState, "refresh-token-present");
    assert.equal(await getLatestGoogleSessionId(), f.a);
    const calls = [];
    const events = await listGoogleCalendarEvents(f.a, 1, 1, async (url, init) => {
      calls.push(url);
      if (calls.length === 1) {
        assert.equal(url, "https://oauth2.googleapis.com/token");
        assert.equal(new URLSearchParams(init.body).get("grant_type"), "refresh_token");
        return tokenReply({ access_token: "synthetic-recovered", expires_in: 3600 });
      }
      assert.match(url, /^https:\/\/www\.googleapis\.com\/calendar\/v3\/calendars\/primary\/events\?/u);
      assert.equal(init.headers.Authorization, "Bearer synthetic-recovered");
      return Response.json({ items: [{ id: "synthetic-event", summary: "Synthetic event" }] });
    });
    assert.equal(calls.length, 2);
    assert.equal(events[0].id, "synthetic-event");
    assert.equal((await grantSnapshot(f, f.a)).grant.id_token, decryptGoogleSession(before.payload).id_token);
    assert.equal((await grantSnapshot(f, f.a)).grant.refresh_token, decryptGoogleSession(before.payload).refresh_token);
    assert.equal((await grantSnapshot(f, f.a)).grant.scope, decryptGoogleSession(before.payload).scope);
    assert.deepEqual(await f.store.getVersion(f.b), otherBefore);
    assert.equal(await googleConnectionFor(f.a, member), null);
  }
});

test("explicit refresh identity mismatch and malformed subject/azp never persists or uses bearer", async () => {
  const cases = [
    { iss: "https://wrong.invalid" }, { aud: "wrong-client" }, { sub: "different" }, { azp: "wrong-client" },
    { azp: false }, { azp: "" }, { azp: null }, { azp: 0 }, { sub: 123 }, { sub: "" }, { sub: "   " },
  ];
  for (const claims of cases) {
    const f = await twoAccounts();
    await chooseGoogleConnectorAccount(owner, await pick("per"));
    await replaceGrant(f, f.a, { expiresAt: Date.now() - 1 });
    const before = await f.store.getVersion(f.a); let calls = 0;
    await assert.rejects(readCalendar(f.a, async () => {
      calls++; return tokenReply({ access_token: "synthetic-bad", id_token: tokenWithClaims(claims) });
    }), { code: "GOOGLE_ACCOUNT_MISMATCH" });
    assert.equal(calls, 1); assert.deepEqual(await f.store.getVersion(f.a), before);
  }
});

test("an explicitly empty, null or non-string refresh identity cannot replace an omitted identity", async () => {
  for (const id_token of ["", null, 123, false, [tokenWithClaims({})]]) {
    const f = await twoAccounts();
    await chooseGoogleConnectorAccount(owner, await pick("per"));
    await replaceGrant(f, f.a, { expiresAt: Date.now() - 1 });
    const before = await f.store.getVersion(f.a); let calls = 0;
    await assert.rejects(readCalendar(f.a, async () => {
      calls++; return tokenReply({ access_token: "synthetic-bad", id_token });
    }), { code: "GOOGLE_ACCOUNT_MISMATCH" });
    assert.equal(calls, 1); assert.deepEqual(await f.store.getVersion(f.a), before);
  }
});

test("invalid grant or concurrent exact deletion during refresh never rebinds another grant", async () => {
  for (const removed of [false, true]) {
    const f = await twoAccounts();
    await chooseGoogleConnectorAccount(owner, await pick("per"));
    const otherSame = await createSession(grant("same-subject", "subject-a", "personal@example.test"), owner);
    await replaceGrant(f, f.a, { expiresAt: Date.now() - 1 });
    let calls = 0;
    await assert.rejects(readCalendar(f.a, async () => {
      calls++;
      if (removed) { f.deleteGrant(f.a); return tokenReply({ access_token: "synthetic-rotated", expires_in: 3600 }); }
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }), removed ? { code: "GOOGLE_SESSION_PERSISTENCE_FAILED" } : {
      code: "REFRESH_FAILED", status: 401,
      message: "Google отхвърли запазеното разрешение. Свържи отново същия Google профил.",
    });
    assert.equal(calls, 1); assert.equal(await f.store.getVersion(f.a), null);
    const view = await selectedView(); assert.equal(view.selectedGrantState, "missing");
    assert.equal(view.candidates.find(row => row.sameVerifiedSubject).selected, false);
    await requirePending(); assert.ok(await googleConnectionFor(f.b, owner)); assert.ok(await googleConnectionFor(otherSame, owner));
  }
});

test("a deleted selected grant can be reauthorized explicitly by the same verified subject, without switching the connector", async () => {
  const f = await twoAccounts();
  await chooseGoogleConnectorAccount(owner, await pick("per"));
  await replaceGrant(f, f.a, { expiresAt: Date.now() - 1 });
  const otherBefore = await f.store.getVersion(f.b);
  let calls = 0;
  await assert.rejects(listGoogleCalendarEvents(await getLatestGoogleSessionId(), 1, 1, async url => {
    calls++;
    assert.equal(url, "https://oauth2.googleapis.com/token");
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  }), {code: "REFRESH_FAILED", status: 401});
  assert.equal(calls, 1);
  assert.equal(await f.store.getVersion(f.a), null);
  await requirePending();
  const forbidden = () => assert.fail("fresh verified code grant must not refresh another grant");
  await assert.rejects(restoreGoogleSignInConnection(grant("wrong", "subject-c", "personal@example.test"), owner, { fetchImpl: forbidden }), {code: "GOOGLE_ACCOUNT_MISMATCH"});
  const fresh = await restoreGoogleSignInConnection(grant("reauthorized", "subject-a", "personal@example.test"), owner, { fetchImpl: forbidden });
  assert.notEqual(fresh, f.a);
  const view = await selectedView();
  assert.equal(view.selectedGrantState, "missing");
  assert.equal(view.selectedValid, false);
  await requirePending();
  const same = view.candidates.find(row => row.sameVerifiedSubject);
  assert.ok(same);
  assert.equal(same.selected, false);
  await chooseGoogleConnectorAccount(owner, { choiceId: same.choiceId, expectedRevision: view.revision, consent: true });
  assert.equal(await getLatestGoogleSessionId(), fresh);
  const events = await listGoogleCalendarEvents(fresh, 1, 1, async (url, init) => {
    calls++;
    assert.match(url, /^https:\/\/www\.googleapis\.com\/calendar\/v3\/calendars\/primary\/events\?/u);
    assert.equal(init.headers.Authorization, "Bearer synthetic-reauthorized");
    return Response.json({ items: [{ id: "synthetic-restored" }] });
  });
  assert.equal(events[0].id, "synthetic-restored");
  assert.equal(calls, 2);
  assert.deepEqual(await f.store.getVersion(f.b), otherBefore);
  assert.equal(await googleConnectionFor(fresh, member), null);
});

test("concurrent owner selection revoke prevents same-subject recovery from stale selection", async () => {
  const f = await twoAccounts();
  await chooseGoogleConnectorAccount(owner, await pick("per"));
  f.deleteGrant(f.a);
  const before = await selectedView();
  const otherBefore = await f.store.getVersion(f.b);
  f.beforeCommit(() => revokeGoogleConnectorAccount(owner, { expectedRevision: before.revision, consent: true }));
  await assert.rejects(restoreGoogleSignInConnection(grant("reauthorized", "subject-a", "personal@example.test"), owner, {
    fetchImpl: () => assert.fail("fresh code grant must not call refresh"),
  }), {code: "GOOGLE_SESSION_PERSISTENCE_FAILED"});
  assert.equal((await selectedView()).state, "blocked");
  await requirePending();
  assert.deepEqual(await f.store.getVersion(f.b), otherBefore);
  const after = await f.store.listForAccount(googleAccountKey(owner.memoryOwnerId));
  assert.deepEqual(after.rows.map(row => row.id), [f.b]);
});

test("independent same-subject fence makes exact selected unavailable; same email other subject is not same identity", async () => {
  const f = await twoAccounts();
  await chooseGoogleConnectorAccount(owner, await pick("per"));
  const independent = await createSession(grant("independent", "subject-a", "personal@example.test"), owner);
  const before = await f.store.getVersion(independent);
  await createSession(grant("denied", "subject-a", "personal@example.test", "openid email"), owner, { establishFence: true, previousId: independent, previousVersion: before.updateTime });
  await createSession(grant("same-email", "subject-c", "personal@example.test"), owner);
  const view = await selectedView();
  assert.equal(view.selectedGrantState, "fenced");
  assert.ok(view.candidates.some(row => row.label.startsWith("per") && !row.sameVerifiedSubject));
  assert.ok(view.candidates.every(row => !row.sameVerifiedSubject));
  await requirePending();
});

test("selected exact grant tolerates only one bounded stable same-ID version rotation", async () => {
  for (const unstable of [false, true]) {
    const f = await twoAccounts(); await chooseGoogleConnectorAccount(owner, await pick("per"));
    let reads = 0;
    const original = f.docStore.get;
    f.docStore.get = async (...args) => {
      if (args[1] === f.a && (++reads === 2 || (unstable && reads === 3))) {
        const row = f.records.get(f.store.collection + "/" + f.a);
        row.updateTime = new Date(Date.parse(row.updateTime) + 10).toISOString();
      }
      return original(...args);
    };
    if (unstable) await requirePending(); else assert.equal(await getLatestGoogleSessionId(), f.a);
    assert.equal(reads, 3);
  }
});

test("strict selected row failure is unknown and blocks choice; wrong verified subject is invalid identity", async () => {
  const f = await twoAccounts(); await chooseGoogleConnectorAccount(owner, await pick("per"));
  const original = f.docStore.get;
  f.docStore.get = async (...args) => { if (args[1] === f.a) throw Error("synthetic read outage"); return original(...args); };
  let view = await selectedView(); assert.equal(view.selectedGrantState, "unknown"); assert.equal(view.selectedValid, false);
  const alternate = view.candidates.find(row => row.label.startsWith("com"));
  const before = f.writes.length;
  await assert.rejects(chooseGoogleConnectorAccount(owner, { choiceId: alternate.choiceId, expectedRevision: view.revision, consent: true }), { code: "GOOGLE_RESTORE_INCOMPLETE" });
  assert.equal(f.writes.length, before); await requirePending();
  f.docStore.get = original;
  await replaceGrant(f, f.a, { id_token: tokenWithClaims({ sub: "wrong-subject" }) });
  view = await selectedView(); assert.equal(view.selectedGrantState, "invalid-identity");
  assert.doesNotMatch(JSON.stringify(view), /synthetic-refresh|wrong-subject|subject-a|personal@example.test/u);
  assert.ok(!JSON.stringify(view).includes(f.a)); await requirePending();
});

test("explicit no-data and empty refresh scope persist actual decline without using bearer", async () => {
  for (const scope of ["openid email", ""]) {
    const f = await twoAccounts(); await chooseGoogleConnectorAccount(owner, await pick("per"));
    await replaceGrant(f, f.a, { expiresAt: Date.now() - 1 });
    let calls = 0;
    await assert.rejects(readCalendar(f.a, async () => { calls++; return tokenReply({ access_token: "synthetic-narrowed", scope, expires_in: 3600 }); }), { code: "GOOGLE_SCOPE_REQUIRED" });
    assert.equal(calls, 1); assert.equal((await grantSnapshot(f, f.a)).grant.scope, scope);
    assert.equal((await selectedView()).selectedGrantState, "no-data-scope"); await requirePending();
  }
});

test("malformed initial subject or explicit falsy azp excluded; valid aliases and numeric-looking string subject accepted", async () => {
  const f = fixture();
  const bad = [{ azp: false }, { azp: "" }, { azp: null }, { azp: 0 }, { sub: 1 }, { sub: "" }, { sub: " " }];
  for (const [i, claims] of bad.entries()) {
    const id = await createSession(grant("bad-" + i, "subject-a", "bad@example.test", baseScopes, { id_token: tokenWithClaims(claims) }), owner);
    assert.equal(await googleConnectionFor(id, owner), null);
  }
  const arrayId = await createSession(grant("bad-array", "subject-a", "bad@example.test", baseScopes, { id_token: [tokenWithClaims({})] }), owner);
  assert.equal(await googleConnectionFor(arrayId, owner), null);
  for (const [i, claims] of [{ sub: "123" }, { sub: "valid-a", azp: "test-client" }, { sub: "valid-b", iss: "https://accounts.google.com" }].entries()) {
    const id = await createSession(grant("good-" + i, "subject-a", "good@example.test", baseScopes, { id_token: tokenWithClaims(claims) }), owner);
    assert.ok(await googleConnectionFor(id, owner));
  }
  assert.equal((await selectedView()).candidates.length, 3);
});

test("normal explicit refreshed identity with valid issuer alias and exact subject succeeds", async () => {
  const f = await twoAccounts(); await chooseGoogleConnectorAccount(owner, await pick("per"));
  await replaceGrant(f, f.a, { expiresAt: Date.now() - 1 });
  let calls = 0;
  const identity = tokenWithClaims({ iss: "https://accounts.google.com" });
  await readCalendar(f.a, async () => ++calls === 1
    ? tokenReply({ access_token: "synthetic-new", expires_in: 3600, id_token: identity }) : Response.json({ items: [] }));
  assert.equal(calls, 2); assert.equal((await grantSnapshot(f, f.a)).grant.id_token, identity);
});

test("widened refresh bearer cannot reach Drive, persist or alter exact selection", async () => {
  const f = await twoAccounts(); await chooseGoogleConnectorAccount(owner, await pick("per"));
  await replaceGrant(f, f.a, { expiresAt: Date.now() - 1, scope: withoutYoutube });
  const before = await f.store.getVersion(f.a); let calls = 0;
  await assert.rejects(listDriveFiles(await getLatestGoogleSessionId(), async () => {
    calls++; return tokenReply({ access_token: "synthetic-widened", scope: withoutYoutube + " " + GOOGLE_EXTRA_SCOPES.drive, expires_in: 3600 });
  }), { code: "GOOGLE_RESTORE_INCOMPLETE" });
  assert.equal(calls, 1); assert.deepEqual(await f.store.getVersion(f.a), before);
  assert.equal(await getLatestGoogleSessionId(), f.a);
});

test("forced same-subject restoration persists genuine narrowing but refuses old scope claim", async () => {
  const f = await twoAccounts(); await chooseGoogleConnectorAccount(owner, await pick("per"));
  let calls = 0;
  await assert.rejects(restoreGoogleSignInConnection(grant("signin", "subject-a", "personal@example.test", baseScopes, { refresh_token: null }), owner, { fetchImpl: async () => {
    calls++; return tokenReply({ access_token: "synthetic-narrowed", scope: withoutYoutube, expires_in: 3600 });
  } }), { code: "GOOGLE_RESTORE_INCOMPLETE" });
  assert.equal(calls, 1); assert.equal((await grantSnapshot(f, f.a)).grant.scope, withoutYoutube);
  assert.equal(await getLatestGoogleSessionId(), f.a); assert.ok(await googleConnectionFor(f.b, owner));
});

test("strict version differentiates existing unversioned selected row from missing", async () => {
  const f = await twoAccounts(); await chooseGoogleConnectorAccount(owner, await pick("per"));
  f.records.get(f.store.collection + "/" + f.a).updateTime = null;
  assert.equal(await f.store.getVersion(f.a), null);
  await assert.rejects(f.store.getVersion(f.a, { strict: true }), { code: "OAUTH_SESSION_STORAGE_UNAVAILABLE" });
  let view = await selectedView(); assert.equal(view.selectedGrantState, "unknown");
  const before = f.writes.length;
  const alternate = view.candidates.find(row => row.label.startsWith("com"));
  await assert.rejects(chooseGoogleConnectorAccount(owner, { choiceId: alternate.choiceId, expectedRevision: view.revision, consent: true }), { code: "GOOGLE_RESTORE_INCOMPLETE" });
  assert.equal(f.writes.length, before); await requirePending();
  f.deleteGrant(f.a);
  assert.equal(await f.store.getVersion(f.a, { strict: true }), null);
  view = await selectedView(); assert.equal(view.selectedGrantState, "missing");
});
