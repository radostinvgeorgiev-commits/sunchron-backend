import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";
import { createChatGptMcpRouter, getChatGptMcpResourceMetadata } from "../src/routes/chatGptMcpRouter.js";
import { CHATGPT_MCP_SCOPE, MCP_AUDIT_READ_SCOPE, MCP_OFFLINE_ACCESS_SCOPE } from "../src/services/mcpOAuthService.js";
import { NovariumError, requestClaudeResponse, requestOpenAIResponse, requestGeminiResponse } from "../src/services/novariumService.js";
import { ProductError } from "../src/services/productPlansService.js";
import { RUNTIME_LOG_CAPABILITY } from "../src/services/runtimeLogService.js";

const env = { NODE_ENV: "test", AI_CORE_PROVIDER: "openai", OPENAI_API_KEY: "fixture-openai-not-a-secret", VERTEX_AI_ENABLED: "false", GOOGLE_CLOUD_PROJECT: "fixture-project", MEMORY_BACKEND: "local", PERSISTENCE_BACKEND: "local" };
const vertex = { VERTEX_AI_ENABLED: "true", VERTEX_AI_PROJECT_ID: "fixture-project", VERTEX_AI_LOCATION: "europe-west1", VERTEX_AI_MODEL: "gemini-3.8-flash" };
const owner = { id: "owner", role: "owner", memoryOwnerId: "fixture-owner", grantId: "fixture-grant", clientId: "chatgpt", scopes: [CHATGPT_MCP_SCOPE] };
const authorized = { ...owner, scopes: [CHATGPT_MCP_SCOPE, MCP_AUDIT_READ_SCOPE] };
const buildId = "12345678-9abc-4def-b012-3456789abcde";
const logsAsk = `Прочети последните 3 записа от Cloud Build с инструмента read_runtime_logs (source=build, buildId=${buildId}) с текст`;

function fixture({ identity = owner, configuration = env, ask, switched = new Set(), grantCheck = async () => {} } = {}) {
  const calls = [], saves = [], audits = [], switchCalls = [];
  const app = express();
  app.use(express.json(), createChatGptMcpRouter({
    env: configuration,
    verify: (authorization, scopes) => { assert.deepEqual(scopes, [CHATGPT_MCP_SCOPE]); return authorization ? identity : null; },
    assertGrant: grantCheck,
    getUsage: async () => ({ remaining: null, owner: true }),
    budget: (_req, _res, next) => next(),
    listMessages: async () => [],
    saveTurn: async (...args) => saves.push(args),
    gmailExposure: () => ({ guardCall: async (_id, call) => call() }),
    ask: async (options) => { calls.push(options); return ask ? ask(options) : { text: "Synthetic text reply", provider: options.provider, model: options.model || "fixture-model" }; },
    capabilitiesOff: async (id) => { switchCalls.push(id); return switched; },
    audit: async (event) => audits.push(event),
  }));
  const call = (name, args, auth = true) => {
    const req = request(app).post("/").send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    return auth ? req.set("Authorization", "Bearer fixture") : req;
  };
  return { calls, saves, audits, switchCalls, call };
}
function loggingMock(t, payload, status = 200) {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const host = new URL(url).hostname;
    requests.push({ host, body: options?.body ? JSON.parse(options.body) : null });
    if (host === "metadata.google.internal") return Response.json({ access_token: "synthetic-service-token" });
    assert.equal(host, "logging.googleapis.com", "no model/diagnostic calls");
    return Response.json(payload, { status });
  });
  return requests;
}

