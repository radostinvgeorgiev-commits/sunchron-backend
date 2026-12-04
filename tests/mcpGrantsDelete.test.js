import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import express from "express";
import request from "supertest";

import {
  assertMcpGrantActive,
  createMcpAuthorizationCode,
  deleteMcpGrants,
  exchangeMcpAuthorizationCode,
  exchangeMcpRefreshToken,
  exchangeMcpToken,
  listActiveMcpGrants,
  listMcpGrantsForExport,
  MCP_READ_SCOPE,
  removeEndedMcpGrants,
  resetMcpOAuthStateForTests,
  revokeMcpGrants,
  setFirestoreMcpOAuthStoreForTests,
  verifyMcpAccessToken,
} from "../src/services/mcpOAuthService.js";
import { createFirestoreMcpOAuthStore } from "../src/services/firestoreMcpOAuthStore.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import { requireMcpAuthorization } from "../src/routes/mcpRouter.js";
import { createApiRateLimiter } from "../src/middleware/rateLimits.js";

const ENV = Object.freeze({
  MCP_ACCESS_TOKEN: "mcp-grants-delete-test-secret-with-more-than-32-chars",
  MCP_RESOURCE_URL: "https://novariumai.com/mcp",
});
const FIRESTORE_ENV = Object.freeze({
  GOOGLE_CLOUD_PROJECT: "handy-boulevard-479120-q9",
  FIRESTORE_DATABASE_ID: "(default)",
});
const GRANT_COLLECTION = "synchron-mcp-oauth-grants-v1";
const REPLAY_COLLECTION = "synchron-mcp-oauth-replay-v1";
const CLIENT_ID = "https://chatgpt.com/oauth/synchron/client.json";
const REDIRECT_URI = "https://chatgpt.com/connector/oauth/test-callback";
const VERIFIER = "v".repeat(64);
const DAY_MS = 24 * 60 * 60 * 1_000;

const ALICE = Object.freeze({
  id: "alice-uid",
  memoryOwnerId: "identity-platform:alice-uid",
  role: "member",
});
const BOB = Object.freeze({
  id: "bob-uid",
  memoryOwnerId: "identity-platform:bob-uid",
  role: "member",
});
// Ids that start with Alice's or that Alice's start with: a prefix or
// partial match would wrongly catch them.
const ALICE_TWIN = Object.freeze({
  id: "alice-uid-2",
  memoryOwnerId: "identity-platform:alice-uid-2",
  role: "member",
});
const ALICE_SHORT = Object.freeze({
  id: "alice",
  memoryOwnerId: "identity-platform:alice",
  role: "member",
});

function productionEnv() {
  return { ...ENV, ...FIRESTORE_ENV, NODE_ENV: "production" };
}

// Firestore serves these without a hand-made index: one equality filter
// (ordered by __name__ at most) or one range filter on one field.
function assertServedByAutomaticIndex({ filters = [], orderBy, limit } = {}) {
  assert.equal(filters.length, 1, "one filter per query");
  const [filter] = filters;
  const operator = String(filter.op || "EQUAL").toUpperCase();
  const order = String(orderBy?.field || "");
  if (operator === "EQUAL") {
    assert.ok(!order || order === "__name__", "equality orders by __name__");
  } else {
    assert.ok(!order || order === filter.field, "a range orders by its field");
  }
  assert.ok(Number(limit) >= 1 && Number(limit) <= 1_000, "at most 1000");
}

