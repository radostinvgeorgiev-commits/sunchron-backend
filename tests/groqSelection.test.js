import assert from "node:assert/strict";
import test from "node:test";

import { planCapabilities } from "../src/services/agentPlannerService.js";
import { resolveAutoModelAttempts, resolveSmartModel } from "../src/services/smartRoutingService.js";
import {
  CHAT_MODEL_CHOICES,
  WORK_MODEL_CHOICES,
  resolveChatModelChoice,
  resolveWorkAgentModel,
  resolveWorkAgentProvider,
} from "../src/services/workModeService.js";

const ID = "groq-gpt-oss-20b";

test("Groq is picked only by name, in Chat and in Work", () => {
  assert.equal(resolveChatModelChoice(ID), ID);
  assert.ok(CHAT_MODEL_CHOICES.some(({ id }) => id === ID));
  assert.ok(WORK_MODEL_CHOICES.some(({ id }) => id === ID));
  assert.equal(resolveWorkAgentProvider(ID), "groq");
  assert.equal(resolveWorkAgentModel(ID), "openai/gpt-oss-20b");
});

test("Auto never routes to Groq", () => {
  for (const mode of ["chat", "work"]) {
    for (const message of ["здравей", "анализирай подробно архитектурата и кода на проекта"]) {
      const options = { defaultProvider: "vertex-gemini", isProviderConfigured: () => true };
      const decision = resolveSmartModel({ ...options, mode, message });
      const attempts = resolveAutoModelAttempts({ ...options, decision });
      assert.ok(attempts.every(({ provider }) => provider !== "groq"), JSON.stringify(attempts));
    }
  }
});

test("the picked Groq model plans the tools once, with no other provider behind it", async () => {
  const calls = [];
  const fail = Object.assign(new Error("limit"), { code: "GROQ_UPSTREAM_ERROR", status: 429 });
  await assert.rejects(
    planCapabilities({
      message: "провери задачите ми",
      selectedPlannerModel: ID,
      selectedProviderConfigured: () => true,
      selectedRequester: async (options) => {
        calls.push(options);
        throw fail;
      },
      openAiApiKey: "stub",
      geminiApiKey: "stub",
      vertexReady: true,
      vertexRequest: assert.fail,
    }),
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].provider, "groq");
  assert.equal(calls[0].model, "openai/gpt-oss-20b");
});