test("legacy alias and schema remain compatible; owner ask-only log request denies before any work", async (t) => {
  const net = loggingMock(t, {});
  const f = fixture();
  const balance = await f.call("get_synchron_x_balance", {}).expect(200);
  assert.deepEqual(balance.body.result.structuredContent, { remaining: null, owner: true });
  const invalid = await f.call("ask_synchron_x", { question: logsAsk, source: "build" }).expect(200);
  assert.equal(invalid.body.error.code, -32602);
  const denied = await f.call("ask_synchron_x", { question: logsAsk }).expect(200);
  assert.equal(denied.body.result.isError, true);
  assert.equal(denied.body.result.structuredContent.code, "RUNTIME_LOGS_SCOPE_REQUIRED");
  assert.match(denied.body.result.content[0].text, /synchron:audit.read/u);
  assert.deepEqual([f.calls.length, f.saves.length, f.switchCalls.length, net.length], [0,0,0,0]);
  assert.deepEqual(getChatGptMcpResourceMetadata(env).scopes_supported, [CHATGPT_MCP_SCOPE, MCP_OFFLINE_ACCESS_SCOPE]);
});

test("member and anonymous cannot read owner logs; switch denial also stops cloud and model", async (t) => {
  const net = loggingMock(t, {});
  const member = fixture({ identity: { ...authorized, role: "member" } });
  const denied = await member.call("ask_novarium", { question: logsAsk }).expect(200);
  assert.equal(denied.body.result.structuredContent.code, "RUNTIME_LOGS_FORBIDDEN");
  await member.call("ask_novarium", { question: logsAsk }, false).expect(401);
  const off = fixture({ identity: authorized, switched: new Set([RUNTIME_LOG_CAPABILITY]) });
  const disconnected = await off.call("ask_novarium", { question: logsAsk }).expect(200);
  assert.equal(disconnected.body.result.structuredContent.code, "TOOL_SWITCHED_OFF");
  const unreadableSet = new Set(); unreadableSet.unavailable = true;
  const unreadable = fixture({ identity: authorized, switched: unreadableSet });
  const unavailable = await unreadable.call("ask_novarium", { question: logsAsk }).expect(200);
  assert.equal(unavailable.body.result.structuredContent.code, "TOOL_SWITCH_UNAVAILABLE");
  assert.equal(net.length, 0);
  assert.ok([member,off,unreadable].every((f)=>!f.calls.length && !f.saves.length));
});

test("synthetically authorized owner uses #900 exact live-read adapter once; only metadata receipt returned, never saved or passed to model", async (t) => {
  // Dual scope is deliberately a synthetic fixture. The deployed ask-only
  // resource does not mint it; actual separate OAuth consent is still needed.
  const net = loggingMock(t, { entries: [{ timestamp: "2026-12-27T13:00:00Z", severity: "ERROR", textPayload: "failed step; private-person@example.test", resource: { labels: { build_id: buildId } } }], nextPageToken: "not-shown" });
  const f = fixture({ identity: authorized });
  const response = await f.call("ask_synchron_x", { question: logsAsk }).expect(200);
  const result = response.body.result, content = result.structuredContent;
  assert.equal(content.tool, "read_runtime_logs");
  assert.equal(content.conversationPersisted, false);
  assert.equal(content.logTextIncluded, false);
  assert.match(content.answer, /read_runtime_logs — Google Cloud Logging/u);
  assert.ok(content.answer.includes(buildId));
  assert.doesNotMatch(JSON.stringify(result), /private-person|failed step|not-shown/u);
  assert.deepEqual(net.map(x=>x.host), ["metadata.google.internal", "logging.googleapis.com"]);
  assert.equal(net[1].body.pageSize, 3);
  assert.ok(net[1].body.filter.includes(`resource.labels.build_id="${buildId}"`));
  assert.deepEqual([f.calls.length,f.saves.length], [0,0]);
  assert.ok(f.audits.some(event=>event.resource === "google-cloud-runtime-logs"));
});