// The Firestore MCP OAuth store over an in-process document store. Every
// query and commit is checked against Firestore's limits and counted.
// `beforeCommit` may throw to stand for a failed commit.
function createDurableStore({ beforeCommit } = {}) {
  const documents = createLocalDocumentStore();
  const calls = { queries: [], commits: [] };
  const checked = Object.freeze({
    backend: "local",
    async query(collection, options = {}) {
      assertServedByAutomaticIndex(options);
      calls.queries.push(options);
      return documents.query(collection, options);
    },
    queryEqual(collection, field, value, limit = 200, options = {}) {
      return this.query(collection, {
        filters: [{ field, value }],
        limit,
        orderBy: options.orderBy,
        includeMetadata: options.includeMetadata,
        startAfterId: options.startAfterId,
      });
    },
    get: (...input) => documents.get(...input),
    set: (...input) => documents.set(...input),
    delete: (...input) => documents.delete(...input),
    async commitOperations(operations) {
      assert.ok(operations.length <= 500, "a commit takes at most 500 writes");
      await beforeCommit?.(operations);
      calls.commits.push(operations.length);
      return documents.commitOperations(operations);
    },
  });
  const store = createFirestoreMcpOAuthStore({
    env: FIRESTORE_ENV,
    documentStore: checked,
  });
  return {
    store,
    calls,
    async grant(id) {
      return (await documents.get(GRANT_COLLECTION, id))?.data || null;
    },
    setGrant(id, data) {
      return documents.set(GRANT_COLLECTION, id, data);
    },
    // Read straight from the documents, outside the checked store.
    async grantsOf(person) {
      const found = await documents.queryEqual(
        GRANT_COLLECTION,
        "subject",
        person.id,
        1_000,
      );
      return Object.fromEntries(found.map(({ id, data }) => [id, data]));
    },
    async allGrants() {
      const found = await documents.query(GRANT_COLLECTION, {
        filters: [{ field: "grantId", op: "GREATER_THAN", value: "" }],
        limit: 1_000,
      });
      return Object.fromEntries(found.map(({ id, data }) => [id, data]));
    },
    // One-time markers and deletion markers, by document id.
    async replays() {
      const found = await documents.query(REPLAY_COLLECTION, {
        filters: [{ field: "expiresAtEpoch", op: "GREATER_THAN", value: 0 }],
        limit: 1_000,
      });
      return Object.fromEntries(found.map(({ id, data }) => [id, data]));
    },
  };
}

// The error a commit gets when a document changed after it was read.
function writeConflict() {
  return Object.assign(new Error("Firestore write conflict"), {
    upstreamStatus: 400,
    upstreamErrorStatus: "FAILED_PRECONDITION",
  });
}

// A store whose every call fails, as when Firestore is unreachable.
function unavailableStore() {
  return new Proxy(
    {},
    {
      get: () => async () => {
        throw new Error("Firestore unavailable");
      },
    },
  );
}

function grantDocument(person, { grantId, subject = person.id, ...dates }) {
  return {
    grantId,
    subject,
    memoryOwnerId: person.memoryOwnerId,
    role: person.role,
    clientId: CLIENT_ID,
    scopes: [MCP_READ_SCOPE],
    lastUsedAt: null,
    revokedAt: null,
    ...dates,
  };
}

// The sign-in code `person` gives an assistant on "Разреши".
function mintCode(person, env) {
  return createMcpAuthorizationCode(
    {
      clientId: CLIENT_ID,
      redirectUri: REDIRECT_URI,
      codeChallenge: createHash("sha256").update(VERIFIER).digest("base64url"),
      resource: ENV.MCP_RESOURCE_URL,
      scopes: [MCP_READ_SCOPE],
    },
    person,
    env,
  );
}

// What the assistant sends to the token endpoint for `code`.
function codeInput(code) {
  return {
    grant_type: "authorization_code",
    code,
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    code_verifier: VERIFIER,
    resource: ENV.MCP_RESOURCE_URL,
  };
}

// One connector sign-in of `person`: consent, code, token exchange.
async function connect(person, env, options = {}) {
  const tokens = await exchangeMcpAuthorizationCode(
    codeInput(mintCode(person, env)),
    env,
    options,
  );
  const identity = verifyMcpAccessToken(
    `Bearer ${tokens.access_token}`,
    [MCP_READ_SCOPE],
    env,
  );
  return { ...tokens, identity, grantId: identity.grantId };
}

function refreshInput(tokens) {
  return {
    grant_type: "refresh_token",
    refresh_token: tokens.refresh_token,
    client_id: CLIENT_ID,
    resource: ENV.MCP_RESOURCE_URL,
  };
}

const refusedAccess = (error) =>
  error.code === "invalid_token" && error.status === 401;
const refusedRefresh = (error) =>
  error.code === "invalid_grant" && error.status === 400;
const refusedCode = (error) =>
  error.code === "invalid_grant" && error.status === 400;
const unavailable = (error) =>
  error.code === "temporarily_unavailable" && error.status === 503;

test.beforeEach(() => resetMcpOAuthStateForTests());
test.after(() => resetMcpOAuthStateForTests());

