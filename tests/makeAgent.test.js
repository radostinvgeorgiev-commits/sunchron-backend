import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import express from "express";
import request from "supertest";
import { createFirestoreTaskRunStore } from "../src/services/firestoreTaskRunStore.js";
import { cancelTaskRun, setFirestoreTaskRunStoreForTests } from "../src/services/taskRunService.js";
import { createFirestoreTaskStore } from "../src/services/firestoreTaskStore.js";
import { createLocalDocumentStore, getLocalDocumentStore } from "../src/services/localDocumentStore.js";
import { makeScenarioTaskIntent } from "../src/services/makeAgentIntent.js";
import {
  formatMakeScenarioRun,
  MAKE_SYNTHETIC_INPUT,
  runMakeScenarioTask,
} from "../src/services/makeAgentService.js";
import {
  disconnectMake,
  finishMakeConnection,
  getMakeAccessToken,
  getMakeConnectionStatus,
  MAKE_CONNECTION_COLLECTION,
  startMakeConnection,
} from "../src/services/makeOAuthService.js";
import { listAuditEvents } from "../src/services/permissionService.js";
import { createTaskDraft, listTasks } from "../src/services/taskManagementService.js";
import chat, { detectCapabilityRequests } from "../src/routes/chat.js";
import { resolveCapability } from "../src/tools/capabilityEngine.js";

const env = {
  MAKE_MCP_ENABLED: "true",
  MAKE_MCP_SCENARIO_TOOL: "scenario_run_1",
  MAKE_MCP_TOKEN_KEY: "k".repeat(40),
};
const ownerId = "owner-1";
const executeWrite = async ({ execute }) => execute();
const schema = {
  properties: { requestId: {}, text: {}, criterion: {} },
  required: ["text"],
};

// Make's sign-in and MCP server, answered locally.
function makeStub({ call, scope = "scenarios:run", scopes = ["scenarios:run"], tools } = {}) {
  const requests = [];
  const fetchImpl = async (url, options = {}) => {
    requests.push({ url, options });
    if (url.endsWith("oauth-protected-resource"))
      return Response.json({ authorization_servers: ["https://www.make.com/oauth"] });
    if (url.includes("oauth-authorization-server"))
      return Response.json({
        authorization_endpoint: "https://www.make.com/oauth/authorize",
        token_endpoint: "https://www.make.com/oauth/token",
        registration_endpoint: "https://www.make.com/oauth/register",
        code_challenge_methods_supported: ["S256"],
        scopes_supported: scopes,
      });
    if (url.endsWith("/register")) return Response.json({ client_id: "client-1" });
    if (url.endsWith("/token"))
      return Response.json({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600, scope });
    const message = JSON.parse(options.body);
    if (message.method === "notifications/initialized") return new Response(null, { status: 202 });
    const reply = (result) => Response.json({ jsonrpc: "2.0", id: message.id, result });
    if (message.method === "initialize") return reply({});
    if (message.method === "tools/list")
      return reply({ tools: tools || [{ name: "scenario_run_1", inputSchema: schema }, { name: "other" }] });
    return call ? call(message, reply) : reply({
      content: [{ type: "text", text: JSON.stringify({
        executionId: "exec1",
        outputs: { requestId: message.params.arguments.requestId, label: "positive" },
      }) }],
    });
  };
  const calls = () =>
    requests
      .filter((r) => r.options.body && String(r.options.body).includes('"tools/call"'))
      .map((r) => JSON.parse(r.options.body).params);
  return { fetchImpl, requests, calls };
}

async function world(stubOptions, { connect = true, db = createLocalDocumentStore() } = {}) {
  const client = createFirestoreTaskStore({ env, documentStore: db });
  const stub = makeStub(stubOptions);
  const options = { env, documentStore: db, fetchImpl: stub.fetchImpl };
  if (connect) {
    const url = new URL(await startMakeConnection(ownerId, options));
    await finishMakeConnection(ownerId, { code: "code-1", state: url.searchParams.get("state") }, options);
  }
  const task = await createTaskDraft({ ownerId, title: "Пробна класификация", note: "Лична бележка" }, { client });
  const input = {
    ownerId, role: "owner", sessionId: "chat-1",
    message: `Пусни Make сценария по задача ${task.id}`,
  };
  return {
    db, stub, options, task, input,
    run: (over = {}) => runMakeScenarioTask({ ...input, ...over }, { ...options, executeWrite }),
    notes: async () => (await listTasks({ ownerId }, { client }))[0].notes.map(({ text }) => text),
  };
}