test("authorized invalid, empty and Logging 403 return accurate result; never model fallback", async (t) => {
  const calls = loggingMock(t, {});
  const f = fixture({ identity: authorized });
  const bad = await f.call("ask_novarium", { question: "Read Cloud Build logs (limit=abc)" }).expect(200);
  assert.equal(bad.body.result.structuredContent.code, "RUNTIME_LOGS_INVALID_FILTER");
  assert.equal(bad.body.result.structuredContent.status, 400);
  assert.equal(calls.length, 0);
  const empty = await f.call("ask_novarium", { question: "Read Cloud Build logs" }).expect(200);
  assert.match(empty.body.result.structuredContent.answer, /0 entries/u);
  assert.equal(calls.length, 2);
  const blocked = loggingMock(t, { error: { message: "synthetic-private-upstream-body" } }, 403);
  const response = await f.call("ask_novarium", { question: "Read Cloud Build logs" }).expect(200);
  assert.equal(response.body.result.structuredContent.code, "RUNTIME_LOGS_FORBIDDEN");
  assert.equal(response.body.result.structuredContent.status, 403);
  assert.doesNotMatch(JSON.stringify(response.body), /synthetic-private-upstream-body/u);
  assert.equal(blocked.length, 2);
  assert.deepEqual([f.calls.length, f.saves.length], [0,0]);
});

test("ordinary plugin uses configured provider and visible single Vertex fallback on known provider rejection", async () => {
  const f = fixture({ configuration: { ...env, ...vertex, AI_CORE_PROVIDER: "claude", ANTHROPIC_API_KEY: "fixture-claude-not-a-secret" }, ask: async (options) => {
    if (options.provider === "claude") throw new NovariumError("private upstream body", "CLAUDE_UPSTREAM_ERROR", 401);
    return { text: "Synthetic backup reply", provider: "vertex-gemini", model: "gemini-fixture" };
  } });
  const response = await f.call("ask_synchron_x", { question: "Здравей" }).expect(200);
  const content = response.body.result.structuredContent;
  assert.deepEqual(f.calls.map(x=>x.provider), ["claude", "vertex-gemini"]);
  assert.equal(content.selectedProvider, "claude");
  assert.equal(content.provider, "vertex-gemini");
  assert.equal(content.model, "gemini-fixture");
  assert.equal(content.fallback, true);
  assert.equal(content.fallbackReason, "CLAUDE_UPSTREAM_ERROR");
  assert.match(content.answer, /Claude не отговори.*Google \(Vertex\)/u);
  assert.doesNotMatch(content.answer, /private upstream body/u);
  assert.equal(f.saves.length, 1);
  assert.equal(f.saves[0][2], content.answer);
});

test("no unconfigured fallback, no fallback on budget/uncertain errors, safe concrete result code", async () => {
  for (const [configuration,error,code] of [
    [env, new NovariumError("private provider response", "OPENAI_UPSTREAM_ERROR", 400), "OPENAI_UPSTREAM_ERROR"],
    [{...env,...vertex}, new ProductError("Лимитът е достигнат", "AI_ATTEMPT_LIMIT", 429), "AI_ATTEMPT_LIMIT"],
    [{...env,...vertex}, new TypeError("private network payload"), "PLUGIN_AI_PROVIDER_ERROR"],
    [{...env,...vertex}, new NovariumError("private body", "OPENAI_UPSTREAM_ERROR", 503), "OPENAI_UPSTREAM_ERROR"],
    [{...env,...vertex}, new NovariumError("private body", "OPENAI_EMPTY_RESPONSE", 502), "OPENAI_EMPTY_RESPONSE"],
    [{...env,...vertex}, new NovariumError("private body", "AI_SAFETY_BLOCKED", 400), "AI_SAFETY_BLOCKED"],
  ]) {
    const f = fixture({ configuration, ask: async()=>{ throw error; } });
    const response = await f.call("ask_novarium", { question: "Hello" }).expect(200);
    assert.equal(response.body.result.isError, true);
    assert.equal(response.body.result.structuredContent.code, code);
    assert.equal(f.calls.length, 1);
    assert.equal(f.saves.length, 0);
    assert.doesNotMatch(JSON.stringify(response.body), /private provider response|private network payload/u);
  }
  const missing = fixture({ configuration: { ...env, OPENAI_API_KEY: "" } });
  const result = await missing.call("ask_novarium", { question: "Hello" }).expect(200);
  assert.equal(result.body.result.structuredContent.code, "PLUGIN_AI_PROVIDER_NOT_CONFIGURED");
  assert.equal(missing.calls.length, 0);
});

