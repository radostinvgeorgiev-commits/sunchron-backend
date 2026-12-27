import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";
import { createDotBridgeService } from "../src/services/dotBridgeService.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import { createDotBridgeRouter } from "../src/routes/dotBridgeRouter.js";
import { createChatGptMcpRouter } from "../src/routes/chatGptMcpRouter.js";
import { CHATGPT_MCP_SCOPE } from "../src/services/mcpOAuthService.js";
import { randomUUID } from "node:crypto";
import {
  sign,
  createCallbackSender,
} from "../integrations/whatsapp-bridge/callback.js";

const env = {
  DOT_BRIDGE_ENABLED: "true",
  DOT_BRIDGE_CALLBACK_HOSTS: "callback.example.org",
  MCP_OAUTH_SECRET: "test-not-real-credential-".repeat(3),
  NODE_ENV: "test",
};
const owner = {
  id: "owner",
  memoryOwnerId: "owner-1",
  role: "owner",
  grantId: "g1",
  clientId: "chatgpt",
  scopes: [CHATGPT_MCP_SCOPE],
};
const other = {
  ...owner,
  id: "other",
  memoryOwnerId: "owner-2",
  grantId: "g2",
};
const member = { ...owner, role: "member" };
const threadId = "sess-" + randomUUID();
const secret = "whsec_" + Buffer.alloc(32, 7).toString("base64");
const params = {
  name: "dot.requested",
  arguments: { thread_id: threadId },
  delivery: {
    mode: "webhook",
    url: "https://callback.example.org/opaque",
    secret,
  },
  cursor: null,
};
function fixture(opts = {}) {
  const store = createLocalDocumentStore(),
    events = [],
    revoked = new Set();
  let now = Date.now();
  const service = createDotBridgeService({
    env,
    documentStore: store,
    now: () => now,
    ownsThread: async (ownerId, id) =>
      ownerId === owner.memoryOwnerId && id === threadId,
    assertGrant: async (identity) => {
      if (revoked.has(identity.grantId)) throw Error("revoked");
    },
    sendCallback: async (sub, payload, id) => {
      assert.equal(sub.secret, secret);
      events.push({ payload, id });
      if (payload.type === "verification")
        return {
          status: 200,
          body: JSON.stringify({ challenge: payload.challenge }),
        };
      return { status: 202, body: "" };
    },
    ...opts,
  });
  return {
    store,
    events,
    service,
    revoked,
    advance(ms) {
      now += ms;
    },
  };
}
const pairParams = async (service) => {
  const pair = await service.preparePair(owner, threadId);
  return {
    ...params,
    arguments: {
      thread_id: threadId,
      pairing_code: pair.pairingCode,
      target: pair.target,
    },
  };
};
const input = (subscriptionId, nonce = randomUUID()) => ({
  subscriptionId,
  threadId,
  nonce,
  consent: true,
  text: "synthetic unique marker 13c",
});
const args = (task) => ({
  request_id: task.requestId,
  thread_id: task.threadId,
  subscription_id: task.subscriptionId,
});

test("owner-only authenticated consent roundtrip persists same thread and no payload text; retries dedupe", async () => {
  const { service, events, store } = fixture();
  const paired = await pairParams(service);
  const subscription = await service.subscribe(owner, paired);
  assert.equal((await service.subscribe(owner, paired)).id, subscription.id);
  const stored = await store.get(
    "novarium-dot-subscriptions-v1",
    subscription.id,
  );
  assert.equal(JSON.stringify(stored).includes(secret), false);
  assert.equal(JSON.stringify(stored).includes(params.delivery.url), false);
  const request = input(subscription.id);
  const [a, b] = await Promise.all([
    service.create(owner, request),
    service.create(owner, request),
  ]);
  assert.equal(a.requestId, b.requestId);
  const sent = events.filter((x) => x.payload.name === "dot.requested");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.eventId, a.requestId);
  assert.deepEqual(sent[0].payload.data, args(a));
  assert.equal(JSON.stringify(sent[0]).includes(request.text), false);
  assert.equal((await service.read(owner, args(a))).text, request.text);
  const outcome = await service.complete(owner, {
    ...args(a),
    result: "synthetic result",
  });
  assert.equal(outcome.status, "completed");
  assert.equal(outcome.source, "authenticated-chatgpt-connector");
  assert.equal(outcome.dotIdentityVerified, false);
  assert.equal(
    (await service.complete(owner, { ...args(a), result: "synthetic result" }))
      .requestId,
    a.requestId,
  );
  assert.equal((await service.create(owner, request)).status, "completed");
  assert.equal(
    (await service.status(owner, threadId)).requests[0].result,
    "synthetic result",
  );
  assert.equal((await service.status(other, threadId)).requests.length, 0);
  await assert.rejects(
    service.complete(owner, { ...args(a), result: "different" }),
  );
});