test("account deletion removes only that person's grant documents", async () => {
  const env = productionEnv();
  const durable = createDurableStore();
  const firestoreStore = durable.store;
  const alice = [
    await connect(ALICE, env, { firestoreStore }),
    await connect(ALICE, env, { firestoreStore }),
  ];
  const bob = await connect(BOB, env, { firestoreStore });
  const twin = await connect(ALICE_TWIN, env, { firestoreStore });
  const short = await connect(ALICE_SHORT, env, { firestoreStore });
  // An older sign-in of Alice that reaches the same data (same owner id).
  const now = Date.now();
  await durable.setGrant(
    "alice-older-sign-in",
    grantDocument(ALICE, {
      grantId: "alice-older-sign-in",
      subject: "alice-old-uid",
      issuedAt: new Date(now - 2 * DAY_MS).toISOString(),
      expiresAt: new Date(now + 28 * DAY_MS).toISOString(),
    }),
  );
  const others = [bob, twin, short];
  const othersBefore = await Promise.all(
    others.map(({ grantId }) => durable.grant(grantId)),
  );

  // What deleteAccount does: revoke, then delete.
  assert.equal(
    await revokeMcpGrants({ subject: ALICE.id, env, firestoreStore }),
    2,
  );
  assert.equal(
    await deleteMcpGrants({
      subject: ALICE.id,
      memoryOwnerId: ALICE.memoryOwnerId,
      env,
      firestoreStore,
    }),
    3,
  );

  for (const id of [
    ...alice.map(({ grantId }) => grantId),
    "alice-older-sign-in",
  ]) {
    assert.equal(await durable.grant(id), null);
  }
  assert.deepEqual(
    await Promise.all(others.map(({ grantId }) => durable.grant(grantId))),
    othersBefore,
  );
  // Everyone else's connection keeps working.
  for (const other of others) {
    await assertMcpGrantActive(other.identity, { env, firestoreStore });
    const refreshed = await exchangeMcpRefreshToken(refreshInput(other), env, {
      firestoreStore,
    });
    assert.ok(refreshed.access_token);
  }
  // Nothing is left to delete.
  assert.equal(
    await deleteMcpGrants({
      subject: ALICE.id,
      memoryOwnerId: ALICE.memoryOwnerId,
      env,
      firestoreStore,
    }),
    0,
  );
});

test("access and refresh tokens are refused once their grant document is gone", async () => {
  const env = productionEnv();
  const durable = createDurableStore();
  const firestoreStore = durable.store;
  // The MCP endpoint and the token endpoint use the shared store.
  setFirestoreMcpOAuthStoreForTests(firestoreStore);
  const alice = await connect(ALICE, env);
  const bob = await connect(BOB, env);
  const app = express();
  app.use(express.json());
  app.post(
    "/mcp",
    // Limited like the real /mcp route (server.js).
    createApiRateLimiter({ limit: 1000 }),
    (req, res, next) => requireMcpAuthorization(req, res, next, { env }),
    (req, res) => res.json({ owner: req.mcpOwnerId }),
  );
  const callTool = (tokens) =>
    request(app)
      .post("/mcp")
      .set("Authorization", `Bearer ${tokens.access_token}`)
      .send({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_personal_context", arguments: {} },
      });

  assert.equal(
    (await callTool(alice).expect(200)).body.owner,
    ALICE.memoryOwnerId,
  );

  // Deleting alone, without revoking first, is enough.
  assert.equal(
    await deleteMcpGrants({
      subject: ALICE.id,
      memoryOwnerId: ALICE.memoryOwnerId,
      env,
    }),
    1,
  );
  assert.equal(await durable.grant(alice.grantId), null);

  const refused = await callTool(alice).expect(401);
  assert.match(refused.headers["www-authenticate"], /error="invalid_token"/u);
  await assert.rejects(
    exchangeMcpToken(refreshInput(alice), env),
    refusedRefresh,
  );
  // Bob is untouched.
  assert.equal((await callTool(bob).expect(200)).body.owner, BOB.memoryOwnerId);
  assert.ok((await exchangeMcpToken(refreshInput(bob), env)).access_token);

  // A server instance that never saw these grants refuses them too: the
  // refusal comes from the missing document, not from this server's memory.
  const fresh =
    await import("../src/services/mcpOAuthService.js?mcp-grants-delete=fresh-instance");
  await assert.rejects(
    fresh.assertMcpGrantActive(alice.identity, { env, firestoreStore }),
    refusedAccess,
  );
  await assert.rejects(
    fresh.exchangeMcpRefreshToken(refreshInput(alice), env, { firestoreStore }),
    refusedRefresh,
  );
  // Refusing a token does not bring a grant back.
  assert.deepEqual(await durable.grantsOf(ALICE), {});
});

