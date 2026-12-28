import test from "node:test";
import assert from "node:assert/strict";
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