test("reject missing consent, unapproved callback, bad verification, account mismatch, revoked and expired subscriptions", async () => {
  const { service, revoked, advance } = fixture();
  await assert.rejects(service.subscribe(member, params));
  await assert.rejects(
    service.subscribe(owner, {
      ...params,
      delivery: { ...params.delivery, url: "https://127.0.0.1/" },
    }),
  );
  const bad = fixture({
    sendCallback: async () => ({ status: 200, body: '{"challenge":"wrong"}' }),
  });
  await assert.rejects(
    bad.service.subscribe(owner, await pairParams(bad.service)),
    (e) => e.rpc === -32015,
  );
  const paired = await pairParams(service);
  const sub = await service.subscribe(owner, paired);
  await assert.rejects(
    service.create(owner, { ...input(sub.id), consent: false }),
  );
  await assert.rejects(service.create(other, input(sub.id)));
  await assert.rejects(
    service.create(owner, { ...input(sub.id), text: "user@example.org" }),
  );
  await assert.rejects(service.create(owner, input("a".repeat(64))));
  const task = await service.create(owner, input(sub.id));
  await assert.rejects(service.read(other, args(task)));
  await assert.rejects(
    service.read({ ...owner, grantId: "different" }, args(task)),
  );
  await assert.rejects(
    service.read(owner, { ...args(task), thread_id: "sess-" + randomUUID() }),
  );
  revoked.add(owner.grantId);
  await assert.rejects(service.read(owner, args(task)));
  assert.equal(
    (await service.status(owner, threadId)).connection,
    "not-connected",
  );
  revoked.clear();
  advance(3600001);
  await assert.rejects(service.read(owner, args(task)));
  assert.equal(
    (await service.status(owner, threadId)).requests[0].status,
    "expired",
  );
  advance(86400000);
  await assert.rejects(service.create(owner, input(sub.id)));
});

test("decline and unsubscribe refuse stale or resubscribed requests; browser result cannot claim verified Dot identity", async () => {
  const { service } = fixture();
  const paired = await pairParams(service);
  const sub = await service.subscribe(owner, paired);
  const a = await service.create(owner, input(sub.id));
  await service.cancel(owner, a.requestId, threadId);
  await assert.rejects(service.read(owner, args(a)));
  await assert.rejects(service.complete(owner, { ...args(a), result: "no" }));
  const b = await service.create(owner, input(sub.id));
  await service.unsubscribe(owner, {
    name: params.name,
    arguments: paired.arguments,
    delivery: { mode: "webhook", url: params.delivery.url },
  });
  await service.unsubscribe(owner, {
    name: params.name,
    arguments: paired.arguments,
    delivery: { mode: "webhook", url: params.delivery.url },
  });
  await assert.rejects(service.read(owner, args(b)));
  await assert.rejects(service.subscribe(owner, paired));
  const newSub = await service.subscribe(owner, await pairParams(service));
  await assert.rejects(service.read(owner, args(b)));
  const c = await service.create(owner, input(newSub.id));
  assert.equal(
    (await service.browserRead(owner, c.requestId, threadId)).text,
    "synthetic unique marker 13c",
  );
  await assert.rejects(
    service.browserReply(other, c.requestId, threadId, "bad"),
  );
  const result = await service.browserReply(
    owner,
    c.requestId,
    threadId,
    "browser result",
  );
  assert.equal(result.source, "authenticated-browser-session");
  assert.equal(result.dotIdentityVerified, false);
  await service.forget(owner, c.requestId, threadId);
  assert.equal(
    (await service.status(owner, threadId)).requests.find(
      (x) => x.requestId === c.requestId,
    ).result,
    undefined,
  );
  await service.revoke(owner, newSub.id, threadId);
  assert.equal(
    (await service.status(owner, threadId)).connection,
    "not-connected",
  );
});

