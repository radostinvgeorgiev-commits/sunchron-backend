import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";
import { GoogleAuth } from "google-auth-library";

Object.assign(process.env, {
  NODE_ENV: "test", MEMORY_BACKEND: "local", PERSISTENCE_BACKEND: "local",
  AI_CORE_PROVIDER: "vertex-gemini", VERTEX_AI_ENABLED: "true",
  VERTEX_AI_PROJECT_ID: "fixture-auto-project", VERTEX_AI_LOCATION: "global", VERTEX_AI_MODEL: "gemini-3.8-flash",
});
const { default: router } = await import("../src/routes/chat.js");
const { createPublicAiBudgetContext } = await import("../src/services/publicAiBudget.js");
const { getProductPlansService } = await import("../src/services/productPlansService.js");
const user = { role: "member", authProvider: "identity-platform", memoryOwnerId: "identity-platform:fixture-auto" };
function post(role, message, sessionId, extra = {}, reservations = []) {
  const identity = role === "owner" ? { role, memoryOwnerId: "fixture-auto-owner" } : user;
  const app = express().use(express.json(), (req, _res, next) => {
    req.owner = identity;
    next();
  }, createPublicAiBudgetContext({ reserve: async (_identity, credits, detail) => { reservations.push({ credits, provider: detail?.provider }); return "fixture"; } }), router);
  return request(app).post("/chat").set("Host", role === "owner" ? "cloudaicore.com" : "novariumai.com").send({ message, sessionId, model: "auto", primaryAvatar: true, ...extra });
}
function event(response, name) {
  const match = response.text.match(new RegExp(`event: ${name}\\ndata: (.+)\\n\\n`, "u"));
  assert.ok(match, response.text);
  return JSON.parse(match[1]);
}
// The synthetic fixture deliberately uses the global Vertex location. A
// parsed exact HTTPS origin and exact fixture paths are required; a hostname
// in another URL's userinfo, path, query or suffix is never a match.
const VERTEX_FIXTURE_PATH = "/v1/projects/fixture-auto-project/locations/global";
const OPEN_FIXTURE_PATH = `${VERTEX_FIXTURE_PATH}/endpoints/openapi/chat/completions`;
const GEMINI_FIXTURE_PATH = `${VERTEX_FIXTURE_PATH}/publishers/google/models/gemini-3.8-flash:generateContent`;
function fixtureVertexEndpoint(url) {
  const parsed = new URL(String(url));
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== "aiplatform.googleapis.com" ||
    parsed.origin !== "https://aiplatform.googleapis.com" ||
    parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash
  ) {
    throw new Error("Blocked non-fixture Vertex origin");
  }
  if (parsed.pathname === OPEN_FIXTURE_PATH) return "vertex-open";
  if (parsed.pathname === GEMINI_FIXTURE_PATH) return "vertex-gemini";
  throw new Error("Blocked non-fixture Vertex endpoint");
}

function mockProviders(t, { rejectOpen = null } = {}) {
  const calls = [];
  t.mock.method(GoogleAuth.prototype, "getClient", async () => ({ getRequestHeaders: async () => ({ Authorization: "Bearer fixture" }) }));
  t.mock.method(getProductPlansService(), "usage", async () => ({ remaining: 100 }));
  t.mock.method(getProductPlansService(), "useFreeChat", async () => false);
  t.mock.method(globalThis, "fetch", async (url, opts = {}) => {
    const provider = fixtureVertexEndpoint(url);
    const body = JSON.parse(opts.body || "{}");
    if (provider === "vertex-open") {
      calls.push({ provider: "vertex-open", model: body.model });
      if (rejectOpen) return Response.json({ error: { status: "fixture", message: "fixture" } }, { status: rejectOpen });
      return Response.json({ model: body.model, choices: [{ message: { content: "Synthetic answer" }, finish_reason: "stop" }] });
    }
    const model = "gemini-3.8-flash";
    // Internal intent/planning classifiers are separate, not final replies.
    if (body.generationConfig?.responseMimeType === "application/json") {
      return Response.json({ candidates: [{ content: { parts: [{ text: '{"action":"none","calls":[]}' }] } }] });
    }
    calls.push({ provider: "vertex-gemini", model });
    return Response.json({ modelVersion: model, candidates: [{ content: { parts: [{ text: "Synthetic answer" }] }, finishReason: "STOP" }] });
  });
  return calls;
}
test("synthetic fetch admits only exact configured Vertex HTTPS endpoints and blocks deceptive URLs", async (t) => {
  const calls = mockProviders(t);
  const request = { body: JSON.stringify({ model: "fixture-model" }) };
  const expected = "https://aiplatform.googleapis.com";
  for (const deceptive of [
    `https://aiplatform.googleapis.com.evil.example${OPEN_FIXTURE_PATH}`,
    `https://evil.example/aiplatform.googleapis.com${OPEN_FIXTURE_PATH}`,
    `https://evil.example/?next=${expected}${OPEN_FIXTURE_PATH}`,
    `https://aiplatform.googleapis.com@evil.example${OPEN_FIXTURE_PATH}`,
    `https://user:password@aiplatform.googleapis.com${OPEN_FIXTURE_PATH}`,
    `http://aiplatform.googleapis.com${OPEN_FIXTURE_PATH}`,
    `https://aiplatform.googleapis.com:444${OPEN_FIXTURE_PATH}`,
    `https://aiplatform.googleapis.com.${OPEN_FIXTURE_PATH}`,
    `https://europe-west1-aiplatform.googleapis.com${OPEN_FIXTURE_PATH}`,
    `${expected}/wrong${OPEN_FIXTURE_PATH}`,
    `${expected}/wrong?endpoint=${OPEN_FIXTURE_PATH}`,
    `${expected}${OPEN_FIXTURE_PATH}?redirect=https://evil.example`,
    "not-an-absolute-url",
  ]) {
    await assert.rejects(globalThis.fetch(deceptive, request));
  }
  assert.deepEqual(calls, [], "blocked URLs never reach synthetic provider handling");
  assert.equal((await globalThis.fetch(expected + OPEN_FIXTURE_PATH, request)).ok, true);
  assert.equal((await globalThis.fetch(expected + GEMINI_FIXTURE_PATH, request)).ok, true);
  assert.deepEqual(calls, [
    { provider: "vertex-open", model: "fixture-model" },
    { provider: "vertex-gemini", model: "gemini-3.8-flash" },
  ]);
});