test("only the direct command with one task id is routed to Make", () => {
  const id = "task-d9b4ee2f-fc65-412f-a754-b9b43898b794";
  assert.deepEqual(makeScenarioTaskIntent(`Пусни Make сценария по задача ${id}.`), { taskId: id });
  for (const text of [`Не пускай Make сценария по задача ${id}`, `Пусни Make сценария по задача ${id} и плати`, "Какво е Make?"])
    assert.equal(makeScenarioTaskIntent(text), null);
  assert.equal(
    detectCapabilityRequests(`run Make scenario for task ${id}`)[0].capability,
    "agent.make-scenario",
  );
  assert.equal(resolveCapability("agent.make-scenario").tool.id, "make-scenario");
});

test("sign-in asks only to run scenarios and keeps no readable token", async () => {
  const w = await world();
  const form = String(w.stub.requests.find((r) => r.url.endsWith("/token")).options.body);
  assert.match(form, /code_verifier=/u);
  const id = createHash("sha256").update(`make-connection-v1\0${ownerId}`).digest("hex");
  const rows = await w.db.get(MAKE_CONNECTION_COLLECTION, id);
  assert.ok((rows.data || rows).session);
  assert.doesNotMatch(JSON.stringify(rows), /access-1|refresh-1/u);
  assert.deepEqual(await getMakeConnectionStatus(ownerId, w.options), { configured: true, connected: true });
  assert.equal(await getMakeAccessToken(ownerId, w.options), "access-1");
  await assert.rejects(getMakeAccessToken("someone-else", w.options), { code: "MAKE_MCP_NOT_CONNECTED" });
});

test("a forged or repeated return and a broader right are refused", async () => {
  const w = await world({}, { connect: false });
  const url = new URL(await startMakeConnection(ownerId, w.options));
  assert.equal(url.searchParams.get("scope"), "scenarios:run");
  const state = url.searchParams.get("state");
  await assert.rejects(finishMakeConnection(ownerId, { code: "c", state: "x" }, w.options), { code: "MAKE_MCP_STATE_INVALID" });
  await finishMakeConnection(ownerId, { code: "c", state }, w.options);
  await assert.rejects(finishMakeConnection(ownerId, { code: "c", state }, w.options), { code: "MAKE_MCP_STATE_INVALID" });

  await assert.rejects(world({ scope: "scenarios:run scenarios:write" }), { code: "MAKE_MCP_TOKEN_FAILED" });
  await assert.rejects(world({ scopes: ["mcp:everything"] }), { code: "MAKE_MCP_OAUTH_UNSUPPORTED" });
});

test("one run with synthetic input gives one verified result on the task", async () => {
  const w = await world();
  const receipt = await w.run();
  assert.equal(receipt.state, "completed");
  assert.equal(receipt.matchesExpected, true);
  assert.deepEqual(w.stub.calls(), [
    { name: "scenario_run_1", arguments: { ...MAKE_SYNTHETIC_INPUT, requestId: receipt.runId } },
  ]);
  assert.doesNotMatch(JSON.stringify(w.stub.calls()), /Лична|Пробна класификация/u);
  assert.match((await w.notes()).at(-1), /label=positive/u);
  const again = await w.run();
  assert.equal(again.repeated, true);
  assert.equal(w.stub.calls().length, 1);
  assert.match(formatMakeScenarioRun(again), /не пускам втори път[^]*exec1/u);
});

