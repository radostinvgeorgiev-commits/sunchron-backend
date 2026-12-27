import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { createPublicStatusHandler } from "../src/routes/health.js";

function call(handler, req = {}) {
  return new Promise((resolve) => {
    const headers = {};
    handler(req, { setHeader: (k, v) => (headers[k] = v), json: (body) => resolve({ body, headers }) });
  });
}
const probe = (rows) => async () => rows;

test("public status reports ok, partial and down without internal details", async () => {
  const all = await call(createPublicStatusHandler({
    ready: async () => true,
    probe: probe([
      { id: "claude", label: "Claude", configured: true, working: true, reason: null, model: "m" },
      { id: "openai", label: "OpenAI", configured: false, working: false, reason: "няма ключ" },
    ]),
    env: {},
  }));
  assert.equal(all.body.status, "ok");
  assert.deepEqual(all.body.models, [
    { name: "OpenAI", working: false, state: "disabled" },
    { name: "Claude", working: true, state: "working" },
  ]);
  assert.match(all.headers["Cache-Control"], /max-age=60/u);

  const partial = await call(createPublicStatusHandler({
    ready: async () => true,
    probe: probe([
      { id: "claude", label: "Claude", configured: true, working: true },
      { id: "openai", label: "OpenAI", configured: true, working: false },
      { id: "gemini", label: "Gemini", configured: true, working: false, reason: "503 secret detail" },
    ]),
    env: {},
  }));
  assert.equal(partial.body.status, "partial");
  assert.doesNotMatch(JSON.stringify(partial.body), /secret detail/u);

  const disabled = await call(createPublicStatusHandler({
    ready: async () => true,
    probe: probe([]),
    env: {},
  }));
  assert.deepEqual(disabled.body.models, [
    { name: "OpenAI", working: false, state: "disabled" },
    { name: "Claude", working: false, state: "disabled" },
  ]);

  const down = await call(createPublicStatusHandler({
    ready: async () => { throw new Error("x"); },
    probe: probe([{ id: "claude", label: "Claude", configured: true, working: true }]),
    env: {},
  }));
  assert.equal(down.body.status, "down");
  assert.equal(down.body.site, false);
});

test("status page, owner ratings and the owner's working rule are in place", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  assert.match(read("../server.js"), /app\.get\("\/status"/u);
  assert.doesNotMatch(read("../public/status.html"), /<script>(?!<\/script>)/u);
  assert.match(read("../public/status.js"), /fetch\("\/health\/status\?cached=1"/u);
  assert.match(read("../public/ai-spend.js"), /fetch\("\/api\/feedback\/summary"/u);
  assert.match(read("../AGENTS.md"), /агентът работи автономно и води/u);
  assert.match(read("../src/routes/chat.js"), /Основно правило на Радко: ти водиш/u);
});

test("cache-only public status never runs the paid provider probe and marks unknown", async () => {
  let paid = 0;
  const result = await call(createPublicStatusHandler({
    ready: async()=>true,
    probe: async()=>{paid++;throw Error("paid probe forbidden");},
    cachedProbe: () => [{id:"vertex-gemini",label:"Vertex Gemini",configured:true,working:null}],
    env:{},
  }),{query:{cached:"1"}});
  assert.equal(paid,0);
  assert.equal(result.body.status,"partial");
  assert.equal(result.body.probeMode,"cached");
  assert.equal(result.body.models.find(m=>m.name==="Vertex Gemini").state,"unknown");
});
