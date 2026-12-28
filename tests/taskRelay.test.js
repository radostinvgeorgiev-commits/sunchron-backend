import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { createTaskRelayService } from "../src/services/taskRelayService.js";
import { createTasksRouter } from "../src/routes/tasksRouter.js";
import { createMcpRequestHandler } from "../src/services/mcpReadService.js";
import { createFirestoreMcpOAuthStore } from "../src/services/firestoreMcpOAuthStore.js";
import {
  MCP_READ_SCOPE,
  MCP_TASKS_WRITE_SCOPE,
  requiredScopesForMcpTool,
} from "../src/services/mcpOAuthService.js";
import {
  addTaskNote,
  listTasks,
} from "../src/services/taskManagementService.js";

function fixture() {
  let time = Date.parse("2026-12-28T12:00:00Z"),
    version = 0,
    beforeCommit;
  const rows = new Map(),
    key = (c, id) => c + "/" + id;
  const store = {
    backend: "firestore",
    async get(c, id) {
      return structuredClone(rows.get(key(c, id)) || null);
    },
    async commitOperations(ops) {
      if (beforeCommit) {
        const fn = beforeCommit;
        beforeCommit = null;
        await fn();
      }
      for (const op of ops) {
        const row = rows.get(key(op.collection, op.id));
        if (
          (op.createOnly && row) ||
          (op.updateTime && row?.updateTime !== op.updateTime)
        )
          throw new Error("CAS conflict");
      }
      for (const op of ops)
        if (op.type === "set") put(op.collection, op.id, op.data);
    },
  };
  function put(c, id, data) {
    rows.set(key(c, id), {
      id,
      data: structuredClone(data),
      updateTime: new Date(time + ++version).toISOString(),
    });
  }
  const owner = {
    role: "owner",
    memoryOwnerId: "owner-a",
    id: "subject-a",
    clientId: "client-a",
    grantId: "grant-a",
    scopes: [MCP_READ_SCOPE, MCP_TASKS_WRITE_SCOPE],
  };
  const sameRoleOther = {
    ...owner,
    memoryOwnerId: "owner-b",
    id: "subject-b",
    grantId: "grant-b",
  };
  const secondGrant = { ...owner, grantId: "grant-c", clientId: "client-c" };
  const member = {
    ...owner,
    role: "member",
    memoryOwnerId: "member-b",
    grantId: "grant-d",
  };
  const grants = createFirestoreMcpOAuthStore({ documentStore: store });
  function seed(identity, extra = {}) {
    put(grants.grantCollection, identity.grantId, {
      ...identity,
      subject: identity.id,
      expiresAt: new Date(time + 3600000).toISOString(),
      ...extra,
    });
  }
  [owner, sameRoleOther, secondGrant, member].forEach((i) => seed(i));
  const relay = createTaskRelayService({
    documentStore: store,
    now: () => time,
  });
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.owner = req.get("x-role") === "member" ? member : owner;
    next();
  });
  app.use("/api/tasks", createTasksRouter({ relay }));
  const mcp = createMcpRequestHandler({
    taskRelay: relay,
    audit: async () => {},
    toolState: async () => "on",
    gmailExposure: () => ({ guardCall: async (_id, fn) => fn() }),
  });
  const call = (name, args, identity = owner) =>
    mcp(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      },
      identity.memoryOwnerId,
      identity,
    );
  return {
    owner,
    sameRoleOther,
    secondGrant,
    member,
    app,
    relay,
    store,
    rows,
    seed,
    call,
    setBeforeCommit(fn) {
      beforeCommit = fn;
    },
    advance(ms) {
      time += ms;
    },
  };
}
const claim = "claim_assistant_relay_task",
  complete = "complete_assistant_relay_task";
const start = (f) =>
  f.relay.open(f.owner, { expectedNonce: null, consent: true });