test("deletes past one page, in commits of at most 500, with exact matches only", async () => {
  const env = productionEnv();
  const durable = createDurableStore();
  const now = Date.now();
  const dates = {
    issuedAt: new Date(now - DAY_MS).toISOString(),
    expiresAt: new Date(now + 29 * DAY_MS).toISOString(),
  };
  for (let index = 0; index < 1_203; index += 1) {
    const grantId = `a-${String(index).padStart(5, "0")}`;
    await durable.setGrant(
      grantId,
      grantDocument(ALICE, { grantId, ...dates }),
    );
  }
  const others = [BOB, ALICE_TWIN, ALICE_SHORT];
  for (const [index, person] of others.entries()) {
    for (const copy of [0, 1]) {
      const grantId = `z-${index}-${copy}`;
      await durable.setGrant(
        grantId,
        grantDocument(person, { grantId, ...dates }),
      );
    }
  }
  const othersBefore = Object.assign(
    {},
    ...(await Promise.all(others.map((person) => durable.grantsOf(person)))),
  );
  durable.calls.queries.length = 0;
  durable.calls.commits.length = 0;

  assert.equal(
    await deleteMcpGrants({
      subject: ALICE.id,
      memoryOwnerId: ALICE.memoryOwnerId,
      env,
      firestoreStore: durable.store,
    }),
    1_203,
  );
  assert.deepEqual(await durable.allGrants(), othersBefore);
  assert.equal(Object.keys(othersBefore).length, 6);
  // Three pages for each of the two fields, in id order with a cursor.
  assert.equal(durable.calls.queries.length, 6);
  assert.ok(
    durable.calls.queries.every(({ orderBy }) => orderBy?.field === "__name__"),
  );
  assert.deepEqual(durable.calls.commits, [500, 500, 203]);
});

test("revoke and then delete, as deleteAccount runs them, work past 500 grants", async () => {
  const env = productionEnv();
  const durable = createDurableStore();
  const firestoreStore = durable.store;
  const now = Date.now();
  for (let index = 0; index < 700; index += 1) {
    const grantId = `a-${String(index).padStart(4, "0")}`;
    await durable.setGrant(
      grantId,
      grantDocument(ALICE, {
        grantId,
        issuedAt: new Date(now - DAY_MS).toISOString(),
        expiresAt: new Date(now + 29 * DAY_MS).toISOString(),
      }),
    );
  }
  const bob = await connect(BOB, env, { firestoreStore });
  const bobBefore = await durable.grant(bob.grantId);
  durable.calls.commits.length = 0;

  assert.equal(
    await revokeMcpGrants({ subject: ALICE.id, env, firestoreStore }),
    700,
  );
  assert.deepEqual(durable.calls.commits, [500, 200]);
  assert.ok(
    Object.values(await durable.grantsOf(ALICE)).every(
      ({ revokedAt }) => revokedAt,
    ),
  );
  durable.calls.commits.length = 0;
  assert.equal(
    await deleteMcpGrants({
      subject: ALICE.id,
      memoryOwnerId: ALICE.memoryOwnerId,
      env,
      firestoreStore,
    }),
    700,
  );
  assert.deepEqual(durable.calls.commits, [500, 200]);
  assert.deepEqual(await durable.grantsOf(ALICE), {});
  assert.deepEqual(await durable.grant(bob.grantId), bobBefore);
  await assertMcpGrantActive(bob.identity, { env, firestoreStore });
});

