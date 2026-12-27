import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";

// A real chat router (not a stub capability), with local stores and a
// synthetic service identity/Logging response. No production API calls.
process.env.NODE_ENV = "test";
process.env.MEMORY_BACKEND = "local";
process.env.PERSISTENCE_BACKEND = "local";
process.env.GOOGLE_CLOUD_PROJECT = "fixture-project";
const { default: router, detectCapabilityRequests } = await import("../src/routes/chat.js");
const { executeCapability } = await import("../src/tools/capabilityEngine.js");
const { RUNTIME_LOG_CAPABILITY } = await import("../src/services/runtimeLogService.js");
const { listConversationMessages } = await import("../src/services/memoryService.js");

const buildId = "12345678-9abc-4def-b012-3456789abcde";
const prompt = `Прочети последните 3 записа от Cloud Build с инструмента read_runtime_logs (source=build, buildId=${buildId}) с текст`;
function app(role) {
  const server = express();
  server.use(express.json(), (req, res, next) => {
    if (!role) return res.status(401).end();
    req.owner = { role, memoryOwnerId: `fixture-${role}` };
    next();
  }, router);
  return server;
}
function syntheticLogging(t, payload, status = 200) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const host = new URL(url).hostname;
    calls.push({ host, body: options?.body ? JSON.parse(options.body) : null });
    if (host === "metadata.google.internal") return Response.json({ access_token: "synthetic-service-token" });
    assert.equal(host, "logging.googleapis.com", "no diagnostics, model or other external requests");
    return Response.json(payload, { status });
  });
  return calls;
}
function post(role, message, sessionId) {
  return request(app(role)).post("/chat").send({ message, sessionId, primaryAvatar: true });
}

test("owner chat calls actual read_runtime_logs once, with exact Build ID and limit; no model or diagnostics", async (t) => {
  const calls = syntheticLogging(t, { entries: [{
    timestamp: "2026-12-27T13:00:00Z", severity: "ERROR", textPayload: "failed step; password=hunter2 private@example.test github_pat_abcdefghijklmnopqrst",
    resource: { labels: { build_id: buildId } },
  }], nextPageToken: "not-shown" });
  assert.deepEqual(detectCapabilityRequests(prompt).map(({ capability, input }) => ({ capability, input })), [
    { capability: RUNTIME_LOG_CAPABILITY, input: { source: "build", buildId, limit: 3, includeText: true } },
  ]);
  const response = await post("owner", prompt, "fixture-build-one").expect(200);
  assert.deepEqual(calls.map(({ host }) => host), ["metadata.google.internal", "logging.googleapis.com"]);
  const body = calls[1].body;
  assert.match(body.filter, /resource.type="build"/u);
  assert.ok(body.filter.includes(`resource.labels.build_id="${buildId}"`));
  assert.equal(body.pageSize, 3);
  assert.match(response.text, /read_runtime_logs — Google Cloud Logging/u);
  assert.match(response.text, /failed step/u);
  assert.match(response.text, /2026-12-27T13:00:00\.000Z/u);
  assert.ok(response.text.includes(buildId));
  assert.match(response.text, /Има още записи/u);
  assert.match(response.text, /"mode":"verified-tool-output"/u);
  assert.doesNotMatch(response.text, /hunter2|private@example\.test|github_pat_|not-shown|Project Diagnostics/u);
  const history = await listConversationMessages("fixture-build-one", undefined, "fixture-owner");
  assert.doesNotMatch(history.at(-1).content, /failed step/u);
  assert.match(history.at(-1).content, /не се пази в историята/u);
});

test("owner runtime query reads exact Cloud Run source, shows empty result without pretending entries exist", async (t) => {
  const calls = syntheticLogging(t, {});
  const response = await post("owner", "Покажи последните 2 логове от Cloud Run за 3 часа ERROR", "fixture-run-empty").expect(200);
  assert.equal(calls.length, 2);
  assert.match(calls[1].body.filter, /resource.type="cloud_run_revision".*severity>=ERROR/u);
  assert.equal(calls[1].body.pageSize, 2);
  assert.match(response.text, /0 записа/u);
  assert.match(response.text, /Няма съвпадащи записи/u);
});

test("member and unauthenticated requests are denied without reading logs", async (t) => {
  const calls = syntheticLogging(t, {});
  await post("member", prompt, "fixture-member").expect(403);
  await post(null, prompt, "fixture-anon").expect(401);
  assert.deepEqual(calls, []);
});

test("403 and invalid Build ID are shown as failures, not diagnostics or success", async (t) => {
  const calls = syntheticLogging(t, { error: { message: "private-token-data" } }, 403);
  const response = await post("owner", prompt, "fixture-forbidden").expect(200);
  assert.match(response.text, /RUNTIME_LOGS_FORBIDDEN; HTTP 403/u);
  assert.match(response.text, /"ok":false/u);
  assert.doesNotMatch(response.text, /private-token-data/u);
  const invalid = await post("owner", "Покажи логове на Cloud Build (buildId=bad\"id)", "fixture-invalid").expect(200);
  assert.match(invalid.text, /RUNTIME_LOGS_INVALID_FILTER/u);
  assert.match(invalid.text, /"ok":false/u);
  assert.equal(calls.length, 2);
});

test("capability denies a member, absent role, and owner MCP agent without audit.read before network", async (t) => {
  const calls = syntheticLogging(t, {});
  for (const identity of [{ role: "member" }, undefined, { role: "owner", mode: "oauth2", scopes: ["synchron:agent.chat"] }]) {
    await assert.rejects(executeCapability(RUNTIME_LOG_CAPABILITY, {
      ownerId: "fixture-owner", identity, mcpRequest: true,
      input: { source: "build" },
    }), { code: "RUNTIME_LOGS_FORBIDDEN" });
  }
  assert.deepEqual(calls, []);
});


test("explicit log reads remain focused, no log read for a code logic question", () => {
  const request = detectCapabilityRequests("Прочети последните 2 логове от Cloud Build за 15 минути. Не използвай други инструменти.");
  assert.equal(request.length, 1);
  assert.equal(request[0].capability, RUNTIME_LOG_CAPABILITY);
  assert.equal(request[0].input.minutes, 15);
  assert.equal(request[0].input.includeText, false);
  assert.equal(detectCapabilityRequests("Провери backend логиката").some(({ capability }) => capability === RUNTIME_LOG_CAPABILITY), false);
  assert.equal(detectCapabilityRequests("Покажи последните логове от GitHub Actions").some(({ capability }) => capability === RUNTIME_LOG_CAPABILITY), false);
});
