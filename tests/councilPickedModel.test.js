import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import {
  councilEngineForChatModel,
  isMultiEngineCouncilRequest,
  runAiCouncil,
  withPickedCouncilEngine,
} from "../src/services/aiCouncilService.js";

const vertexEnv = {
  VERTEX_AI_ENABLED: "true",
  VERTEX_AI_PROJECT_ID: "novarium-test-12345",
  VERTEX_AI_LOCATION: "us-central1",
  VERTEX_AI_MODEL: "gemini-2.5-flash",
};

test("every model in the chat picker has a Council engine", () => {
  assert.equal(councilEngineForChatModel("grok"), "grok");
  assert.equal(councilEngineForChatModel("openai"), "openai");
  assert.equal(councilEngineForChatModel("vertex-deepseek-v4.1-flash"), "deepseek");
  assert.equal(councilEngineForChatModel("claude-opus"), "claude");
  assert.equal(councilEngineForChatModel("vertex-gemma-4-26b"), "vertex-open");
  assert.equal(councilEngineForChatModel("vertex-gemini-3.8-flash"), "gemini");
  assert.equal(councilEngineForChatModel("auto"), undefined);
  assert.equal(councilEngineForChatModel(undefined), undefined);
});

test("the Council also asks the model picked below", () => {
  assert.deepEqual(withPickedCouncilEngine(["vertex-gemini"], "grok"), ["vertex-gemini", "grok"]);
  assert.deepEqual(withPickedCouncilEngine(undefined, "vertex-deepseek-v4.1-flash"), ["gemini", "deepseek"]);
  // Already chosen, "auto", or no room: the person's own choice stays as is.
  assert.deepEqual(withPickedCouncilEngine(["vertex-gemini"], "vertex-gemini-3.8-flash"), ["vertex-gemini"]);
  assert.deepEqual(withPickedCouncilEngine(["claude"], undefined), ["claude"]);
  const five = ["vertex-gemini", "vertex-open", "gemini-api", "claude", "grok"];
  assert.deepEqual(withPickedCouncilEngine(five, "openai"), five);
});

test("GPT and DeepSeek answer in the Council through their own providers", async () => {
  const seen = [];
  const council = await runAiCouncil({
    message: "Кой е следващият ход?",
    env: vertexEnv,
    selectedProviders: ["openai", "deepseek"],
    advisorRequesters: {
      openai: async (options) => {
        seen.push(["openai", options.model]);
        return { text: "Отговор от GPT.", model: "gpt-5.3-codex" };
      },
      deepseek: async (options) => {
        seen.push(["deepseek", options.model]);
        return { text: "Отговор от DeepSeek.", model: options.model };
      },
      gemini: async () => ({
        text: JSON.stringify({
          recommendation: "Да.", rationale: "Защото.", risks: [], nextSteps: [],
          confidence: "medium", agreements: [], disagreements: [], unique: [],
        }),
        model: "gemini-2.5-flash",
      }),
    },
  });
  assert.deepEqual(seen.sort(), [
    ["deepseek", "deepseek-ai/deepseek-v4.1-flash-maas"],
    ["openai", undefined],
  ]);
  assert.deepEqual(council.responses.map(({ provider }) => provider).sort(), ["deepseek", "openai"]);
});

test("advice in a sentence does not start the Council", () => {
  assert.equal(
    isMultiEngineCouncilRequest("Отговори конкретно, без общи съвети. Кажи и кой модел си."),
    false,
  );
  assert.equal(isMultiEngineCouncilRequest("Искам съвет от трите модела."), true);
  assert.equal(isMultiEngineCouncilRequest("Сравни моделите Gemini и Grok."), true);
});

test("the page offers GPT and DeepSeek and ticks the picked model when the Council opens", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /name="councilProvider" value="openai"/u);
  assert.match(html, /name="councilProvider" value="deepseek"/u);
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /if \(state\.councilMode\) checkPickedCouncilEngine\(\);/u);
  assert.match(app, /"vertex-deepseek-v4\.1-flash": "deepseek"/u);
  const route = readFileSync(new URL("../src/routes/chat.js", import.meta.url), "utf8");
  assert.match(route, /selectedProviders: withPickedCouncilEngine\(\s*councilProviders,\s*resolveChatModelChoice\(model\),?\s*\)/u);
});