test("a timeout or a bare acceptance is not success and is never repeated", async () => {
  for (const call of [
    () => { throw Object.assign(new Error("slow"), { name: "TimeoutError" }); },
    (_message, reply) => reply({ content: [{ type: "text", text: '{"executionId":"exec2"}' }] }),
    (_message, reply) => reply({ structuredContent: { outputs: { requestId: "other", label: "positive" } } }),
  ]) {
    const w = await world({ call });
    const first = await w.run();
    assert.notEqual(first.state, "completed");
    assert.match(formatMakeScenarioRun(first), /не отчитам успех/u);
    assert.equal((await w.run()).repeated, true);
    assert.equal(w.stub.calls().length, 1);
    assert.equal((await w.notes()).length, 1);
  }
});

test("member, missing setting, unconnected account and unknown scenario run nothing", async () => {
  const w = await world();
  await assert.rejects(w.run({ role: "member" }), { code: "MAKE_SCENARIO_OWNER_REQUIRED" });
  await assert.rejects(
    runMakeScenarioTask(w.input, { ...w.options, env: {}, executeWrite }),
    { code: "MAKE_MCP_NOT_CONFIGURED" },
  );
  const unconnected = await world({}, { connect: false });
  await assert.rejects(unconnected.run(), { code: "MAKE_MCP_NOT_CONNECTED" });
  for (const [tools, code] of [
    [[{ name: "other" }], "MAKE_SCENARIO_NOT_FOUND"],
    [[{ name: "scenario_run_1", inputSchema: { properties: { email: {} }, required: ["email"] } }], "MAKE_SCENARIO_CONTRACT"],
  ]) {
    const other = await world({ tools });
    await assert.rejects(other.run(), { code });
    assert.equal(other.stub.calls().length, 0);
  }
  assert.equal(w.stub.calls().length + unconnected.stub.calls().length, 0);
});

test("a clear refusal by Make frees the task for a new command", async () => {
  let refuse = true;
  const w = await world({
    call: (message, reply) =>
      refuse
        ? Response.json({ jsonrpc: "2.0", id: message.id, error: { code: -32602 } })
        : reply({ structuredContent: { requestId: message.params.arguments.requestId, label: "negative" } }),
  });
  await assert.rejects(w.run(), { code: "MAKE_MCP_REJECTED" });
  refuse = false;
  const receipt = await w.run();
  assert.equal(receipt.state, "completed");
  assert.equal(receipt.matchesExpected, false);
});

test("concurrent starts and retries after a local stop never repeat an uncertain Make call", async (t) => {
  const w = await world({ call: () => { throw new Error("timeout"); } });
  setFirestoreTaskRunStoreForTests(createFirestoreTaskRunStore({ env, documentStore: w.db }));
  t.after(() => setFirestoreTaskRunStoreForTests(null));
  const starts = await Promise.all([w.run(), w.run()]);
  const first = starts.find((run) => !run.repeated);
  assert.equal(first.state, "uncertain");
  assert.equal(w.stub.calls().length, 1);
  const stopped = await cancelTaskRun({ ownerId, runId: first.runId });
  assert.equal(stopped.status, "cancelled");
  for (const result of await Promise.all([w.run(), w.run()])) {
    assert.equal(result.repeated, true);
    assert.equal(result.state, "uncertain");
    assert.equal(result.attemptId, first.attemptId);
  }
  assert.equal(w.stub.calls().length, 1);
  assert.equal((await w.notes()).length, 1);
});

for (const race of ["disconnect", "reconnect", "disconnect and reconnect"]) {
  test(`late OAuth callback cannot undo ${race}`, async () => {
    const w = await world({}, { connect: false });
    const begin = async () => new URL(await startMakeConnection(ownerId, w.options)).searchParams.get("state");
    const state = await begin();
    const entered = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const old = finishMakeConnection(ownerId, { code: "old-code", state }, {
      ...w.options,
      fetchImpl: async (...args) => {
        entered.resolve();
        await resume.promise;
        return w.stub.fetchImpl(...args);
      },
    });
    await entered.promise;
    if (race.includes("disconnect")) await disconnectMake(ownerId, w.options);
    const next = race.includes("reconnect") ? await begin() : null;
    const id = createHash("sha256").update(`make-connection-v1\0${ownerId}`).digest("hex");
    const read = () => w.db.get(MAKE_CONNECTION_COLLECTION, id, { includeMetadata: true });
    const before = await read();
    resume.resolve();
    await assert.rejects(old, { code: "MAKE_MCP_STATE_INVALID" });
    assert.deepEqual(await read(), before);
    assert.equal((await getMakeConnectionStatus(ownerId, w.options)).connected, false);
    if (next) {
      assert.ok(before.data.pending);
      assert.ok(!JSON.stringify(before).includes(next));
      await finishMakeConnection(ownerId, { code: "new-code", state: next }, w.options);
      assert.equal(await getMakeAccessToken(ownerId, w.options), "access-1");
      assert.doesNotMatch(JSON.stringify(await read()), /access-1|refresh-1|old-code|new-code/u);
    } else assert.equal(before, null);
  });
}

