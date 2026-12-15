import assert from "node:assert/strict";
import test from "node:test";

import {
  analyzeImage,
  ImageServiceError,
  validateImageInput,
} from "../src/services/imageService.js";

const tinyPng = {
  dataUrl: "data:image/png;base64,iVBORw0KGgo=",
  mimeType: "image/png",
  name: "test.png",
};

test("image input validates supported base64 data URLs", () => {
  const result = validateImageInput(tinyPng);
  assert.equal(result.mimeType, "image/png");
  assert.ok(result.byteLength > 0);
});

test("image input rejects unsupported formats", () => {
  assert.throws(
    () =>
      validateImageInput({
        dataUrl: "data:image/gif;base64,R0lGODlh",
        mimeType: "image/gif",
      }),
    (error) =>
      error instanceof ImageServiceError && error.code === "UNSUPPORTED_IMAGE",
  );
});

test("vision uses OpenAI with text, context, and image", async () => {
  let request;
  const answer = await analyzeImage({
    image: tinyPng,
    prompt: "Какво виждаш?",
    context: "Отговаряй на български.",
    geminiAccessKey: "",
    modelAccessKey: "test-key",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "Виждам тестова снимка." } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  });

  assert.equal(answer, "Виждам тестова снимка.");
  assert.equal(request.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(request.options.headers.Authorization, "Bearer test-key");

  const body = JSON.parse(request.options.body);
  assert.equal(body.model, "gpt-4o-mini");
  assert.equal(body.stream, false);
  assert.equal(body.messages[0].content[0].type, "text");
  assert.match(body.messages[0].content[0].text, /Отговаряй на български/u);
  assert.equal(body.messages[0].content[1].type, "image_url");
  assert.equal(body.messages[0].content[1].image_url.url, tinyPng.dataUrl);
});

test("vision uses Gemini first when configured", async () => {
  let request;
  const answer = await analyzeImage({
    image: tinyPng,
    prompt: "Какво виждаш?",
    context: "Отговаряй на български.",
    geminiAccessKey: "g-key",
    geminiApiUrl: "https://gemini.test/v1beta",
    geminiModel: "gemini-3.8-flash",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Виждам снимка." }] } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  });

  assert.equal(answer, "Виждам снимка.");
  assert.equal(request.url, "https://gemini.test/v1beta/models/gemini-3.8-flash:generateContent");
  assert.equal(request.options.headers["x-goog-api-key"], "g-key");
});

const vertexEnv = { VERTEX_AI_ENABLED: "true", VERTEX_AI_PROJECT_ID: "novarium-test-1", VERTEX_AI_LOCATION: "global" };
const tinyPdf = { dataUrl: "data:application/pdf;base64,JVBERi0xLjQK", mimeType: "application/pdf", name: "a.pdf" };

test("vision reads a PDF through Vertex first, without the API keys", async () => {
  let call;
  const answer = await analyzeImage({
    image: tinyPdf,
    prompt: "Обобщи",
    env: vertexEnv,
    geminiAccessKey: "",
    claudeAccessKey: "",
    modelAccessKey: "",
    fetchImpl: async () => assert.fail("no key provider should be called"),
    requestVertex: async (options) => {
      call = options;
      return { text: "Документът е договор.", model: "gemini-test" };
    },
  });
  assert.equal(answer, "Документът е договор.");
  assert.equal(call.provider, "vertex-gemini");
  assert.equal(call.mediaParts[0].inlineData.mimeType, "application/pdf");
  assert.equal(call.mediaParts[0].inlineData.data, "JVBERi0xLjQK");
  assert.match(call.input[0].content, /Обобщи/u);
});

test("vision falls back to the Gemini key when Vertex fails", async () => {
  let url;
  const answer = await analyzeImage({
    image: tinyPng,
    env: vertexEnv,
    geminiAccessKey: "test-gemini",
    claudeAccessKey: "",
    fetchImpl: async (requestUrl) => {
      url = requestUrl;
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Снимка." }] } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
    requestVertex: async () => {
      throw Object.assign(new Error("quota"), { code: "VERTEX_GEMINI_RATE_LIMITED" });
    },
  });
  assert.equal(answer, "Снимка.");
  assert.match(url, /generateContent/u);
});

test("vision says the document failed when Vertex fails and no key is left", async () => {
  await assert.rejects(
    analyzeImage({
      image: tinyPdf,
      env: vertexEnv,
      geminiAccessKey: "",
      claudeAccessKey: "",
      modelAccessKey: "",
      requestVertex: async () => {
        throw new Error("down");
      },
    }),
    (error) => error instanceof ImageServiceError && error.code === "VISION_UPSTREAM_ERROR",
  );
});
