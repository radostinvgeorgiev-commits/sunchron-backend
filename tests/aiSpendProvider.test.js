import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import { createAiSpendService } from "../src/services/aiSpendService.js";
import { createAiSpendRouter } from "../src/routes/aiSpendRouter.js";

const DOC = "synchron-ai-spend-v1/2027-01";
const MODEL = "gemini-3.8-flash";
const call = (provider, extra = {}) => ({ provider, model: MODEL, inputTokens: 100, outputTokens: 100, ...extra });

function memoryStore() {
  const docs = new Map();
  let version = 0;
  const store = {
    docs,
    conflicts: 0,
    async get(c, id, options = {}) {
      const row = docs.get(`${c}/${id}`);
      if (!row) return null;
      const copy = structuredClone(row);
      return options.includeMetadata ? copy : copy.data;
    },
    async set(c, id, data) {
      docs.set(`${c}/${id}`, { data: structuredClone(data), updateTime: String(++version) });
    },
    async commitOperations([op]) {
      const current = docs.get(`${op.collection}/${op.id}`);
      if ((op.createOnly && current) || (op.updateTime && current?.updateTime !== op.updateTime)) {
        store.conflicts++;
        throw new Error("conflict");
      }
      await store.set(op.collection, op.id, op.data);
    },
  };
  return store;
}

const service = (store) => createAiSpendService({ store, now: () => Date.UTC(2027, 0, 2) });
const rows = (summary) => summary.models.map((m) => [m.provider, m.model, m.calls, m.usd]).sort();

test("the same model from two providers gets two rows in either call order", async () => {
  for (const order of [["gemini", "vertex-gemini"], ["vertex-gemini", "gemini"]]) {
    const spend = service(memoryStore());
    for (const provider of order) await spend.record(call(provider));
    const summary = await spend.summary();
    assert.deepEqual(rows(summary), [
      ["gemini", MODEL, 1, 0.0009],
      ["vertex-gemini", MODEL, 1, 0.0009],
    ]);
    assert.equal(summary.totalUsd, 0.0018);
    assert.ok(summary.models.every((m) => m.legacy === false));
  }
});

test("the same provider and model are added into one row", async () => {
  const spend = service(memoryStore());
  await spend.record(call("vertex-gemini"));
  await spend.record(call("vertex-gemini", { model: `models/${MODEL}` }));
  const summary = await spend.summary();
  assert.deepEqual(rows(summary), [["vertex-gemini", MODEL, 2, 0.0018]]);
  assert.equal(summary.models[0].inputTokens, 200);
  assert.equal(summary.models[0].outputTokens, 200);
});

test("original model ids stay intact and look-alike keys do not collide", async () => {
  const spend = service(memoryStore());
  const long = "x".repeat(90);
  for (const [provider, model] of [
    ["vertex-gemini", "openai/gpt-oss-120b"],
    ["vertex-gemini", "openai_gpt-oss-120b"],
    ["a", "b:c"],
    ["a:b", "c"],
    ["a", `${long}1`],
    ["a", `${long}2`],
  ]) {
    await spend.record({ provider, model, inputTokens: 1, outputTokens: 1 });
  }
  const summary = await spend.summary();
  assert.equal(summary.models.length, 6);
  assert.ok(summary.models.some((m) => m.model === "openai/gpt-oss-120b"));
  assert.ok(summary.models.some((m) => m.model === `${long}2`));
});

test("two service instances lose nothing under compare-and-swap", async () => {
  const store = memoryStore();
  const [a, b] = [service(store), service(store)];
  await Promise.all([
    a.record(call("gemini")),
    b.record(call("vertex-gemini")),
    a.record(call("vertex-gemini")),
    b.record(call("gemini")),
  ]);
  assert.ok(store.conflicts > 0);
  const summary = await a.summary();
  assert.deepEqual(rows(summary), [
    ["gemini", MODEL, 2, 0.0018],
    ["vertex-gemini", MODEL, 2, 0.0018],
  ]);
  assert.equal(summary.totalUsd, 0.0036);
});