test("disabled feature fails closed before touching store", async () => {
  const { service } = fixture({ env: {} });
  assert.equal(
    (await service.status(owner, threadId)).connection,
    "not-connected",
  );
  await assert.rejects(service.subscribe(owner, params));
  await assert.rejects(service.create(owner, input("b".repeat(64))));
});

test("real MCP endpoint and browser routes use authenticated identity; no secret returned", async () => {
  const { service } = fixture();
  const app = express();
  app.use(express.json());
  app.use(
    "/mcp/chatgpt",
    createChatGptMcpRouter({
      env,
      dotBridge: service,
      verify: (authorization) =>
        authorization === "Bearer owner"
          ? owner
          : authorization === "Bearer member"
            ? member
            : null,
      assertGrant: async () => {},
      budget: (_req, _res, next) => next(),
    }),
  );
  app.use(
    "/api/dot-bridge",
    (req, _res, next) => {
      req.owner = req.get("X-Mock-Account") === "member" ? member : owner;
      next();
    },
    createDotBridgeRouter({ service }),
  );
  const rpc = (method, params, token = "owner") =>
    request(app)
      .post("/mcp/chatgpt")
      .set("Authorization", "Bearer " + token)
      .send({ jsonrpc: "2.0", id: 1, method, params });
  assert.ok((await rpc("initialize", {})).body.result.capabilities.events);
  await rpc("events/list", {}, "none").expect(401);
  assert.ok((await rpc("events/list", {}, "member")).body.error);
  assert.equal(
    (await rpc("events/list", {})).body.result.events[0].name,
    "dot.requested",
  );
  await rpc("events/subscribe", params).then((res) =>
    assert.ok(res.body.error),
  );
  const pair = (
    await request(app)
      .post("/api/dot-bridge/pair")
      .set("Host", "novariumai.example")
      .set("Origin", "https://novariumai.example")
      .send({ threadId })
      .expect(200)
  ).body;
  const paired = {
    ...params,
    arguments: {
      thread_id: threadId,
      pairing_code: pair.pairingCode,
      target: pair.target,
    },
  };
  const sub = (await rpc("events/subscribe", paired)).body.result;
  assert.equal(JSON.stringify(sub).includes(secret), false);
  await request(app)
    .get("/api/dot-bridge")
    .query({ threadId })
    .set("X-Mock-Account", "member")
    .expect(403);
  await request(app)
    .post("/api/dot-bridge/requests")
    .send(input(sub.id))
    .expect(403);
  const task = (
    await request(app)
      .post("/api/dot-bridge/requests")
      .set("Host", "novariumai.example")
      .set("Origin", "https://novariumai.example")
      .send(input(sub.id))
      .expect(200)
  ).body;
  const read = (
    await rpc("tools/call", { name: "read_dot_request", arguments: args(task) })
  ).body.result.structuredContent;
  assert.equal(read.text, "synthetic unique marker 13c");
  const result = (
    await rpc("tools/call", {
      name: "return_dot_result",
      arguments: { ...args(task), result: "result" },
    })
  ).body.result.structuredContent;
  assert.equal(result.status, "completed");
  const state = (
    await request(app).get("/api/dot-bridge").query({ threadId }).expect(200)
  ).body;
  assert.equal(state.requests[0].threadId, threadId);
  assert.equal(state.requests[0].result, "result");
  assert.equal(JSON.stringify(state).includes(secret), false);
});