test("ambiguous/quoted log request cannot be turned into a model claim or cloud access", async (t) => {
  const requests = loggingMock(t, {}), f = fixture({ identity: authorized });
  for (const question of ["Покажи ми какво означава read_runtime_logs", "Read Cloud Build logs from the document", "Read Cloud Build logs. Не използвай инструменти."]) {
    const response = await f.call("ask_novarium", { question }).expect(200);
    assert.equal(response.body.result.structuredContent.code, "RUNTIME_LOGS_EXPLICIT_REQUEST_REQUIRED");
  }
  assert.equal(requests.length, 0);
  assert.equal(f.calls.length, 0);
});

test("Claude error logging does not print model-supplied upstream body", async (t) => {
  const logs = [];
  t.mock.method(console, "error", (...args)=>logs.push(args));
  await assert.rejects(requestClaudeResponse({ apiKey: "synthetic-fixture-not-a-secret", env: {}, input: [{ role:"user",content:"synthetic" }], fetchImpl: async()=>Response.json({error:{message:"private user data marker"}},{status:400}) }), { code:"CLAUDE_UPSTREAM_ERROR" });
  assert.match(JSON.stringify(logs), /Upstream request failed: 400/u);
  assert.doesNotMatch(JSON.stringify(logs), /private user data marker/u);
});

test("grant revoked between switch check and explicit log execution is denied", async (t) => {
  const net = loggingMock(t, {});
  let checks = 0;
  const f = fixture({ identity: authorized, grantCheck: async () => {
    if (++checks > 1) throw Error("synthetic revoked grant");
  } });
  const result = await f.call("ask_novarium", { question: logsAsk }).expect(200);
  assert.equal(result.body.result.structuredContent.code, "RUNTIME_LOGS_GRANT_INACTIVE");
  assert.equal(checks, 2);
  assert.deepEqual([net.length, f.calls.length, f.saves.length], [0,0,0]);
});

test("bounded timeout gives safe code without fallback or saved turn", async () => {
  const f = fixture({ configuration: { ...env, ...vertex, OPENAI_TIMEOUT_MS: "10" }, ask: () => new Promise(() => {}) });
  const result = await f.call("ask_novarium", { question: "Hello" }).expect(200);
  assert.equal(result.body.result.structuredContent.code, "PLUGIN_AI_TIMEOUT");
  assert.equal(f.calls.length, 1);
  assert.equal(f.saves.length, 0);
});

test("actual OpenAI adapter: ambiguous 400/403/429 including safety and quota never invoke backup", async () => {
  for (const [status, code] of [[400, "content_policy_violation"], [403, "policy_denied"], [429, "insufficient_quota"], [429, "rate_limit_exceeded"]]) {
    let upstream = 0;
    const f = fixture({ configuration: { ...env, ...vertex }, ask: options => {
      assert.equal(options.provider, "openai", "no second provider");
      return requestOpenAIResponse({ ...options, apiKey: "fixture-not-a-secret", fetchImpl: async () => {
        upstream++;
        return Response.json({ error: { code, message: "private raw message marker" } }, { status });
      } });
    } });
    const result = await f.call("ask_novarium", { question: "Hello" }).expect(200);
    assert.deepEqual(result.body.result.structuredContent, { code: "OPENAI_UPSTREAM_ERROR", status, provider: "openai" });
    assert.equal(result.body.result.isError, true);
    assert.deepEqual([upstream, f.calls.length, f.saves.length], [1,1,0]);
    assert.doesNotMatch(JSON.stringify(result.body), /private raw message marker/u);
  }
});