// Loads the real owner panel script and returns the lines it shows.
async function renderPanel(body) {
  const dom = new JSDOM('<div class="chat-input-area"><button id="sendBtn"></button></div>', {
    runScripts: "outside-only",
    url: "https://example.test/",
  });
  dom.window.fetch = async (url) => ({
    ok: true,
    status: 200,
    json: async () => (url === "/api/ai-spend" ? body : { models: [] }),
  });
  dom.window.eval(readFileSync(new URL("../public/ai-spend.js", import.meta.url), "utf8"));
  await dom.window.SynchronAiSpend.refresh();
  const lines = [...dom.window.document.querySelectorAll(".ai-spend-models li")].map((li) => li.textContent);
  dom.window.close();
  return lines;
}

const legacyEntry = { provider: "gemini", calls: 2, inputTokens: 200, outputTokens: 200, usd: 0.0018, priced: true };

test("the old model-only aggregate is kept as is, shown unattributed and not counted twice", async () => {
  const store = memoryStore();
  await store.set("synchron-ai-spend-v1", "2027-01", {
    month: "2027-01", totalUsd: 0.0018, models: { [MODEL]: legacyEntry },
  });
  const spend = service(store);
  await spend.record(call("vertex-gemini"));
  await spend.record(call("gemini"));
  assert.deepEqual(store.docs.get(DOC).data.models, { [MODEL]: legacyEntry });
  const summary = await spend.summary();
  assert.equal(summary.totalUsd, 0.0036);
  assert.equal(summary.models.length, 3);
  const [old] = summary.models.filter((m) => m.legacy);
  assert.deepEqual(old, { ...legacyEntry, model: MODEL, provider: null, legacy: true });
  assert.equal(summary.models.reduce((n, m) => n + m.calls, 0), 4);
  assert.equal(summary.models.reduce((n, m) => n + m.usd, 0).toFixed(6), "0.003600");
});

test("the owner panel renders the route response with provider and legacy uncertainty", async () => {
  const store = memoryStore();
  await store.set("synchron-ai-spend-v1", "2027-01", {
    month: "2027-01", totalUsd: 0.0018, models: { [MODEL]: legacyEntry },
  });
  const spend = service(store);
  await spend.record(call("vertex-gemini"));
  await spend.record(call("gemini"));
  await spend.record(call("", { model: "mystery" }));
  const router = createAiSpendRouter({ service: spend });
  const handler = router.stack.find((l) => l.route?.path === "/").route.stack[0].handle;
  let body;
  await handler({}, { json: (value) => (body = value) });

  const lines = await renderPanel(body);
  assert.deepEqual(lines.sort(), [
    "gemini-3.8-flash · Gemini API — $0.001 · 1 заявки",
    "gemini-3.8-flash · Vertex AI — $0.001 · 1 заявки",
    "gemini-3.8-flash · стар общ отчет, доставчик непотвърден — $0.002 · 2 заявки",
    "mystery · доставчик непотвърден — без цена · 1 заявки",
  ]);
});

test("a row without an explicit legacy: false is never shown with a confirmed provider", async () => {
  // The old API (rollback or mixed versions) sends the first caller's provider and no marker.
  const oldApiRow = { model: MODEL, ...legacyEntry };
  for (const marker of [{}, { legacy: null }, { legacy: 0 }, { legacy: "false" }, { legacy: true }]) {
    const lines = await renderPanel({
      month: "2027-01", totalUsd: 0.0018, limitUsd: 10, percent: 0, models: [{ ...oldApiRow, ...marker }],
    });
    assert.deepEqual(lines, ["gemini-3.8-flash · стар общ отчет, доставчик непотвърден — $0.002 · 2 заявки"]);
  }
});
