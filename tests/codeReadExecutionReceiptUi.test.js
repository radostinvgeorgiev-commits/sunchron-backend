import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
const start = app.indexOf("function showCodeReadExecutionReceipt(");
const end = app.indexOf("function cleanNextStep(", start);
assert.ok(start >= 0 && end > start);
const script = app.slice(start, end);
const sample = {
  version: 1, capability: "code.read", taskId: "12345678-1234-1234-1234-123456789012",
  origin: "capability_planner", tool: "github-read", outcome: "completed",
  planner: {status: "completed", provider: "vertex-gemini", modelReported: true, reportedModel: "gemini-fixture", adapterAttempts: 1},
};
function fixture(t, {owner = true, role = "owner"} = {}) {
  const {window} = new JSDOM('<div class="assistant-turn"><div id="answer">Actual commit</div><div class="message-actions"></div></div>');
  t.after(() => window.close());
  const doc = window.document;
  const render = new Function("document", "state", "isOwnerWorkCenter", "chatText", script + "\nreturn showCodeReadExecutionReceipt;")(doc, {authenticatedUser: {role}}, () => owner, x => x);
  return {doc, render: receipt => render(doc.getElementById("answer"), receipt), line: () => doc.querySelector(".code-read-execution-receipt")};
}
test("owner sees only bounded live receipt, including distinct planner and reported model", t => {
  const f = fixture(t);
  f.render(sample); f.render(sample);
  assert.equal(f.doc.querySelectorAll(".code-read-execution-receipt").length, 1);
  assert.match(f.line().textContent, /Избор от AI планировчик · Планът върнат · Vertex Gemini · gemini-fixture · Опити на адаптера: 1 · GitHub Read · Завършен · 12345678/u);
  assert.equal(f.doc.getElementById("answer").textContent, "Actual commit");
  assert.equal(f.line().nextElementSibling.className, "message-actions");
});
test("direct/failed provenance and unknown model are labeled without claiming AI selection", t => {
  const f = fixture(t);
  f.render({...sample, origin:"direct", outcome:"failed", tool:null, planner:{status:"not_used"}});
  assert.match(f.line().textContent, /Директен избор · Без AI планиране · Инструментът не е потвърден · Неуспешен/u);
  assert.doesNotMatch(f.line().textContent, /gemini-fixture|GitHub Read/u);
});
test("fallback remains fallback, unsafe model strings are not rendered", t => {
  const f = fixture(t);
  f.render({...sample, origin:"preplanner_fallback", planner:{...sample.planner, reportedModel:"<img src=x onerror=alert(1)>"}});
  assert.match(f.line().textContent, /Избор преди AI планиране.*Моделът не е потвърден от доставчика/u);
  assert.equal(f.line().querySelector("img"), null);
  assert.doesNotMatch(f.line().textContent, /onerror/u);
});
test("member, public surface, irrelevant and malformed receipt are never displayed", t => {
  for (const opts of [{owner:false}, {role:"member"}]) {
    const f = fixture(t, opts); f.render(sample); assert.equal(f.line(), null);
  }
  const f = fixture(t);
  for (const receipt of [{...sample, capability:"calendar.read"}, {...sample, taskId:"<script>"}, {...sample, origin:"made-up"}, null]) {
    f.render(receipt); assert.equal(f.line(), null);
  }
  assert.match(app, /if \(parsed\.data\?\.mode === "verified-tool-output" && parsed\.data\.executionReceipt\) \{\s*showCodeReadExecutionReceipt\(responseBubble, parsed\.data\.executionReceipt\);/u);
});

test("selected model providers are displayed as actual planner with the separate GitHub tool", t => {
  for (const [provider, label, model] of [["grok", "Grok", "grok-4.5"], ["vertex-open", "Vertex AI", "deepseek-ai/deepseek-v4.1-flash-maas"], ["vertex-open", "Vertex AI", "google/gemma-4-26b-a4b-it-maas"], ["claude", "Claude", "claude-opus-5-5"], ["openai", "OpenAI", "gpt-5.3-codex"], ["vertex-gemini", "Vertex Gemini", "gemini-3.8-flash"]]) {
    const f = fixture(t);
    f.render({...sample, planner:{...sample.planner, provider, reportedModel:model}});
    assert.ok(f.line().textContent.includes(`${label} · ${model}`));
    assert.match(f.line().textContent, /GitHub Read · Завършен/u);
    assert.doesNotMatch(f.line().textContent, /Моделът не е потвърден/u);
  }
});
