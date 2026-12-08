import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CHAT_MODEL_CHOICES,
  resolveChatModelChoice,
  resolveWorkAgentModel,
  resolveWorkAgentProvider,
} from "../src/services/workModeService.js";

test("chat model picker offers direct engine/model choices without auto", () => {
  assert.equal(CHAT_MODEL_CHOICES.some((choice) => choice.id === "auto"), false);
  for (const choice of CHAT_MODEL_CHOICES) {
    assert.ok(resolveWorkAgentProvider(choice.id), choice.id);
    assert.ok(
      ["vertex-gemini", "claude", "grok", "openai", "vertex-open"].includes(
        resolveWorkAgentProvider(choice.id),
      ),
      choice.id,
    );
  }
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

test("the header has a model picker and each message sends the choice", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const ui = readFileSync(new URL("../public/ui-refresh.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(html, /id="modelPickerBtn"/);
  assert.match(html, /id="modelPickerMenu"/);
  assert.match(ui, /fetch\("\/chat\/models"/);
  assert.match(ui, /novariumChatModel/);
  assert.match(app, /model: modelOverride \|\| globalThis\.SynchronUi\?\.chatModel\?\.\(\) \|\| "auto"/);
});