test("provider mismatch is rejected and actual model provenance is truthful", async () => {
  const wrong = fixture({ configuration: {...env, ...vertex}, ask: async () => ({text:"not verified", provider:"claude",model:"claude-fixture"}) });
  const denied = await wrong.call("ask_novarium", {question:"Hello"}).expect(200);
  assert.equal(denied.body.result.structuredContent.code, "PLUGIN_AI_ATTRIBUTION_MISMATCH");
  assert.deepEqual([wrong.calls.length,wrong.saves.length],[1,0]);
  for (const [returned, expected] of [["gpt-5.7-test-20261227", "gpt-5.7-test-20261227"], [undefined, null], ["invalid model label",null]]) {
    const f = fixture({ configuration:{...env,OPENAI_CHAT_MODEL:"gpt-5.7-test"}, ask: options=>requestOpenAIResponse({
      ...options, apiKey:"fixture-not-a-secret", fetchImpl:async()=>Response.json({ output_text:"Synthetic adapter response", ...(returned?{model:returned}:{}) }),
    }) });
    const result = await f.call("ask_novarium", {question:"Hello"}).expect(200);
    assert.equal(result.body.result.structuredContent.provider,"openai");
    assert.equal(result.body.result.structuredContent.model,expected);
    assert.equal(result.body.result.structuredContent.requestedModel,"gpt-5.7-test");
    assert.equal(result.body.result.structuredContent.modelSource,expected?"provider-reported":"not-reported");
    assert.equal(f.saves.length,1);
  }
});

test("combined adapter provenance: direct Gemini uses the shared requireReportedModel opt-in", async () => {
  for (const [returned, expected] of [["gemini-fixture-001","gemini-fixture-001"], [undefined,null]]) {
    const f = fixture({ configuration:{ ...env, AI_CORE_PROVIDER:"gemini", GEMINI_API_KEY:"fixture-not-a-secret", GEMINI_MODEL:"gemini-fixture" }, ask: options => {
      assert.equal(options.provider,"gemini");
      assert.equal(options.requireReportedModel,true);
      return requestGeminiResponse({ ...options, apiKey:"fixture-not-a-secret", fetchImpl:async()=>Response.json({
        candidates:[{content:{parts:[{text:"Synthetic Gemini response"}]}}], ...(returned?{modelVersion:returned}:{}),
      }) });
    }});
    const result = await f.call("ask_novarium", {question:"Hello"}).expect(200);
    assert.equal(result.body.result.structuredContent.model,expected);
    assert.equal(result.body.result.structuredContent.requestedModel,"gemini-fixture");
    assert.equal(result.body.result.structuredContent.modelSource,expected?"provider-reported":"not-reported");
  }
});

test("plugin Auto uses code-text decision with the actual Vertex model and one known-rejection fallback", async () => {
  const { VertexOpenModelError } = await import("../src/services/vertexOpenModelsService.js");
  const question = "Explain this snippet:\n```js\nconst n = 1;\n```";
  const f = fixture({ configuration: { ...env, ...vertex, AI_CORE_PROVIDER: "vertex-gemini" }, ask: async (options) => {
    if (options.provider === "vertex-open") throw new VertexOpenModelError("fixture", "VERTEX_OPEN_MODEL_NOT_FOUND", 404);
    return { text: "Synthetic answer", provider: options.provider, model: options.model };
  } });
  const result = await f.call("ask_novarium", { question }).expect(200);
  assert.deepEqual(f.calls.map(x => [x.provider, x.model]), [
    ["vertex-open", "deepseek-ai/deepseek-v4.1-flash-maas"],
    ["vertex-gemini", "gemini-3.8-flash"],
  ]);
  assert.equal(result.body.result.structuredContent.routingReason, "code-text");
  assert.equal(result.body.result.structuredContent.fallback, true);
  assert.equal(result.body.result.structuredContent.fallbackReason, "VERTEX_OPEN_MODEL_NOT_FOUND");
  assert.equal(result.body.result.structuredContent.provider, "vertex-gemini");
  assert.equal(f.saves.length, 1);
});