test("a revoke commit that meets a change at the same moment is tried again", async () => {
  let attempts = 0;
  const durable = createDurableStore({
    beforeCommit() {
      attempts += 1;
      // The second commit (the last 100 grants) meets a refresh.
      if (attempts === 2) throw writeConflict();
    },
  });
  const now = Date.now();
  for (let index = 0; index < 600; index += 1) {
    const grantId = `a-${String(index).padStart(4, "0")}`;
    await durable.setGrant(
      grantId,
      grantDocument(ALICE, {
        grantId,
        issuedAt: new Date(now - DAY_MS).toISOString(),
        expiresAt: new Date(now + 29 * DAY_MS).toISOString(),
      }),
    );
  }
  const revokedAt = new Date(now).toISOString();

  assert.equal(
    await durable.store.revokeGrants({ subject: ALICE.id, revokedAt }),
    600,
  );
  assert.equal(attempts, 3);
  assert.deepEqual(durable.calls.commits, [500, 100]);
  assert.ok(
    Object.values(await durable.grantsOf(ALICE)).every(
      (grant) => grant.revokedAt === revokedAt,
    ),
  );
});

test("a sign-in code issued before the account was deleted connects nothing", async () => {
  const env = productionEnv();
  const durable = createDurableStore();
  const firestoreStore = durable.store;
  // Another sign-in that reaches Alice's data (same data owner id).
  const aliceOld = { ...ALICE, id: "alice-old-uid" };
  // Codes the assistants got before the deletion and have not used yet.
  const codes = {
    alice: mintCode(ALICE, env),
    aliceOld: mintCode(aliceOld, env),
    aliceElsewhere: mintCode(ALICE, env),
    others: [BOB, ALICE_TWIN, ALICE_SHORT].map((person) =>
      mintCode(person, env),
    ),
  };
  const deletedAt = Date.now();
  assert.equal(
    await deleteMcpGrants({
      subject: ALICE.id,
      memoryOwnerId: ALICE.memoryOwnerId,
      env,
      firestoreStore,
    }),
    0,
  );

  // Refused before any grant document is written.
  let grantWrites = 0;
  const counting = {
    ...firestoreStore,
    createGrant(...input) {
      grantWrites += 1;
      return firestoreStore.createGrant(...input);
    },
  };
  for (const code of [codes.alice, codes.aliceOld]) {
    await assert.rejects(
      exchangeMcpAuthorizationCode(codeInput(code), env, {
        firestoreStore: counting,
      }),
      refusedCode,
    );
  }
  assert.equal(grantWrites, 0);
  // A server that never saw the deletion refuses too: the marker is stored,
  // not only kept in this server's memory.
  const elsewhere =
    await import("../src/services/mcpOAuthService.js?mcp-grants-delete=code-elsewhere");
  await assert.rejects(
    elsewhere.exchangeMcpAuthorizationCode(
      codeInput(codes.aliceElsewhere),
      env,
      { firestoreStore },
    ),
    refusedCode,
  );
  const ofAlice = ({ subject, memoryOwnerId }) =>
    [ALICE.id, aliceOld.id].includes(subject) ||
    memoryOwnerId === ALICE.memoryOwnerId;
  assert.deepEqual(
    Object.values(await durable.allGrants()).filter(ofAlice),
    [],
  );
  // Everyone else's codes connect as before.
  for (const code of codes.others) {
    const tokens = await exchangeMcpAuthorizationCode(codeInput(code), env, {
      firestoreStore,
    });
    assert.ok(tokens.access_token);
  }

  // Two markers (sign-in id, data owner id) that name nobody and expire
  // after the 10-minute window plus the 5-minute code lifetime and a minute.
  const replays = await durable.replays();
  const markers = Object.entries(replays).filter(
    ([, data]) => data.kind === "deleted-owner",
  );
  assert.equal(markers.length, 2);
  const text = JSON.stringify(markers);
  for (const value of [ALICE.id, aliceOld.id, ALICE.memoryOwnerId]) {
    assert.equal(text.includes(value), false);
  }
  for (const [, marker] of markers) {
    assert.deepEqual(Object.keys(marker).sort(), [
      "expiresAt",
      "expiresAtEpoch",
      "kind",
      "refusesCodesIssuedUntil",
    ]);
    assert.ok(marker.expiresAtEpoch >= Math.floor(deletedAt / 1_000) + 960);
    assert.ok(marker.expiresAtEpoch <= Math.floor(Date.now() / 1_000) + 960);
  }

  const realNow = Date.now;
  try {
    // A code issued while the deletion may still run is refused...
    Date.now = () => deletedAt + 9 * 60_000;
    await assert.rejects(
      exchangeMcpAuthorizationCode(codeInput(mintCode(ALICE, env)), env, {
        firestoreStore,
      }),
      refusedCode,
    );
    // ...one issued later is not: if the deletion did not finish, the person
    // can connect an assistant again.
    Date.now = () => deletedAt + 11 * 60_000;
    const later = await exchangeMcpAuthorizationCode(
      codeInput(mintCode(ALICE, env)),
      env,
      { firestoreStore },
    );
    assert.ok(later.access_token);
  } finally {
    Date.now = realNow;
  }

  // The server's timer removes the markers once they expire, not before.
  const markersLeft = async () =>
    Object.values(await durable.replays()).filter(
      ({ kind }) => kind === "deleted-owner",
    ).length;
  await removeEndedMcpGrants({
    env,
    firestoreStore,
    now: deletedAt + 15 * 60_000,
  });
  assert.equal(await markersLeft(), 2);
  await removeEndedMcpGrants({
    env,
    firestoreStore,
    now: deletedAt + 17 * 60_000,
  });
  assert.equal(await markersLeft(), 0);
});