test("shared existing webhook sender signs exact body and denies non-public address", async () => {
  const callback = {
    id: "sub-id",
    url: "https://callback.example.org/",
    secret,
  };
  let requested = false;
  const transport = createCallbackSender(["callback.example.org"], {
    resolve: async () => [{ address: "169.254.169.254", family: 4 }],
    request() {
      requested = true;
    },
  });
  await assert.rejects(transport(callback, { eventId: "evt" }, "evt"));
  assert.equal(requested, false);
  assert.equal(
    sign(secret, "evt", "123", '{"eventId":"evt"}'),
    "v1," +
      (await import("node:crypto"))
        .createHmac("sha256", Buffer.alloc(32, 7))
        .update('evt.123.{"eventId":"evt"}')
        .digest("base64"),
  );
});

test("owner chat panel displays thread-scoped result as text; WebMCP resumes same request", async () => {
  const { JSDOM } = await import("jsdom");
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(
    new URL("../public/index.html", import.meta.url),
    "utf8",
  );
  const dom = new JSDOM(html, {
    url: "https://novariumai.example/",
    runScripts: "outside-only",
  });
  const win = dom.window;
  try {
    const requestId = "a".repeat(64),
      subscriptionId = "b".repeat(64);
    const tools = [];
    const calls = [];
    win.document.modelContext = {
      registerTool: async (tool) => tools.push(tool),
    };
    win.document.body.dataset.userRole = "owner";
    win.fetch = async (path, options) => {
      calls.push({ path, options });
      const data = path.includes("/requests/")
        ? { requestId, threadId, text: "marker" }
        : {
            enabled: true,
            connection: "paired-callback-unverified",
            eligible: true,
            subscriptions: [
              { subscriptionId, expiresAt: "2026-12-27T18:00:00Z" },
            ],
            requests: [
              {
                requestId,
                threadId,
                status: "completed",
                createdAt: "2026-12-27T15:00:00Z",
                completedAt: "2026-12-27T15:01:00Z",
                delivery: "accepted",
                source: "authenticated-chatgpt-connector",
                result: "<img src=x onerror=alert(1)> marker",
              },
            ],
          };
      return { ok: true, json: async () => data };
    };
    win.eval(
      readFileSync(new URL("../public/dot-bridge.js", import.meta.url), "utf8"),
    );
    win.NovariumDotBridge.setThread(threadId, true);
    win.document.getElementById("dotBridgeRefresh").click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(win.document.getElementById("dotBridgePanel").hidden, false);
    assert.match(
      win.document.getElementById("dotBridgeRequests").textContent,
      /<img src=x onerror=alert\(1\)> marker/u,
    );
    assert.equal(
      win.document.getElementById("dotBridgeRequests").querySelector("img"),
      null,
    );
    assert.equal(tools.length, 2);
    const message = tools.find((x) => x.name === "message_agent");
    await assert.rejects(
      message.execute({
        thread_id: "sess-" + randomUUID(),
        request_id: requestId,
      }),
    );
    assert.equal(
      (await message.execute({ thread_id: threadId, request_id: requestId }))
        .text,
      "marker",
    );
    assert.ok(calls.at(-1).path.endsWith("?threadId=" + threadId));
    win.NovariumDotBridge.setThread(threadId, false);
    assert.equal(win.document.getElementById("dotBridgePanel").hidden, true);
    assert.equal(
      win.document.getElementById("dotBridgeRequests").textContent,
      "",
    );
    await assert.rejects(
      message.execute({ thread_id: threadId, request_id: requestId }),
    );
  } finally {
    win.close();
  }
});

