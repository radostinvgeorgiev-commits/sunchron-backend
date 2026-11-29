import test from "node:test";
import assert from "node:assert/strict";

import {
  createGeminiLiveService,
  DEFAULT_LIVE_MODEL,
  LIVE_WS_URL,
} from "../src/services/geminiLiveService.js";

test("issues a single-use ephemeral token without exposing GEMINI_API_KEY", async () => {
  let sentBody = null;
  let sentKey = "";
  const service = createGeminiLiveService({
    env: { GEMINI_API_KEY: "secret-server-key" },
    profileContext: async () => "Мария, дизайнер",
    fetchImpl: async (_url, options) => {
      sentKey = options.headers["x-goog-api-key"];
      sentBody = JSON.parse(options.body);
      return new Response(JSON.stringify({ name: "auth_tokens/ephemeral-123" }), { status: 200 });
    },
  });

  const result = await service.createEphemeralToken("u-maria", { displayName: "Мария" });
  assert.equal(sentKey, "secret-server-key");
  assert.equal(sentBody.uses, 1);
  assert.equal(sentBody.bidiGenerateContentSetup.model, DEFAULT_LIVE_MODEL);
  assert.match(sentBody.bidiGenerateContentSetup.systemInstruction.parts[0].text, /Мария, дизайнер/u);
  assert.equal(result.token, "auth_tokens/ephemeral-123");
  assert.equal(result.wsUrl, LIVE_WS_URL);
  assert.doesNotMatch(JSON.stringify(result), /secret-server-key/u);
});

test("fails cleanly when GEMINI_API_KEY is missing", async () => {
  const service = createGeminiLiveService({ env: {} });
  await assert.rejects(() => service.createEphemeralToken("u-maria"), {
    code: "GEMINI_LIVE_NOT_CONFIGURED",
  });
});