test("a deletion at the same moment as a code exchange leaves no grant", async () => {
  const env = productionEnv();
  // The deletion runs on another server, so this one learns of it only from
  // the stored marker.
  const otherServer =
    await import("../src/services/mcpOAuthService.js?mcp-grants-delete=other-server");
  for (const deletionFirst of [true, false]) {
    resetMcpOAuthStateForTests();
    const durable = createDurableStore();
    let deleted = null;
    const deleteAlice = async () => {
      deleted = await otherServer.deleteMcpGrants({
        subject: ALICE.id,
        memoryOwnerId: ALICE.memoryOwnerId,
        env,
        firestoreStore: durable.store,
      });
    };
    // The exchange has already looked for a marker and found none; the
    // deletion then runs just before, or just after, the grant is written.
    const racing = {
      ...durable.store,
      async createGrant(id, data) {
        if (deletionFirst) await deleteAlice();
        const written = await durable.store.createGrant(id, data);
        if (!deletionFirst) await deleteAlice();
        return written;
      },
    };

    await assert.rejects(
      exchangeMcpAuthorizationCode(codeInput(mintCode(ALICE, env)), env, {
        firestoreStore: racing,
      }),
      refusedCode,
    );
    // Either the deletion found the new grant, or the exchange removed it.
    assert.equal(deleted, deletionFirst ? 0 : 1);
    assert.deepEqual(await durable.grantsOf(ALICE), {});
  }
});

test("codes and deletions fail closed when the deletion markers cannot be used", async () => {
  const env = productionEnv();
  const durable = createDurableStore();
  const unreadable = {
    ...durable.store,
    async getOwnerDeletion() {
      throw new Error("Firestore unavailable");
    },
  };
  await assert.rejects(
    exchangeMcpAuthorizationCode(codeInput(mintCode(BOB, env)), env, {
      firestoreStore: unreadable,
    }),
    unavailable,
  );
  assert.deepEqual(await durable.grantsOf(BOB), {});

  // Without its marker the deletion stops before any stored grant goes, so
  // deleteAccount stops too and the person can try again.
  const bob = await connect(BOB, env, { firestoreStore: durable.store });
  const unwritable = {
    ...durable.store,
    async markOwnerDeleted() {
      throw new Error("Firestore unavailable");
    },
  };
  await assert.rejects(
    deleteMcpGrants({
      subject: BOB.id,
      memoryOwnerId: BOB.memoryOwnerId,
      env,
      firestoreStore: unwritable,
    }),
    unavailable,
  );
  assert.ok(await durable.grant(bob.grantId));
  assert.equal(
    await deleteMcpGrants({
      subject: BOB.id,
      memoryOwnerId: BOB.memoryOwnerId,
      env,
      firestoreStore: durable.store,
    }),
    1,
  );
});