test("pairing requires an exclusively owned existing chat and explicit matching target/code", async () => {
  const { service, store, events } = fixture({ ownsThread: undefined });
  await assert.rejects(service.preparePair(owner, threadId));
  await store.set("synchron-conversation-memory-v1", "foreign", {
    ownerId: other.memoryOwnerId,
    sessionId: threadId,
    content: "never shared",
  });
  await assert.rejects(service.preparePair(owner, threadId));
  await store.set("synchron-conversation-memory-v1", "own", {
    ownerId: owner.memoryOwnerId,
    sessionId: threadId,
    content: "test",
  });
  await assert.rejects(service.preparePair(owner, threadId)); // mixed history is fail-closed
  await store.delete("synchron-conversation-memory-v1", "foreign");
  const paired = await pairParams(service);
  assert.equal(events.length, 0);
  await assert.rejects(
    service.subscribe(owner, {
      ...paired,
      arguments: { ...paired.arguments, pairing_code: "f".repeat(36) },
    }),
  );
  await assert.rejects(
    service.subscribe(owner, {
      ...paired,
      arguments: { ...paired.arguments, target: "anonymous" },
    }),
  );
  assert.equal(events.length, 0);
  const sub = await service.subscribe(owner, paired);
  const task = await service.create(owner, input(sub.id));
  await store.delete("synchron-conversation-memory-v1", "own");
  await assert.rejects(service.read(owner, args(task)));
  assert.equal((await service.status(owner, threadId)).eligible, false);
});

test("active marker is direct even beyond 100 expired legacy rows; per-thread retained request admission is bounded", async () => {
  const { service, store } = fixture();
  for (let i = 0; i < 100; i++)
    await store.set("novarium-dot-subscriptions-v1", `old-${i}`, {
      ownerId: owner.memoryOwnerId,
      threadId,
      expiresAt: "2000-01-01T00:00:00Z",
    });
  const sub = await service.subscribe(owner, await pairParams(service));
  const status = await service.status(owner, threadId);
  assert.equal(status.connection, "paired-callback-unverified");
  assert.equal(status.subscriptions[0].subscriptionId, sub.id);
  assert.equal(status.dotIdentityVerified, false);
  await assert.rejects(service.preparePair(owner, threadId));
  for (let i = 0; i < 20; i++) await service.create(owner, input(sub.id));
  await assert.rejects(
    service.create(owner, input(sub.id)),
    (error) => error.status === 429,
  );
  assert.equal((await service.status(owner, threadId)).requests.length, 20);
});

test("bounded cleanup scrubs expired text and removes callback/marker/result content via durable timestamp", async () => {
  const { service, store, advance } = fixture();
  const sub = await service.subscribe(owner, await pairParams(service));
  const a = await service.create(owner, input(sub.id));
  const b = await service.create(owner, input(sub.id));
  await service.complete(owner, { ...args(b), result: "synthetic result" });
  advance(3600001);
  assert.ok((await service.cleanupExpired()) >= 1);
  let saved = await store.get("novarium-dot-requests-v1", a.requestId);
  assert.equal(saved.data.prompt, null);
  assert.equal(saved.data.promptHash, null);
  assert.equal(saved.data.status, "expired");
  assert.equal(
    (await store.get("novarium-dot-requests-v1", b.requestId)).data.result,
    "synthetic result",
  );
  advance(86400001);
  await service.cleanupExpired();
  assert.equal(await store.get("novarium-dot-requests-v1", a.requestId), null);
  assert.equal(await store.get("novarium-dot-requests-v1", b.requestId), null);
  assert.equal(await store.get("novarium-dot-subscriptions-v1", sub.id), null);
});

test("callback deadline includes DNS and absolute HTTPS time, even without inactivity", async () => {
  const callback = {
    id: "sub-id",
    url: "https://callback.example.org/",
    secret,
  };
  let requested = false;
  const slowDns = createCallbackSender(["callback.example.org"], {
    deadlineMs: 15,
    resolve: () => new Promise(() => {}),
    request() {
      requested = true;
    },
  });
  await assert.rejects(
    slowDns(callback, { eventId: "evt" }, "evt"),
    /DNS deadline/,
  );
  assert.equal(requested, false);
  const { EventEmitter } = await import("node:events");
  let destroyed = false;
  const slowHttps = createCallbackSender(["callback.example.org"], {
    deadlineMs: 15,
    resolve: async () => [{ address: "8.8.8.8", family: 4 }],
    request(_url, _options, receive) {
      const req = new EventEmitter();
      const res = new EventEmitter();
      res.statusCode = 200;
      req.setTimeout = () => {};
      req.destroy = () => {
        destroyed = true;
      };
      req.end = () => {
        receive(res);
        res.emit("data", Buffer.from("x"));
      };
      return req;
    },
  });
  await assert.rejects(
    slowHttps(callback, { eventId: "evt" }, "evt"),
    /deadline exceeded/,
  );
  assert.equal(destroyed, true);
});