test("mounted owner request -> current capability handler -> readback, same exact nonce, no model", async () => {
  const f = fixture();
  const response = await request(f.app)
    .post("/api/tasks/assistant-relay")
    .set("Origin", "https://cloudaicore.com")
    .set("Host", "cloudaicore.com")
    .send({ expectedNonce: null, consent: true })
    .expect(200);
  const nonce = response.body.nonce;
  assert.equal((await f.call(claim, {})).result.structuredContent.nonce, nonce);
  assert.equal(
    (await f.call(complete, { nonce })).result.structuredContent.result,
    "ack:" + nonce,
  );
  assert.equal(
    (await f.call(complete, { nonce })).result.structuredContent.result,
    "ack:" + nonce,
  );
  const status = await request(f.app)
    .get("/api/tasks/assistant-relay")
    .set("Host", "cloudaicore.com")
    .expect(200);
  assert.equal(status.body.result, "ack:" + nonce);
  assert.deepEqual(requiredScopesForMcpTool(claim), [
    MCP_READ_SCOPE,
    MCP_TASKS_WRITE_SCOPE,
  ]);
  assert.equal(
    (await f.call(claim, {})).result.structuredContent.status,
    "unavailable",
  );
});
test("no consent, CSRF, member, foreign owner and second grant fail closed", async () => {
  const f = fixture();
  const csrf = await request(f.app)
    .post("/api/tasks/assistant-relay")
    .set("Host", "cloudaicore.com")
    .set("Origin", "https://evil.test")
    .send({ expectedNonce: null, consent: true })
    .expect(403);
  assert.equal(csrf.body.code, "RELAY_ORIGIN_INVALID");
  const member = await request(f.app)
    .get("/api/tasks/assistant-relay")
    .set("Host", "cloudaicore.com")
    .set("x-role", "member")
    .expect(403);
  assert.equal(member.body.code, "OWNER_ONLY");
  await assert.rejects(
    f.relay.open(f.owner, { expectedNonce: null, consent: false }),
  );
  const row = await start(f);
  assert.equal(
    (await f.relay.claim(f.sameRoleOther, {})).status,
    "unavailable",
  );
  await assert.rejects(f.relay.claim(f.member, {}));
  await f.relay.claim(f.owner, {});
  await assert.rejects(f.relay.claim(f.secondGrant, {}));
  await assert.rejects(f.relay.complete(f.secondGrant, { nonce: row.nonce }));
  assert.ok((await f.call(complete, { nonce: row.nonce }, f.member)).error);
});
test("concurrent admission and claim; revoke/replace, stale nonce, expiry and revoked grant", async () => {
  const f = fixture();
  const opens = await Promise.allSettled([start(f), start(f)]);
  assert.equal(opens.filter((x) => x.status === "fulfilled").length, 1);
  const row = opens.find((x) => x.status === "fulfilled").value;
  const claims = await Promise.allSettled([
    f.relay.claim(f.owner, {}),
    f.relay.claim(f.secondGrant, {}),
  ]);
  assert.equal(claims.filter((x) => x.status === "fulfilled").length, 1);
  const winner = claims[0].status === "fulfilled" ? f.owner : f.secondGrant;
  await f.relay.revoke(f.owner, { nonce: row.nonce });
  await assert.rejects(f.relay.complete(winner, { nonce: row.nonce }));
  const next = await f.relay.open(f.owner, {
    expectedNonce: row.nonce,
    consent: true,
  });
  await f.relay.claim(f.owner, {});
  await assert.rejects(f.relay.complete(f.owner, { nonce: row.nonce }));
  f.advance(900001);
  await assert.rejects(f.relay.complete(f.owner, { nonce: next.nonce }));
  assert.equal((await f.relay.status(f.owner)).status, "expired");
  assert.equal((await f.relay.claim(f.owner, {})).status, "unavailable");
});
test("grant revocation and request revocation between read and commit do not persist a result", async () => {
  const f = fixture(),
    row = await start(f);
  await f.relay.claim(f.owner, {});
  f.setBeforeCommit(() =>
    f.seed(f.owner, { revokedAt: new Date().toISOString() }),
  );
  await assert.rejects(f.relay.complete(f.owner, { nonce: row.nonce }));
  assert.equal((await f.relay.status(f.owner)).status, "unavailable");
  f.seed(f.owner);
  f.setBeforeCommit(() => f.relay.revoke(f.owner, { nonce: row.nonce }));
  await assert.rejects(f.relay.complete(f.owner, { nonce: row.nonce }));
  assert.equal((await f.relay.status(f.owner)).status, "revoked");
});
test("ordinary task APIs cannot mutate the typed relay slot", async () => {
  const f = fixture();
  await start(f);
  const row = [...f.rows.values()].find(
    (x) => x.data.type === "assistant-roundtrip-v1",
  );
  const client = {
    get: async () => row,
    listByOwner: async () => [row],
    set: async () => assert.fail("ordinary task write"),
  };
  assert.deepEqual(
    await listTasks({ ownerId: f.owner.memoryOwnerId }, { client }),
    [],
  );
  await assert.rejects(
    addTaskNote(
      { ownerId: f.owner.memoryOwnerId, taskId: row.id, note: "no" },
      { client },
    ),
    /не е намерена/,
  );
});

