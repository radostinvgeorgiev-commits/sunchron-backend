import assert from "node:assert/strict";
import test from "node:test";
import { formatAiCouncilReply, runAiCouncil } from "../src/services/aiCouncilService.js";

test("Council reply shows agree / differ / only-one sections", () => {
  const reply = formatAiCouncilReply({
    responses: [
      { provider: "claude", model: "c", text: "Б" },
      { provider: "gemini", model: "g", text: "А" },
    ],
    recommendation: "Направи А.",
    rationale: "x",
    agreements: ["А е по-евтино"],
    disagreements: ["Claude предпочита Б, Gemini — А"],
    unique: ["Gemini: има безплатен план"],
  });
  assert.match(reply, /✅ Съгласни\n- А е по-евтино/u);
  assert.match(reply, /⚖️ Различават се\n- Claude предпочита Б/u);
  assert.match(reply, /💡 Само един модел забеляза\n- Gemini: има безплатен план/u);
  assert.ok(reply.indexOf("✅ Съгласни") < reply.indexOf("Обща препоръка"));
});

const VERTEX_ENV = {
  VERTEX_AI_ENABLED: "true",
  VERTEX_AI_PROJECT_ID: "project-123",
};

test("the Google-only Council returns a Vertex answer without claiming independent review", async () => {
  const result = await runAiCouncil({
    message: "А или Б?",
    env: VERTEX_ENV,
    selectedProviders: ["gemini"],
    advisorRequesters: {
      gemini: async () => ({
        text: "А е по-безопасно.",
        provider: "vertex-gemini",
        model: "gemini-2.5-flash",
      }),
    },
  });
  assert.equal(result.responses.length, 1);
  assert.equal(result.responses[0].text, "А е по-безопасно.");
  assert.equal(result.arbiter, null);
  assert.equal(result.confidence, "low");
  assert.match(result.rationale, /няма независима проверка/u);
});

test("engines the Council does not offer, such as OpenAI, are rejected", async () => {
  await assert.rejects(
    runAiCouncil({
      message: "А или Б?",
      env: VERTEX_ENV,
      selectedProviders: ["openai", "gemini"],
    }),
    { code: "AI_COUNCIL_INVALID_PROVIDERS" },
  );
});

test("the composer can send the same question to Gemini and Gemma independently", async () => {
  const calls = [];
  const requester = (text) => async ({ model, input }) => {
    calls.push({ model, input });
    return { text, model };
  };
  const council = await runAiCouncil({
    message: "Дай гледна точка.",
    env: VERTEX_ENV,
    selectedProviders: ["vertex-gemini", "vertex-open"],
    advisorRequesters: {
      gemini: requester("Първа гледна точка."),
      "vertex-open": requester("Втора гледна точка."),
    },
  });
  assert.equal(calls.length, 2);
  assert.match(calls[1].model, /gemma-4/u);
  assert.equal(calls[0].input[0].content, calls[1].input[0].content);
  assert.equal(council.recommendation, "");
  const reply = formatAiCouncilReply(council);
  assert.match(reply, /Vertex Gemini[\s\S]*Vertex Gemma/u);
  assert.match(reply, /Няма автоматична обща препоръка/u);
});

test("if Gemini or Gemma fails, the Council still returns the available reply", async () => {
  const council = await runAiCouncil({
    message: "Сравни А и Б.",
    env: VERTEX_ENV,
    selectedProviders: ["gemini", "vertex-open"],
    advisorRequesters: {
      gemini: async () => ({ text: "А е достъпно.", model: "gemini" }),
      "vertex-open": async () => { throw Object.assign(new Error("not available"), { code: "VERTEX_OPEN_MODEL_NOT_FOUND" }); },
    },
  });
  assert.deepEqual(council.unavailableProviders, ["vertex-open"]);
  assert.equal(council.partial, true);
  assert.match(formatAiCouncilReply(council), /Не отговориха: Vertex Gemma/u);
});