test("expired result is never returned even if bounded global sweep has many older records ahead", async () => {
  const { service, store, advance } = fixture();
  // Insert before current request, but expire later than creation so prepare
  // and create cannot sweep them away ahead of this regression.
  for (let i = 0; i < 30; i++)
    await store.set("novarium-dot-requests-v1", `older-${i}`, {
      ownerId: "another",
      status: "completed",
      result: "older private",
      purgeAt: new Date(Date.now() + 3600000),
    });
  const sub = await service.subscribe(owner, await pairParams(service));
  const a = await service.create(owner, input(sub.id));
  const marker = "private expiring result marker";
  await service.complete(owner, { ...args(a), result: marker });
  advance(86400001);
  const state = await service.status(owner, threadId);
  assert.equal(
    (await store.get("novarium-dot-requests-v1", a.requestId)).data.result,
    marker,
    "regression must leave the completed record physically unswept",
  );
  assert.equal(JSON.stringify(state).includes(marker), false);
  assert.equal(
    state.requests.some((row) => row.requestId === a.requestId),
    false,
  );
  await assert.rejects(service.forget(owner, a.requestId, threadId));
  await assert.rejects(service.cancel(owner, a.requestId, threadId));
  await assert.rejects(service.read(owner, args(a)));
  await assert.rejects(service.browserRead(owner, a.requestId, threadId));
  await assert.rejects(service.complete(owner, { ...args(a), result: marker }));
  await assert.rejects(
    service.browserReply(owner, a.requestId, threadId, marker),
  );
});

test("late purge never extends original expiry grace; waiting data outside grace is deleted", async () => {
  const { service, store, advance } = fixture();
  const sub = await service.subscribe(owner, await pairParams(service));
  const a = await service.create(owner, input(sub.id));
  const b = await service.create(owner, input(sub.id));
  advance(3600000 + 3600000);
  await service.cleanupExpired();
  const metadata = await store.get("novarium-dot-requests-v1", a.requestId);
  assert.equal(metadata.data.prompt, null);
  assert.equal(
    Date.parse(metadata.data.purgeAt),
    Date.parse(a.expiresAt) + 86400000,
  );
  // Simulate a waiting item whose sweep was delayed, and verify no new day
  // of retention is added based on the time the cleanup happens.
  const old = await store.get("novarium-dot-requests-v1", b.requestId);
  await store.set("novarium-dot-requests-v1", b.requestId, {
    ...old.data,
    status: "waiting",
    prompt: "private late",
    purgeAt: new Date(b.expiresAt),
  });
  advance(86400000);
  await service.cleanupExpired();
  assert.equal(await store.get("novarium-dot-requests-v1", a.requestId), null);
  assert.equal(await store.get("novarium-dot-requests-v1", b.requestId), null);
});

test("MCP and browser reads deny cancellation or revocation occurring during awaited grant check", async () => {
  for (const kind of ["mcp", "browser"])
    for (const action of ["cancel", "revoke", "grant-revoke"]) {
      let blocker = null,
        revoked = false;
      const { service } = fixture({
        assertGrant: async () => {
          if (blocker) {
            const waiting = blocker;
            blocker = null;
            waiting.start();
            await waiting.release;
            return;
          }
          if (revoked) throw Error("grant revoked");
        },
      });
      const sub = await service.subscribe(owner, await pairParams(service));
      const task = await service.create(owner, input(sub.id));
      let release, start;
      const entered = new Promise((resolve) => {
        start = resolve;
      });
      const waiting = new Promise((resolve) => {
        release = resolve;
      });
      blocker = { start, release: waiting };
      const read =
        kind === "mcp"
          ? service.read(owner, args(task))
          : service.browserRead(owner, task.requestId, threadId);
      await entered;
      if (action === "cancel")
        await service.cancel(owner, task.requestId, threadId);
      else if (action === "revoke")
        await service.revoke(owner, sub.id, threadId);
      else revoked = true;
      release();
      await assert.rejects(
        read,
        undefined,
        `${kind} ${action} during grant check must fail closed`,
      );
    }
});

