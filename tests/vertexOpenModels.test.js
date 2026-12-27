import assert from "node:assert/strict";
import test from "node:test";

import {
  buildVertexOpenModelEndpoint,
  probeVertexOpenModels,
  requestVertexOpenModel,
} from "../src/services/vertexOpenModelsService.js";

const ENV = { K_SERVICE: "svc", GOOGLE_CLOUD_PROJECT: "project-123" };
const authClient = { getRequestHeaders: async () => ({ Authorization: "Bearer t" }) };

test("open models use the OpenAI-style Vertex endpoint per region", () => {
  assert.equal(
    buildVertexOpenModelEndpoint({ projectId: "project-123", location: "global" }),
    "https://aiplatform.googleapis.com/v1/projects/project-123/locations/global/endpoints/openapi/chat/completions",
  );
  assert.equal(
    buildVertexOpenModelEndpoint({ projectId: "project-123", location: "us-east5" }),
    "https://us-east5-aiplatform.googleapis.com/v1/projects/project-123/locations/us-east5/endpoints/openapi/chat/completions",
  );
});

test("an open model answer comes back with its text and cut-off flag", async () => {
  let sent;
  const result = await requestVertexOpenModel({
    env: ENV,
    model: "meta/llama-3.3-70b-instruct-maas",
    location: "us-central1",
    input: [{ role: "user", content: "Здравей" }],
    authClient,
    fetchImpl: async (url, options) => {
      sent = { url, body: JSON.parse(options.body) };
      return new Response(JSON.stringify({ choices: [{ message: { content: "Здрасти" }, finish_reason: "length" }] }));
    },
  });
  assert.equal(result.text, "Здрасти");
  assert.equal(result.truncated, true);
  assert.equal(sent.body.model, "meta/llama-3.3-70b-instruct-maas");
  assert.match(sent.url, /us-central1-aiplatform/u);
});

test("Google's own reason comes back with the error", async () => {
  await assert.rejects(
    requestVertexOpenModel({
      env: ENV,
      model: "x/y",
      location: "global",
      input: "hi",
      authClient,
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: { status: "PERMISSION_DENIED", message: "Model not enabled", details: [{ reason: "MODEL_NOT_ENABLED" }] } }), { status: 403 }),
    }),
    (error) => error.code === "VERTEX_OPEN_MODEL_FORBIDDEN" && error.reason === "MODEL_NOT_ENABLED: Model not enabled",
  );
});

test("the probe stops trying when its time is used up", async () => {
  const results = await probeVertexOpenModels({ env: ENV, budgetMs: 0, ask: async () => ({ text: "7" }) });
  assert.ok(results.every(({ ok, errors }) => !ok && errors.every((item) => item.includes("не стигна времето"))));
});

test("a missing model is reported, not thrown as a crash", async () => {
  await assert.rejects(
    requestVertexOpenModel({
      env: ENV,
      model: "x/y",
      location: "global",
      input: "hi",
      authClient,
      fetchImpl: async () => new Response("{}", { status: 404 }),
    }),
    (error) => error.code === "VERTEX_OPEN_MODEL_NOT_FOUND",
  );
  await assert.rejects(
    requestVertexOpenModel({ env: {}, model: "x/y", location: "global", input: "hi", authClient }),
    (error) => error.code === "VERTEX_OPEN_MODEL_DISABLED",
  );
});

test("the probe tries each region in turn and says which models answer", async () => {
  const results = await probeVertexOpenModels({
    env: ENV,
    marker: "42",
    ask: async ({ model, location }) => {
      if (model.startsWith("openai/gpt-oss") && location === "global") throw Object.assign(new Error(), { code: "VERTEX_OPEN_MODEL_NOT_FOUND" });
      if (model.startsWith("zai-org/")) throw Object.assign(new Error(), { code: "VERTEX_OPEN_MODEL_FORBIDDEN" });
      return { text: "42" };
    },
  });
  const gptOss = results.find(({ model }) => model.startsWith("openai/gpt-oss"));
  assert.equal(gptOss.ok, true);
  assert.equal(gptOss.location, "us-central1");
  // Llama 4 answers NOT_FOUND everywhere in this project (self-test 28.11).
  assert.equal(results.some(({ model }) => model.startsWith("meta/llama-4")), false);
  const glm = results.find(({ model }) => model.startsWith("zai-org/"));
  assert.equal(glm.ok, false);
  assert.equal(glm.errors.length, 1);
});

