import assert from "node:assert/strict";
import test from "node:test";

import {
  createMicrosoftFoundryService,
  extractMicrosoftFoundryOutputText,
  isMicrosoftFoundryConfigured,
  isMicrosoftOwnedFoundryModel,
} from "../src/services/microsoftFoundryService.js";
import {
  getAiProviderStatus,
  normalizeAiProvider,
} from "../src/services/novariumService.js";

const env = {
  FOUNDRY_PROJECT_ENDPOINT:
    "https://novarium.services.ai.azure.com/api/projects/novarium",
  FOUNDRY_MODEL_DEPLOYMENT: "novarium-phi4",
  FOUNDRY_MODEL_CATALOG_ID: "Phi-4",
  FOUNDRY_RESERVATION_USD_PER_CALL: "0.03",
};

test("Foundry admits only an explicit Microsoft-owned model catalog entry", () => {
  assert.equal(isMicrosoftOwnedFoundryModel("Phi-4"), true);
  assert.equal(
    isMicrosoftOwnedFoundryModel(
      "https://ai.azure.com/explore/models/Phi-4/version/7/registry/azureml",
    ),
    true,
  );
  assert.equal(isMicrosoftOwnedFoundryModel("gpt-4.1-mini"), false);
  assert.equal(isMicrosoftFoundryConfigured(env), true);
  assert.equal(
    isMicrosoftFoundryConfigured({
      ...env,
      FOUNDRY_MODEL_CATALOG_ID: "external-vendor-model",
    }),
    false,
  );
});

test("Foundry requests reserve spend before using the Microsoft deployment", async () => {
  const seen = {};
  const reservation = { id: "reserve-1" };
  const service = createMicrosoftFoundryService({
    env,
    projectClient: {
      getOpenAIClient() {
        return {
          responses: {
            async create(body, options) {
              seen.body = body;
              seen.options = options;
              return {
                output_text: "Работи от Microsoft Foundry.",
                usage: { input_tokens: 120, output_tokens: 30 },
              };
            },
          },
        };
      },
    },
    reserve: async (...args) => {
      seen.reserve = args;
      return reservation;
    },
    settle: async (reserved, usage) => {
      seen.settlement = { reserved, usage };
      return true;
    },
    release: async () => false,
  });
  const signal = new AbortController().signal;
  const result = await service.request({
    input: [{ role: "user", content: "Здравей" }],
    maxOutputTokens: 512,
    signal,
  });

  assert.equal(result.provider, "foundry");
  assert.equal(result.model, "Phi-4");
  assert.equal(result.deployment, "novarium-phi4");
  assert.equal(result.text, "Работи от Microsoft Foundry.");
  assert.equal(seen.body.model, "novarium-phi4");
  assert.equal(seen.body.max_output_tokens, 512);
  assert.equal(seen.body.store, false);
  assert.equal(seen.options.signal, signal);
  assert.equal(seen.reserve[1], "foundry");
  assert.equal(seen.reserve[4].fixedCostUsd, 0.03);
  assert.equal(seen.settlement.reserved, reservation);
  assert.deepEqual(seen.settlement.usage, {
    provider: "foundry",
    model: "Phi-4",
    inputTokens: 120,
    outputTokens: 30,
  });
});

test("Foundry configuration and output stay explicit in provider status", () => {
  assert.equal(normalizeAiProvider("foundry"), "foundry");
  const status = getAiProviderStatus({
    ...env,
    AI_CORE_PROVIDER: "foundry",
  });
  assert.equal(status.selectedProvider, "foundry");
  assert.equal(status.configured, true);
  assert.equal(
    status.providers.find((provider) => provider.id === "foundry")?.configured,
    true,
  );
  assert.equal(
    extractMicrosoftFoundryOutputText({
      output: [
        {
          type: "message",
          content: [
            { type: "output_text", text: "Първо" },
            { type: "output_text", text: " и второ" },
          ],
        },
      ],
    }),
    "Първо и второ",
  );
});