test("the data copy lists every grant of the person, without ids, tokens or keys", async () => {
  const env = productionEnv();
  const durable = createDurableStore();
  const firestoreStore = durable.store;
  const active = await connect(ALICE, env, { firestoreStore });
  const revoked = await connect(ALICE, env, { firestoreStore });
  const expired = await connect(ALICE, env, { firestoreStore });
  const bob = await connect(BOB, env, { firestoreStore });
  await revokeMcpGrants({
    subject: ALICE.id,
    grantId: revoked.grantId,
    env,
    firestoreStore,
  });
  await durable.setGrant(expired.grantId, {
    ...(await durable.grant(expired.grantId)),
    expiresAt: new Date(Date.now() - 1_000).toISOString(),
  });

  const copy = await listMcpGrantsForExport({
    subject: ALICE.id,
    memoryOwnerId: ALICE.memoryOwnerId,
    env,
    firestoreStore,
  });
  assert.equal(copy.length, 3);
  assert.deepEqual(copy.map(({ status }) => status).sort(), [
    "active",
    "expired",
    "revoked",
  ]);
  for (const grant of copy) {
    assert.deepEqual(Object.keys(grant).sort(), [
      "clientId",
      "clientName",
      "expiresAt",
      "issuedAt",
      "lastUsedAt",
      "revokedAt",
      "scopes",
      "status",
    ]);
    assert.equal(grant.clientId, CLIENT_ID);
    assert.equal(grant.clientName, "ChatGPT");
    assert.deepEqual(grant.scopes, [MCP_READ_SCOPE]);
    assert.match(grant.issuedAt, /^\d{4}-\d{2}-\d{2}T/u);
    assert.match(grant.expiresAt, /^\d{4}-\d{2}-\d{2}T/u);
    assert.equal(grant.lastUsedAt, null);
    assert.equal(grant.revokedAt === null, grant.status !== "revoked");
  }
  const text = JSON.stringify(copy);
  for (const secret of [active, revoked, expired, bob].flatMap((tokens) => [
    tokens.access_token,
    tokens.refresh_token,
    tokens.grantId,
  ])) {
    assert.equal(text.includes(secret), false);
  }
  for (const value of [ALICE.id, ALICE.memoryOwnerId, BOB.id]) {
    assert.equal(text.includes(value), false);
  }
  assert.equal(text.includes(ENV.MCP_ACCESS_TOKEN), false);

  // Bob's copy has only Bob's grant; after deletion Alice's copy is empty.
  assert.equal(
    (
      await listMcpGrantsForExport({
        subject: BOB.id,
        memoryOwnerId: BOB.memoryOwnerId,
        env,
        firestoreStore,
      })
    ).length,
    1,
  );
  await deleteMcpGrants({
    subject: ALICE.id,
    memoryOwnerId: ALICE.memoryOwnerId,
    env,
    firestoreStore,
  });
  assert.deepEqual(
    await listMcpGrantsForExport({
      subject: ALICE.id,
      memoryOwnerId: ALICE.memoryOwnerId,
      env,
      firestoreStore,
    }),
    [],
  );
});

test("the cleanup deletes grants that ended over 30 days ago and keeps the rest", async () => {
  const env = productionEnv();
  const durable = createDurableStore();
  const now = Date.now();
  const at = (days) => new Date(now + days * DAY_MS).toISOString();
  const seeds = {
    active: { issuedAt: at(-40), expiresAt: at(20) },
    revokedLongAgo: {
      issuedAt: at(-60),
      expiresAt: at(-32),
      revokedAt: at(-31),
    },
    revokedRecently: {
      issuedAt: at(-40),
      expiresAt: at(-1),
      revokedAt: at(-29),
    },
    expiredLongAgo: { issuedAt: at(-70), expiresAt: at(-31) },
    expiredRecently: { issuedAt: at(-50), expiresAt: at(-29) },
  };
  for (const [grantId, dates] of Object.entries(seeds)) {
    await durable.setGrant(grantId, grantDocument(BOB, { grantId, ...dates }));
  }

  assert.equal(
    await removeEndedMcpGrants({ env, firestoreStore: durable.store, now }),
    2,
  );
  assert.deepEqual(Object.keys(await durable.allGrants()).sort(), [
    "active",
    "expiredRecently",
    "revokedRecently",
  ]);
  assert.equal(
    await removeEndedMcpGrants({ env, firestoreStore: durable.store, now }),
    0,
  );
});