test("atomic admission and completion reject durable grant/subscription revocation immediately before commit", async () => {
  const grants = "synchron-mcp-oauth-grants-v1",
    subs = "novarium-dot-subscriptions-v1",
    tasks = "novarium-dot-requests-v1";
  for (const action of [
    "subscribe",
    "create-grant",
    "create-subscription",
    "complete",
    "browserReply",
  ]) {
    const backing = createLocalDocumentStore();
    const grantData = {
      grantId: owner.grantId,
      subject: owner.id,
      memoryOwnerId: owner.memoryOwnerId,
      role: owner.role,
      clientId: owner.clientId,
      scopes: owner.scopes,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      revokedAt: null,
    };
    await backing.set(grants, owner.grantId, grantData);
    let revokeBeforeCommit = false,
      subId;
    const store = {
      ...backing,
      backend: "firestore",
      async commitOperations(operations) {
        // A checked grant is a dependency, never a set/delete operation.
        assert.ok(
          operations.every(
            (op) => op.collection !== grants || op.type === "verify",
          ),
        );
        if (revokeBeforeCommit) {
          revokeBeforeCommit = false;
          assert.ok(
            operations.some(
              (op) =>
                op.type === "verify" &&
                op.collection === grants &&
                op.id === owner.grantId &&
                op.updateTime,
            ),
          );
          if (action === "create-subscription") {
            const sub = await backing.get(subs, subId);
            assert.ok(
              operations.some(
                (op) =>
                  op.collection === subs &&
                  op.type === "verify" &&
                  op.id === subId,
              ),
            );
            await backing.set(subs, subId, {
              ...sub.data,
              revokedAt: new Date().toISOString(),
            });
          } else
            await backing.set(grants, owner.grantId, {
              ...grantData,
              revokedAt: new Date().toISOString(),
            });
        }
        return backing.commitOperations(operations);
      },
    };
    const { service, events } = fixture({
      documentStore: store,
      assertGrant: async () => {},
    });
    const paired = await pairParams(service);
    if (action === "subscribe") {
      revokeBeforeCommit = true;
      await assert.rejects(service.subscribe(owner, paired));
      assert.equal(
        (await backing.queryEqual(subs, "ownerId", owner.memoryOwnerId)).length,
        0,
      );
      assert.equal(
        events.filter((x) => x.payload.name === "dot.requested").length,
        0,
      );
      continue;
    }
    const sub = await service.subscribe(owner, paired);
    subId = sub.id;
    if (action.startsWith("create")) {
      revokeBeforeCommit = true;
      await assert.rejects(service.create(owner, input(sub.id)));
      assert.equal(
        (await backing.queryEqual(tasks, "ownerId", owner.memoryOwnerId))
          .length,
        0,
      );
      assert.equal(
        events.filter((x) => x.payload.name === "dot.requested").length,
        0,
      );
      continue;
    }
    const task = await service.create(owner, input(sub.id));
    revokeBeforeCommit = true;
    if (action === "complete")
      await assert.rejects(
        service.complete(owner, {
          ...args(task),
          result: "must never persist",
        }),
      );
    else
      await assert.rejects(
        service.browserReply(
          owner,
          task.requestId,
          threadId,
          "must never persist",
        ),
      );
    const row = await backing.get(tasks, task.requestId);
    assert.equal(row.data.status, "waiting");
    assert.equal(row.data.result, undefined);
    assert.ok((await backing.get(grants, owner.grantId)).data.revokedAt);
  }
});