const code = "Explain this snippet, without tools:\n```js\nconst n = 1;\n```";

test("actual member and owner chat Auto selects one configured text model, manual Gemini stays manual", async (t) => {
  const calls = mockProviders(t);
  for (const role of ["member", "owner"]) {
    const response = await post(role, code, `fixture-code-${role}`).expect(200);
    const result = event(response, "done");
    assert.equal(result.modelRouting.reason, "code-text");
    assert.equal(result.modelRouting.mode, "auto");
    assert.equal(result.provider, "vertex-open");
    assert.equal(result.model, "deepseek-ai/deepseek-v4.1-flash-maas");
  }
  const picked = await post("owner", code, "fixture-code-manual", { model: "vertex-gemini-3.8-flash" }).expect(200);
  assert.equal(event(picked, "done").modelRouting.reason, "explicit");
  assert.equal(event(picked, "done").provider, "vertex-gemini");
  assert.deepEqual(calls, [
    { provider: "vertex-open", model: "deepseek-ai/deepseek-v4.1-flash-maas" },
    { provider: "vertex-open", model: "deepseek-ai/deepseek-v4.1-flash-maas" },
    { provider: "vertex-gemini", model: "gemini-3.8-flash" },
  ]);
});

test("actual chat Auto known model rejection makes one fallback and identifies it", async (t) => {
  const calls = mockProviders(t, { rejectOpen: 404 });
  const result = event(await post("owner", code, "fixture-backup").expect(200), "done");
  assert.equal(result.modelRouting.reason, "code-text");
  assert.equal(result.modelRouting.fallback, true);
  assert.equal(result.modelRouting.fallbackReason, "VERTEX_OPEN_MODEL_NOT_FOUND");
  assert.equal(result.modelRouting.requestedProvider, "vertex-open");
  assert.equal(result.provider, "vertex-gemini");
  assert.deepEqual(calls.map(x => x.provider), ["vertex-open", "vertex-gemini"]);
});

test("actual chat Auto rate-limit does not retry and does not claim a model answered", async (t) => {
  const calls = mockProviders(t, { rejectOpen: 429 });
  const response = await post("owner", code, "fixture-quota").expect(200);
  assert.equal(event(response, "error").code, "VERTEX_OPEN_MODEL_RATE_LIMITED");
  assert.doesNotMatch(response.text, /event: done/u);
  assert.deepEqual(calls.map(x => x.provider), ["vertex-open"]);
});

test("owner Work Auto passes the selected model ID instead of resolving literal auto", async (t) => {
  const calls = mockProviders(t);
  const response = await post("owner", code, "fixture-work-auto", {
    mode: "work", workContext: { agent: { role: "coder", purpose: "Synthetic fixture", model: "auto" } },
  }).expect(200);
  assert.equal(event(response, "done").modelRouting.reason, "code-text");
  assert.equal(event(response, "done").provider, "vertex-open");
  const explicit = await post("owner", code, "fixture-work-manual", {
    mode: "work", workContext: { agent: { role: "coder", purpose: "Synthetic fixture", model: "vertex-gemini-3.8-flash" } },
  }).expect(200);
  assert.equal(event(explicit, "done").modelRouting.reason, "explicit");
  assert.equal(event(explicit, "done").provider, "vertex-gemini");
  assert.deepEqual(calls, [
    { provider: "vertex-open", model: "deepseek-ai/deepseek-v4.1-flash-maas" },
    { provider: "vertex-gemini", model: "gemini-3.8-flash" },
  ]);
});

test("member Auto uncertain 503 never starts or reserves another model attempt", async (t) => {
  const calls = mockProviders(t, { rejectOpen: 503 });
  const reserves = [];
  const response = await post("member", code, "fixture-uncertain", {}, reserves).expect(200);
  assert.equal(event(response, "error").code, "VERTEX_OPEN_MODEL_UPSTREAM_ERROR");
  assert.doesNotMatch(response.text, /event: done/u);
  assert.deepEqual(calls.map(x => x.provider), ["vertex-open"]);
  assert.deepEqual(reserves, [{ credits: 1, provider: "vertex-open" }]);
});

test("explicit manual model preserves its previous fallback behavior on 503", async (t) => {
  const calls = mockProviders(t, { rejectOpen: 503 });
  const result = event(await post("owner", code, "fixture-manual-fallback", {
    model: "vertex-deepseek-v4.1-flash",
  }).expect(200), "done");
  assert.equal(result.modelRouting.mode, "explicit");
  assert.equal(result.modelRouting.reason, "explicit");
  assert.equal(result.modelRouting.fallback, true);
  assert.equal(result.provider, "vertex-gemini");
  assert.deepEqual(calls.map(x => x.provider), ["vertex-open", "vertex-gemini"]);
});
