import test from "node:test";
import assert from "node:assert";
import {
  resolveVertexAiModel,
  VERTEX_AI_DEFAULT_MODEL,
} from "../src/services/vertexAiGeminiService.js";

test("Vertex AI default model is gemini-2.5-flash", () => {
  assert.strictEqual(VERTEX_AI_DEFAULT_MODEL, "gemini-2.5-flash");
  assert.strictEqual(resolveVertexAiModel({}), "gemini-2.5-flash");
});
