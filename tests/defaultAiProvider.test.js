import assert from "node:assert/strict";
import test from "node:test";

import { getConfiguredAiProvider } from "../src/services/novariumService.js";

const cloudRun = { K_SERVICE: "synchron-backend-google", GOOGLE_CLOUD_PROJECT: "test-project" };

test("on Cloud Run the site default is Gemini through Vertex AI, not the API key", () => {
  assert.equal(getConfiguredAiProvider({ ...cloudRun, GEMINI_API_KEY: "test-key" }), "vertex-gemini");
});

test("an explicit AI_CORE_PROVIDER still wins", () => {
  assert.equal(getConfiguredAiProvider({ ...cloudRun, AI_CORE_PROVIDER: "claude" }), "claude");
  assert.equal(getConfiguredAiProvider({ ...cloudRun, AI_CORE_PROVIDER: "gemini" }), "gemini");
});

test("outside Cloud Run, or with Vertex switched off, the Gemini API stays the default", () => {
  assert.equal(getConfiguredAiProvider({ GEMINI_API_KEY: "test-key" }), "gemini");
  assert.equal(getConfiguredAiProvider({ ...cloudRun, VERTEX_AI_ENABLED: "false" }), "gemini");
});