test("one cleanup run deletes at most 20 batches of 50 and never throws", async () => {
  const env = productionEnv();
  const durable = createDurableStore();
  const now = Date.now();
  for (let index = 0; index < 1_060; index += 1) {
    const grantId = `old-${String(index).padStart(5, "0")}`;
    await durable.setGrant(
      grantId,
      grantDocument(index % 2 ? ALICE : BOB, {
        grantId,
        issuedAt: new Date(now - 90 * DAY_MS).toISOString(),
        expiresAt: new Date(now - 15 * DAY_MS).toISOString(),
        revokedAt: new Date(now - 40 * DAY_MS).toISOString(),
      }),
    );
  }

  assert.equal(
    await removeEndedMcpGrants({ env, firestoreStore: durable.store, now }),
    1_000,
  );
  assert.equal(durable.calls.commits.length, 20);
  assert.ok(durable.calls.commits.every((writes) => writes <= 50));
  assert.equal(
    await removeEndedMcpGrants({ env, firestoreStore: durable.store, now }),
    60,
  );
  assert.deepEqual(await durable.allGrants(), {});

  const lines = [];
  const consoleError = console.error;
  console.error = (...line) => lines.push(line);
  try {
    assert.equal(
      await removeEndedMcpGrants({
        env,
        firestoreStore: unavailableStore(),
        now,
      }),
      0,
    );
  } finally {
    console.error = consoleError;
  }
  assert.equal(lines.length, 1);
  assert.equal(lines[0][0], "[MCP OAuth] Ended-grant cleanup failure");
  assert.equal(JSON.stringify(lines).includes("Firestore unavailable"), false);

  // The server's timer calls it with no arguments.
  const backend = process.env.PERSISTENCE_BACKEND;
  process.env.PERSISTENCE_BACKEND = "local";
  try {
    assert.equal(typeof (await removeEndedMcpGrants()), "number");
  } finally {
    if (backend === undefined) delete process.env.PERSISTENCE_BACKEND;
    else process.env.PERSISTENCE_BACKEND = backend;
  }
});

test("outside production a deleted grant stays refused in this process", async () => {
  for (const env of [{ ...ENV }, { ...ENV, ...FIRESTORE_ENV }]) {
    resetMcpOAuthStateForTests();
    const firestoreStore = createDurableStore().store;
    const alice = await connect(ALICE, env, { firestoreStore });
    const bob = await connect(BOB, env, { firestoreStore });
    const aliceCode = mintCode(ALICE, env);

    assert.equal(
      await deleteMcpGrants({
        subject: ALICE.id,
        memoryOwnerId: ALICE.memoryOwnerId,
        env,
        firestoreStore,
      }),
      1,
    );
    await assert.rejects(
      assertMcpGrantActive(alice.identity, { env, firestoreStore }),
      refusedAccess,
    );
    await assert.rejects(
      exchangeMcpRefreshToken(refreshInput(alice), env, { firestoreStore }),
      refusedRefresh,
    );
    await assert.rejects(
      exchangeMcpAuthorizationCode(codeInput(aliceCode), env, {
        firestoreStore,
      }),
      refusedCode,
    );
    assert.deepEqual(
      await listActiveMcpGrants({ subject: ALICE.id, env, firestoreStore }),
      [],
    );
    assert.deepEqual(
      await listMcpGrantsForExport({
        subject: ALICE.id,
        memoryOwnerId: ALICE.memoryOwnerId,
        env,
        firestoreStore,
      }),
      [],
    );
    await assertMcpGrantActive(bob.identity, { env, firestoreStore });
    const [bobCopy] = await listMcpGrantsForExport({
      subject: BOB.id,
      env,
      firestoreStore,
    });
    assert.equal(bobCopy.status, "active");
  }
});

test("needs the sign-in id and fails closed when the store cannot be reached", async () => {
  const env = productionEnv();
  await assert.rejects(
    deleteMcpGrants({ memoryOwnerId: ALICE.memoryOwnerId, env }),
    (error) => error.status === 400,
  );
  await assert.rejects(
    listMcpGrantsForExport({ memoryOwnerId: ALICE.memoryOwnerId, env }),
    (error) => error.status === 400,
  );
  await assert.rejects(
    deleteMcpGrants({
      subject: ALICE.id,
      memoryOwnerId: ALICE.memoryOwnerId,
      env,
      firestoreStore: unavailableStore(),
    }),
    (error) => error.code === "temporarily_unavailable" && error.status === 503,
  );
  await assert.rejects(
    listMcpGrantsForExport({
      subject: ALICE.id,
      env,
      firestoreStore: unavailableStore(),
    }),
    (error) => error.code === "temporarily_unavailable" && error.status === 503,
  );
});