test("POST /chat refuses members and verifies only a correlated Make result", async (t) => {
  const settings = { ...env, NODE_ENV: "test", PERSISTENCE_BACKEND: "local", MEMORY_BACKEND: "local", VERTEX_AI_ENABLED: "false" };
  for (const [key, value] of Object.entries(settings)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const db = getLocalDocumentStore();
  setFirestoreTaskRunStoreForTests(createFirestoreTaskRunStore({ env, documentStore: db }));
  t.after(() => setFirestoreTaskRunStoreForTests(null));
  const success = await world({}, { db });
  const slow = await world({ call: () => { throw new Error("timeout"); } }, { db, connect: false });
  let provider = success.stub;
  const unexpected = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url) !== "https://mcp.make.com") {
      unexpected.push(String(url));
      throw new Error("Unexpected network request");
    }
    return provider.fetchImpl(url, options);
  });
  const post = (w, role) => request(express().use(express.json(), (req, res, next) => {
    req.owner = { role, memoryOwnerId: ownerId };
    next();
  }, chat)).post("/chat").set("Host", "cloudaicore.com").send({
    message: w.input.message, sessionId: w.input.sessionId, primaryAvatar: true,
  });
  const done = (response) => JSON.parse(response.text.match(/event: done\r?\ndata: (.+)/u)[1]);
  const denied = await post(success, "member").expect(403);
  assert.equal(denied.body.code, "MAKE_SCENARIO_OWNER_REQUIRED");
  assert.equal(provider.calls().length, 0);
  const response = await post(success, "owner").expect(200);
  const result = done(response);
  assert.deepEqual(result.capabilities, ["agent.make-scenario"]);
  assert.equal(result.task.verified, true);
  const runId = result.makeReceipt.runId;
  assert.deepEqual(result.makeReceipt, {
    taskId: success.task.id, runId, state: "completed", executionId: "exec1", label: "positive", saved: true,
  });
  assert.match(response.text, /label=positive/u);
  assert.deepEqual(provider.calls(), [
    { name: env.MAKE_MCP_SCENARIO_TOOL, arguments: { ...MAKE_SYNTHETIC_INPUT, requestId: runId } },
  ]);
  const notes = async (id) => (await db.get(createFirestoreTaskStore({ env, documentStore: db }).collection, id)).data.notes;
  assert.equal((await notes(success.task.id)).length, 2);
  assert.ok((await notes(success.task.id)).at(-1).text.includes(runId));
  provider = slow.stub;
  const timeout = await post(slow, "owner").expect(200);
  const failed = done(timeout);
  assert.equal(failed.ok, false);
  assert.equal(failed.task.verified, false);
  assert.equal(failed.makeReceipt, undefined);
  assert.match(timeout.text, /Няма потвърден резултат/u);
  assert.equal(provider.calls().length, 1);
  assert.equal((await notes(slow.task.id)).length, 1);
  const outcomes = (await listAuditEvents(50, ownerId)).filter(
    (entry) => entry.action === "make.scenario.run" && entry.phase === "outcome",
  );
  assert.equal(outcomes.find((entry) => entry.resource === success.task.id)?.outcome, "succeeded");
  assert.equal(outcomes.find((entry) => entry.resource === slow.task.id)?.outcome, "failed");
  assert.deepEqual(unexpected, []);
});
