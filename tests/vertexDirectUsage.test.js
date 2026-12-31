import assert from "node:assert/strict";
import test from "node:test";

import express from "express";
import { GoogleAuth } from "google-auth-library";
import request from "supertest";

import { createDirectMessageRouter } from "../src/routes/directMessageRouter.js";
import { planCapabilities } from "../src/services/agentPlannerService.js";
import { setAiUsageRecorder } from "../src/services/novariumService.js";
import { requestPlainJson } from "../src/services/plainIntentService.js";

// The direct callers of the Vertex adapter, each through its own default
// route and the real adapter; only Google's sign-in, the network and the
// recorder are stand-ins.
const VERTEX_ENV = { VERTEX_AI_ENABLED: "true", VERTEX_AI_PROJECT_ID: "novarium-test" };
const USAGE = { inputTokens: 100, outputTokens: 100 };

function answer(text) {
  return Response.json({
    modelVersion: "gemini-3.8-flash",
    candidates: [{ content: { parts: [{ text }] } }],
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 80 },
  });
}

function fakeSignIn(t) {
  t.mock.method(GoogleAuth.prototype, "getClient", async () => ({
    getRequestHeaders: async () => ({ Authorization: "Bearer fake-adc-token" }),
  }));
  const before = Object.keys(VERTEX_ENV).map((key) => [key, process.env[key]]);
  Object.assign(process.env, VERTEX_ENV);
  const reports = [];
  setAiUsageRecorder((usage) => reports.push(usage));
  t.after(() => {
    setAiUsageRecorder(null);
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  return reports;
}

const reported = { provider: "vertex-gemini", model: "gemini-3.8-flash", ...USAGE };

test("the default Auto planner's Vertex call is counted once", async (t) => {
  const reports = fakeSignIn(t);
  const calls = await planCapabilities({
    message: "Колко е часът?",
    geminiApiKey: "",
    openAiApiKey: "",
    fetchImpl: async () => answer('{"calls":[]}'),
  });
  assert.deepEqual(calls, []);
  assert.deepEqual(reports, [reported]);
});

test("the plain words Vertex call is counted once, also when its answer is unusable", async (t) => {
  const reports = fakeSignIn(t);
  const ask = (text) => requestPlainJson({
    label: "test",
    content: "Здравей",
    apiKey: "",
    geminiApiKey: "",
    parse: (content) => (content === "добър" ? { ok: true } : null),
    fetchImpl: async () => answer(text),
  });
  assert.deepEqual(await ask("добър"), { ok: true });
  assert.deepEqual(reports, [reported]);
  // Google answered and billed it; only our reading of it failed.
  assert.equal(await ask("неразбираем"), null);
  assert.deepEqual(reports, [reported, reported]);
});

test("a translation is counted once and a cached one not again", async (t) => {
  const reports = fakeSignIn(t);
  let calls = 0;
  const router = createDirectMessageRouter({
    env: VERTEX_ENV,
    fetchImpl: async () => { calls += 1; return answer("Guten Tag"); },
  });
  const api = request(express().use(express.json(), router));
  const translate = () => api.post("/translate").send({ text: "Hello", targetLang: "de" }).expect(200);
  assert.deepEqual((await translate()).body, { translated: "Guten Tag", sameLanguage: false });
  assert.deepEqual((await translate()).body, { translated: "Guten Tag", sameLanguage: false });
  assert.equal(calls, 1);
  assert.deepEqual(reports, [reported]);
});

test("a failed Vertex call is not counted", async (t) => {
  const reports = fakeSignIn(t);
  for (const fetchImpl of [
    async () => Response.json({}, { status: 503 }),
    async () => Response.json({ candidates: [{ finishReason: "SAFETY" }], usageMetadata: { promptTokenCount: 5 } }),
    async () => { throw new Error("network"); },
  ]) {
    await requestPlainJson({
      label: "test", content: "Здравей", apiKey: "", geminiApiKey: "",
      parse: () => true, fetchImpl,
    });
  }
  assert.deepEqual(reports, []);
});

test("a failing recorder does not change the answer", async (t) => {
  fakeSignIn(t);
  for (const recorder of [
    () => { throw new Error("store down"); },
    async () => { throw new Error("store down"); },
  ]) {
    setAiUsageRecorder(recorder);
    const result = await requestPlainJson({
      label: "test", content: "Здравей", apiKey: "", geminiApiKey: "",
      parse: (content) => content, fetchImpl: async () => answer("добър"),
    });
    assert.equal(result, "добър");
  }
});
