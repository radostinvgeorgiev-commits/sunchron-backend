import assert from "node:assert/strict";
import test from "node:test";

import { asksForSomething, shouldUseAgentPlanner } from "../src/services/agentPlannerService.js";

// Live 15.12.2026 (342ecad): „колко е доларът към еврото днес“ and „kakvo imam
// v kalendara utre i kakvi zadachi imam“ ran no tool, because only known
// words started the planner. A real question is now read by its meaning.

test("a real question in plain words, Cyrillic or Latin, is planned", () => {
  for (const message of [
    "колко е доларът към еврото днес",
    "kolko e dolara kum evroto dnes",
    "kakvo imam v kalendara utre i kakvi zadachi imam",
    "ще вали ли утре в Бургас",
    "намери ми добър сервиз във Варна",
    "Обясни какво е река.",
  ]) {
    assert.equal(shouldUseAgentPlanner(message, []), true, message);
  }
});

test("small talk and a very long text are not planned by meaning", () => {
  for (const message of ["Как си днес?", "как си", "благодаря много", "добро утро", "здравей", "ок", "супер, давай", "Какво можеш?", "What tools can you use?"]) {
    assert.equal(asksForSomething(message), false, message);
  }
  assert.equal(asksForSomething(`какво мислиш ${"дума ".repeat(400)}`), false);
});

test("Latin words reach the planner with Cyrillic beside them, and a hanging engine ends in a timeout", async () => {
  const { planCapabilities } = await import("../src/services/agentPlannerService.js");
  const seen = [];
  const plan = await planCapabilities({
    message: "kolko e dolara kum evroto dnes",
    vertexReady: true,
    vertexRequest: ({ input, signal }) => {
      seen.push(input[0].content);
      return new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
    },
    geminiApiKey: "",
    openAiApiKey: "test-key",
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ output_text: JSON.stringify({ requests: [{ capability: "fx.read", query: "USD EUR" }] }) }),
      text: async () => "",
    }),
    timeoutMs: 400,
  }).catch((error) => error);
  assert.match(seen[0], /същото на кирилица: колко е долара кум еврото днес/u);
  // The engine hung for the whole time: the answer is a timeout, not a hang.
  assert.equal(plan.code, "AGENT_PLANNER_TIMEOUT");
});

test("Vertex plans with little thinking, and is asked again without it if the model refuses the setting", async () => {
  const { planCapabilities } = await import("../src/services/agentPlannerService.js");
  const calls = [];
  const plan = await planCapabilities({
    message: "kolko e dolara kum evroto dnes",
    vertexReady: true,
    vertexRequest: async (options) => {
      calls.push(options.thinkingLevel || "none");
      if (options.thinkingLevel) throw Object.assign(new Error("bad"), { status: 400 });
      return JSON.stringify({ calls: [{ capability: "fx.read", request: "USD EUR" }] });
    },
    geminiApiKey: "",
    openAiApiKey: "",
  });
  assert.deepEqual(calls, ["LOW", "none"]);
  assert.ok(JSON.stringify(plan).includes("fx.read"));
});