test("chat sends a picked open model to Vertex, members pay its credits", async () => {
  const { requestAiResponse } = await import("../src/services/novariumService.js");
  const { createPublicAiBudgetContext } = await import("../src/services/publicAiBudget.js");
  const reserved = [];
  const budget = createPublicAiBudgetContext({ reserve: async (_identity, credits, details) => reserved.push([credits, details.model]) });
  let body;
  const fetchImpl = async (_url, options) => {
    body = JSON.parse(options.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }));
  };
  const ask = (model) => requestAiResponse({
    provider: "vertex-open",
    model,
    env: ENV,
    input: [{ role: "user", content: "Здравей" }],
    fetchImpl,
    authClient,
  });
  const result = await new Promise((resolve, reject) =>
    budget({ owner: { role: "member", accountId: "a" } }, {}, () =>
      ask("zai-org/glm-5.2-maas").then(async (first) => {
        await ask("openai/gpt-oss-120b-maas");
        resolve(first);
      }, reject),
    ),
  );
  assert.deepEqual(reserved, [[2, "zai-org/glm-5.2-maas"], [1, "openai/gpt-oss-120b-maas"]]);
  assert.equal(body.max_tokens, 1024);
  assert.equal(result.text, "ok");
  assert.equal(result.provider, "vertex-open");
  assert.deepEqual(result.usage, { inputTokens: 10, outputTokens: 2 });
  assert.equal(body.model, "openai/gpt-oss-120b-maas");
});

test("a stopped chat stops the Vertex call", async () => {
  const stopper = new AbortController();
  stopper.abort();
  let aborted = false;
  await assert.rejects(
    requestVertexOpenModel({
      env: ENV,
      model: "x/y",
      location: "global",
      input: "hi",
      authClient,
      signal: stopper.signal,
      fetchImpl: async (_url, options) => {
        aborted = options.signal.aborted;
        throw new Error("aborted");
      },
    }),
    (error) => error.code === "VERTEX_OPEN_MODEL_TIMEOUT",
  );
  assert.equal(aborted, true);
});

test("the chat checks a member has enough units for the picked model first", async () => {
  const { creditsForChatModel } = await import("../src/services/novariumService.js");
  assert.equal(creditsForChatModel("zai-org/glm-5.2-maas"), 2);
  assert.equal(creditsForChatModel("claude-haiku-5-5"), 1);
  const { readFileSync } = await import("node:fs");
  const chat = readFileSync(new URL("../src/routes/chat.js", import.meta.url), "utf8");
  assert.match(chat, /PUBLIC_REQUEST_CREDITS \*\s*creditsForChatModel\(/u);
});

test("a picked open model has the full two minutes, not one", async (t) => {
  // Live 14.12: DeepSeek V4.1 Flash, picked by hand, fell to the backup on a
  // long answer: its own call stopped after 60 s.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { requestAiResponse } = await import("../src/services/novariumService.js");
  let aborted = false;
  const fetchImpl = (_url, options) =>
    new Promise((resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        aborted = true;
        reject(new Error("aborted"));
      });
      setTimeout(
        () => resolve(new Response(JSON.stringify({ choices: [{ message: { content: "дълъг отговор" } }] }))),
        90_000,
      );
    });
  const pending = requestAiResponse({
    provider: "vertex-open",
    model: "deepseek-ai/deepseek-v4.1-flash-maas",
    env: ENV,
    input: [{ role: "user", content: "Дълъг въпрос" }],
    fetchImpl,
    authClient,
  });
  for (let step = 0; step < 20 && !aborted; step += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(5_000);
  }
  const result = await pending;
  assert.equal(aborted, false);
  assert.equal(result.text, "дълъг отговор");
});

test("strict scoped Vertex MaaS attribution exposes upstream-reported model rather than echoing the requested one", async () => {
  const { requestAiResponse } = await import("../src/services/novariumService.js");
  const requested = "deepseek-ai/deepseek-v4.1-flash-maas";
  for (const reported of ["some-other-model", null, requested]) {
    const result = await requestAiResponse({
      provider: "vertex-open", model: requested, env: ENV, authClient,
      input: [{ role: "user", content: "synthetic" }],
      requireReportedModel: true, maxTokens: 2000,
      fetchImpl: async (_url, options) => {
        assert.equal(JSON.parse(options.body).model, requested);
        assert.equal(JSON.parse(options.body).max_tokens, 2000);
        return Response.json({ ...(reported ? { model: reported } : {}), choices: [{ message: { content: "ok" } }] });
      },
    });
    assert.equal(result.reportedModel, reported);
    assert.equal(result.model, reported || requested);
  }
});