test("real Firestore REST adapter uses createOnly task precondition and grant transaction, no grant write", async () => {
  const {
    createFirestoreDocumentStore,
    encodeFirestoreFields,
    decodeFirestoreFields,
  } = await import("../src/services/firestoreDocumentStore.js");
  const env = {
    GOOGLE_CLOUD_PROJECT: "synthetic-relay-test",
    FIRESTORE_DATABASE_ID: "(default)",
  };
  const rows = new Map(),
    calls = [],
    time = Date.parse("2026-12-28T12:00:00Z");
  const prefix = "projects/synthetic-relay-test/databases/(default)/documents/";
  let sequence = 1;
  const response = (data, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  function put(name, data) {
    const row = {
      name,
      fields: encodeFirestoreFields(data),
      updateTime: new Date(time + sequence++).toISOString(),
    };
    rows.set(name, row);
    return row;
  }
  const identity = {
    role: "owner",
    memoryOwnerId: "owner-a",
    id: "subject-a",
    clientId: "client-a",
    grantId: "grant-a",
    scopes: [MCP_READ_SCOPE, MCP_TASKS_WRITE_SCOPE],
  };
  const db = createFirestoreDocumentStore({
    env,
    fetchImpl: async (url, opts = {}) => {
      if (String(url).includes("metadata.google.internal"))
        return response({ access_token: "synthetic", expires_in: 3600 });
      const path = decodeURIComponent(String(url).split("/v1/")[1]),
        body = opts.body ? JSON.parse(opts.body) : null;
      calls.push({ path, body });
      if (path.endsWith(":beginTransaction"))
        return response({ transaction: "TX" });
      if (path.endsWith(":batchGet"))
        return response(
          body.documents.map((name) => ({ found: rows.get(name) })),
        );
      if (path.endsWith(":commit")) {
        for (const w of body.writes) {
          const name = w.update.name;
          if (w.currentDocument?.exists === false)
            assert.equal(rows.has(name), false);
          else if (w.currentDocument?.updateTime)
            assert.equal(
              rows.get(name).updateTime,
              w.currentDocument.updateTime,
            );
          put(name, decodeFirestoreFields(w.update.fields));
        }
        return response({ writeResults: [{}] });
      }
      const row = rows.get(path);
      return row
        ? response(row)
        : response({ error: { status: "NOT_FOUND" } }, 404);
    },
  });
  const grants = createFirestoreMcpOAuthStore({ env, documentStore: db });
  const grantName = prefix + grants.grantCollection + "/grant-a";
  const grantRow = put(grantName, {
    ...identity,
    subject: identity.id,
    expiresAt: new Date(time + 3600000).toISOString(),
  });
  const relay = createTaskRelayService({
    env,
    documentStore: db,
    now: () => time,
  });
  const opened = await relay.open(identity, {
    expectedNonce: null,
    consent: true,
  });
  await relay.claim(identity, {});
  await relay.complete(identity, { nonce: opened.nonce });
  const commits = calls
    .filter((x) => x.path.endsWith(":commit"))
    .map((x) => x.body);
  assert.deepEqual(commits[0].writes[0].currentDocument, { exists: false });
  assert.equal(commits.length, 3);
  assert.ok(
    commits
      .slice(1)
      .every(
        (x) =>
          x.transaction === "TX" &&
          x.writes.length === 1 &&
          x.writes[0].currentDocument.updateTime,
      ),
  );
  assert.ok(
    commits.every((x) =>
      x.writes.every((w) =>
        w.update.name.startsWith(prefix + "synchron-tasks-v1/relay-"),
      ),
    ),
  );
  assert.deepEqual(rows.get(grantName), grantRow);
  assert.ok(
    calls
      .filter((x) => x.path.endsWith(":batchGet"))
      .every((x) => x.body.documents[0] === grantName),
  );
});

test("strict typed request cannot carry arbitrary payload; completed result expires", async () => {
  const f = fixture();
  await assert.rejects(
    f.relay.open(f.owner, {
      expectedNonce: null,
      consent: true,
      payload: "private",
    }),
  );
  const row = await start(f);
  await assert.rejects(f.relay.claim(f.owner, { payload: "arbitrary" }));
  await f.relay.claim(f.owner, {});
  await assert.rejects(
    f.relay.complete(f.owner, { nonce: row.nonce, result: "private" }),
  );
  await f.relay.complete(f.owner, { nonce: row.nonce });
  f.advance(900001);
  assert.equal((await f.relay.status(f.owner)).result, undefined);
  await assert.rejects(f.relay.complete(f.owner, { nonce: row.nonce }));
  await request(f.app)
    .post("/api/tasks/assistant-relay/revoke")
    .set("Origin", "https://cloudaicore.com")
    .set("Host", "cloudaicore.com")
    .set("x-role", "member")
    .send({ nonce: row.nonce })
    .expect(403);
});

test("owner browser relay endpoints are limited to the separate work-center host", async () => {
  const f = fixture();
  for (const host of [
    "novariumai.com",
    "www.novariumai.com",
    "cloudaicore.com.evil.test",
  ]) {
    const browser = (req) =>
      req.set("Host", host).set("Origin", "https://" + host);
    await browser(request(f.app).get("/api/tasks/assistant-relay")).expect(403);
    const rejected = await browser(
      request(f.app).post("/api/tasks/assistant-relay"),
    )
      .send({ expectedNonce: null, consent: true })
      .expect(403);
    assert.equal(rejected.body.code, "OWNER_WORK_CENTER_REQUIRED");
    await browser(request(f.app).post("/api/tasks/assistant-relay/revoke"))
      .send({ nonce: "fake" })
      .expect(403);
  }
  const ownerHost = (req) =>
    req.set("Host", "cloudaicore.com").set("Origin", "https://cloudaicore.com");
  const ready = await ownerHost(
    request(f.app).post("/api/tasks/assistant-relay"),
  )
    .send({ expectedNonce: null, consent: true })
    .expect(200);
  await ownerHost(request(f.app).get("/api/tasks/assistant-relay")).expect(200);
  await ownerHost(request(f.app).post("/api/tasks/assistant-relay/revoke"))
    .send({ nonce: ready.body.nonce })
    .expect(200);
});

test("grant expiry during delayed transaction is never acknowledged or visible, even if cleanup fails", async () => {
  const f = fixture();
  f.seed(f.owner, { expiresAt: "2026-12-28T12:00:01.000Z" });
  const row = await start(f);
  await f.relay.claim(f.owner, {});
  f.setBeforeCommit(() => {
    f.advance(1001);
    f.setBeforeCommit(() => {
      throw new Error("synthetic cleanup unavailable");
    });
  });
  await assert.rejects(f.relay.complete(f.owner, { nonce: row.nonce }));
  const status = await f.relay.status(f.owner);
  assert.equal(status.status, "expired");
  assert.equal(status.result, undefined);
});

test("task expiry during delayed commit suppresses result and conditional cleanup clears ack", async () => {
  const f = fixture();
  const row = await start(f);
  await f.relay.claim(f.owner, {});
  f.setBeforeCommit(() => f.advance(900001));
  await assert.rejects(f.relay.complete(f.owner, { nonce: row.nonce }));
  const status = await f.relay.status(f.owner);
  assert.equal(status.status, "expired");
  assert.equal(status.result, undefined);
  const stored = [...f.rows.values()].find(
    (x) => x.data.type === "assistant-roundtrip-v1",
  ).data;
  assert.equal(stored.result, null);
});

test("completed result cannot be read after durable connector revocation", async () => {
  const f = fixture(),
    row = await start(f);
  await f.relay.claim(f.owner, {});
  await f.relay.complete(f.owner, { nonce: row.nonce });
  f.seed(f.owner, { revokedAt: new Date().toISOString() });
  const result = await f.relay.status(f.owner);
  assert.equal(result.status, "unavailable");
  assert.equal(result.result, undefined);
});
