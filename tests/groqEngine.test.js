import assert from "node:assert/strict";
import test from "node:test";

import {
  getAiProviderStatus,
  isAiProviderConfigured,
  requestAiResponse,
  requestGroqResponse,
} from "../src/services/novariumService.js";
import { createPublicAiBudgetContext } from "../src/services/publicAiBudget.js";
import { isKnownAutoModelRejection } from "../src/services/smartRoutingService.js";

const input = [{ role: "user", content: "здравей" }];
const answer = (body = {}) =>
  Response.json({
    model: "openai/gpt-oss-20b",
    choices: [{ message: { content: "добър ден" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 3, completion_tokens: 2 },
    ...body,
  });
const stub = (response = answer) => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    return response();
  };
  return { calls, fetchImpl };
};

test("without a key Groq is unavailable and nothing is sent", async () => {
  const { calls, fetchImpl } = stub();
  assert.equal(isAiProviderConfigured("groq", {}), false);
  assert.equal(getAiProviderStatus({}).providers.find(({ id }) => id === "groq").configured, false);
  await assert.rejects(requestGroqResponse({ apiKey: "", input, fetchImpl }), { code: "GROQ_NOT_CONFIGURED" });
  assert.equal(calls.length, 0);
});

test("one request to the fixed Groq address, with no tools or paid extras", async () => {
  const { calls, fetchImpl } = stub();
  const result = await requestAiResponse({
    provider: "groq",
    apiKey: "stub",
    apiUrl: "https://elsewhere.example",
    input,
    fetchImpl,
    jsonMode: true,
    requireReportedModel: true,
  });
  assert.equal(result.provider, "groq");
  assert.equal(result.reportedModel, "openai/gpt-oss-20b");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.groq.com/openai/v1/chat/completions");
  assert.deepEqual(Object.keys(calls[0].body).sort(), ["messages", "model", "response_format", "stream"]);
  await assert.rejects(requestGroqResponse({ apiKey: "stub", input, fetchImpl, model: "groq/compound" }), {
    code: "GROQ_MODEL_NOT_ALLOWED",
  });
  assert.equal(calls.length, 1);
});

test("a reached limit is one request, never a retry and never an automatic reroute", async () => {
  const { calls, fetchImpl } = stub(() => new Response("{}", { status: 429 }));
  const error = await requestGroqResponse({ apiKey: "stub", input, fetchImpl }).catch((caught) => caught);
  assert.equal(error.code, "GROQ_UPSTREAM_ERROR");
  assert.equal(error.status, 429);
  assert.equal(calls.length, 1);
  assert.equal(isKnownAutoModelRejection(error), false);
});

test("a member's call is counted to that member before it is sent; the owner's is not", async () => {
  const reserved = [];
  const context = createPublicAiBudgetContext({
    reserve: async (identity, credits, details) => {
      reserved.push({ identity: identity.memoryOwnerId, ...details });
      if (identity.memoryOwnerId === "broke") throw new Error("NO_UNITS");
    },
  });
  const { calls, fetchImpl } = stub();
  const as = (role, memoryOwnerId) =>
    new Promise((resolve, reject) => {
      context({ owner: { role, memoryOwnerId } }, {}, () => {
        requestGroqResponse({ apiKey: "stub", input, fetchImpl }).then(resolve, reject);
      });
    });
  await as("member", "member-a");
  await as("owner", "owner-a");
  await assert.rejects(as("member", "broke"), /NO_UNITS/u);
  assert.deepEqual(
    reserved.map(({ identity, provider }) => [identity, provider]),
    [["member-a", "groq"], ["broke", "groq"]],
  );
  assert.equal(calls.length, 2);
});
