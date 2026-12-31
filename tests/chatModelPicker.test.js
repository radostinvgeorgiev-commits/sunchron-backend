import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CHAT_MODEL_CHOICES,
  configuredComparisonCandidates,
  resolveChatModelChoice,
  resolveWorkAgentModel,
  resolveWorkAgentProvider,
} from "../src/services/workModeService.js";

test("chat model picker offers Auto plus direct engine/model choices", () => {
  assert.equal(CHAT_MODEL_CHOICES.filter(({ id }) => id === "auto").length, 1);
  for (const choice of CHAT_MODEL_CHOICES.filter(({ id }) => id !== "auto")) {
    assert.ok(resolveWorkAgentProvider(choice.id), choice.id);
    assert.ok(
      ["vertex-gemini", "claude", "grok", "groq", "openai", "vertex-open"].includes(
        resolveWorkAgentProvider(choice.id),
      ),
      choice.id,
    );
  }
});

test("blind comparison includes all configured real candidates, including the first Gemini model but never Auto", () => {
  const all = configuredComparisonCandidates(() => true);
  assert.deepEqual(all.map(({ id }) => id), CHAT_MODEL_CHOICES.filter(({ id }) => id !== "auto").map(({ id }) => id));
  const configured = configuredComparisonCandidates(provider => ["vertex-gemini", "claude"].includes(provider));
  assert.ok(configured.some(({ id }) => id === "vertex-gemini-3.8-flash"));
  assert.deepEqual([...new Set(configured.map(({ provider }) => provider))], ["vertex-gemini", "claude"]);
  assert.equal(configuredComparisonCandidates(() => false).length, 0);
});

test("only known, non-auto model ids are accepted from the chat body", () => {
  assert.equal(
    resolveChatModelChoice("vertex-gemini-3.8-flash"),
    "vertex-gemini-3.8-flash",
  );
  assert.equal(resolveChatModelChoice("claude-opus"), "claude-opus");
  assert.equal(resolveChatModelChoice("auto"), undefined);
  assert.equal(resolveChatModelChoice("grok-4.5"), undefined);
  assert.equal(resolveChatModelChoice("gpt-5.6-sol"), undefined);
  assert.equal(resolveChatModelChoice("gemini-2.5-flash"), undefined);
  assert.equal(resolveChatModelChoice({}), undefined);
  assert.equal(resolveChatModelChoice(undefined), undefined);
});

test("chat route reads the picked model, keeps Work mode on its agent and falls back to default", () => {
  const source = readFileSync(new URL("../src/routes/chat.js", import.meta.url), "utf8");
  assert.match(source, /router\.get\("\/models"/);
  assert.match(source, /interactionMode === "work" \? undefined : resolveChatModelChoice\(model\)/);
  assert.match(source, /if \(chatModelChoice\) \{/);
});

test("the header has a model picker and ordinary messages send the choice", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const ui = readFileSync(new URL("../public/ui-refresh.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(html, /id="modelPickerBtn"/);
  assert.match(html, /id="modelPickerMenu"/);
  assert.match(ui, /load\("\/chat\/models"/);
  assert.match(ui, /fetch\(path, \{ credentials: "same-origin" \}\)/);
  assert.match(ui, /novariumChatModel/);
  assert.match(app, /model: ownerGitHubHeadRead \? "auto" : modelOverride \|\| globalThis\.SynchronUi\?\.chatModel\?\.\(\) \|\| "auto"/);
});
