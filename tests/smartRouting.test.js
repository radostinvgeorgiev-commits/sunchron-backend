import assert from "node:assert/strict";
import test from "node:test";
import {
  buildModeBehaviorRule,
  classifyTaskComplexity,
  hasExplicitMediaIntent,
  inferChatSpecialist,
  parseDirectImageRequest,
  selectSmartModel,
  isAutoSimpleChat,
} from "../src/services/smartRoutingService.js";

test("inferChatSpecialist matches clear topic domains and stays null for general chat", () => {
  assert.equal(inferChatSpecialist("Здравей"), null);
  assert.equal(inferChatSpecialist("Какво е времето днес?"), null);
  assert.equal(inferChatSpecialist("Помогни ми с грешка в JavaScript функция"), "programmer");
  assert.equal(inferChatSpecialist("Провери този договор за наем и чл. 228"), "lawyer");
  assert.equal(inferChatSpecialist("Как се осчетоводява фактура с ДДС за НАП?"), "accountant");
  assert.equal(inferChatSpecialist("Напиши реклама и пост за Инстаграм"), "marketing");
  assert.equal(inferChatSpecialist("Преведи този текст на английски"), "translator");
  assert.equal(inferChatSpecialist("Каква рецепта за вечеря с пиле предлагаш?"), "chef");
});

test("hasExplicitMediaIntent avoids offering pictures in plain chat", () => {
  assert.equal(hasExplicitMediaIntent("Как да организирам деня си?"), false);
  assert.equal(hasExplicitMediaIntent("Обясни ми какво е инфлация"), false);
  assert.equal(hasExplicitMediaIntent("Нарисувай картинка на планина"), true);
  assert.equal(hasExplicitMediaIntent("Напиши реклама за кафене с картинки и видео"), true);
});

test("classifyTaskComplexity and selectSmartModel route simple vs complex tasks economically", () => {
  assert.equal(classifyTaskComplexity({ message: "Здравей", mode: "chat" }), "simple");
  assert.equal(classifyTaskComplexity({ message: "Колко е часът в Токио?", mode: "chat" }), "simple");
  assert.equal(
    classifyTaskComplexity({ message: "Анализирай подробно този договор и направи план по стъпки", mode: "chat" }),
    "complex",
  );
  assert.equal(
    classifyTaskComplexity({ message: "Подготви структурата на новия модул за фактуриране", mode: "work" }),
    "complex",
  );

  const allConfigured = () => true;
  assert.equal(
    selectSmartModel({
      mode: "chat",
      message: "Колко е 2+2?",
      isProviderConfigured: allConfigured,
    }),
    "vertex-gemini-3.8-flash",
  );
  assert.equal(
    selectSmartModel({
      mode: "work",
      message: "Анализирай кода и подготви план по стъпки за рефакториране",
      isProviderConfigured: allConfigured,
    }),
    "vertex-gemini-3.8-flash",
  );
  // Explicit user choice always wins.
  assert.equal(
    selectSmartModel({
      mode: "chat",
      explicitModel: "vertex-gemini-2.5-flash",
      message: "Здравей",
      isProviderConfigured: allConfigured,
    }),
    "vertex-gemini-2.5-flash",
  );
});

test("auto never answers with the small open model and plain auto talk stays free", () => {
  const onlyOpen = (provider) => provider === "vertex-open";
  assert.equal(selectSmartModel({ mode: "chat", message: "zdrasti kak si", isProviderConfigured: onlyOpen }), undefined);
  assert.equal(isAutoSimpleChat({ mode: "chat", message: "kakvo e vremeto dnes" }), true);
  assert.equal(isAutoSimpleChat({ mode: "chat", explicitModel: "claude", message: "здравей" }), false);
  assert.equal(isAutoSimpleChat({ mode: "work", message: "здравей" }), false);
  assert.equal(
    isAutoSimpleChat({ mode: "chat", message: "Анализирай подробно този договор и направи план по стъпки" }),
    false,
  );
});

test("buildModeBehaviorRule separates Chat vs Work and enforces Bulgarian orthography", () => {
  const chatBg = buildModeBehaviorRule({ mode: "chat", language: "bg" });
  const workBg = buildModeBehaviorRule({ mode: "work", language: "bg" });
  assert.match(chatBg, /РЕЖИМ ЧАТ/u);
  assert.match(chatBg, /1\., 2\., 3\./u);
  assert.match(chatBg, /правописни/u);
  assert.match(workBg, /РЕЖИМ РАБОТА/u);
  assert.match(workBg, /1\., 2\., 3\./u);
  assert.match(workBg, /правописни/u);
});

test("parseDirectImageRequest triggers immediately for direct picture commands and ignores video/ad campaigns", () => {
  assert.deepEqual(parseDirectImageRequest("направи картинка на планина при залез"), {
    count: 1,
    prompt: "планина при залез",
  });
  assert.deepEqual(parseDirectImageRequest("нарисувай 2 картинки на чаша кафе"), {
    count: 2,
    prompt: "чаша кафе",
  });
  assert.deepEqual(parseDirectImageRequest("draw a futuristic neon city"), {
    count: 1,
    prompt: "futuristic neon city",
  });
  // Multi-media ad/video requests go to the AI model, not direct image bypass.
  assert.equal(parseDirectImageRequest("Напиши реклама за кафене с картинки и видео"), null);
  assert.equal(parseDirectImageRequest("Какво е времето днес?"), null);
});

test("codex models never get the reasoning effort they refuse", async () => {
  const { openAIReasoningEffort } = await import("../src/services/novariumService.js");
  assert.equal(openAIReasoningEffort("gpt-5.3-codex", "none"), "low");
  assert.equal(openAIReasoningEffort("gpt-5.3-codex", "minimal"), "low");
  assert.equal(openAIReasoningEffort("gpt-5.3-codex", "high"), "high");
  assert.equal(openAIReasoningEffort("gpt-5.6", "none"), "none");
});

test("typed Auto decision routes code by role or structured context, but not images, premium choices, or unavailable models", async () => {
  const { resolveSmartModel, resolveAutoModelAttempts, AUTO_AVATAR_MODEL, AUTO_FALLBACK_MODEL } = await import("../src/services/smartRoutingService.js");
  const all = () => true;
  const config = { defaultProvider: "vertex-gemini", isProviderConfigured: all };
  assert.deepEqual(resolveSmartModel({ ...config, message: "Здравей" }), { modelId: AUTO_AVATAR_MODEL, reason: "plain-chat", complexity: "simple" });
  assert.equal(resolveSmartModel({ ...config, message: "Анализирай подробно този договор" }).reason, "complex-general");
  const code = { ...config, message: "Обясни какво прави тази функция и сравни различни варианти", assistant: "programmer" };
  const decision = resolveSmartModel(code);
  assert.deepEqual(decision, { modelId: AUTO_FALLBACK_MODEL, reason: "code-text", complexity: "complex" });
  assert.ok(Object.isFrozen(decision));
  assert.equal(resolveSmartModel({ ...code, mode: "work", workRole: "coder", assistant: null }).modelId, AUTO_FALLBACK_MODEL);
  assert.equal(resolveSmartModel({ ...code, assistant: null, message: "Review this snippet:\n```js\nx += 1\n```" }).modelId, AUTO_FALLBACK_MODEL);
  assert.equal(resolveSmartModel({ ...code, hasImage: true }).reason, "vision");
  assert.equal(resolveSmartModel({ ...code, hasImage: true }).modelId, AUTO_AVATAR_MODEL);
  assert.equal(resolveSmartModel({ ...code, allowCodeRouting: false }).modelId, AUTO_AVATAR_MODEL);
  assert.equal(resolveSmartModel({ ...code, isProviderConfigured: p => p === "vertex-gemini" }).modelId, AUTO_AVATAR_MODEL);
  assert.equal(resolveSmartModel({ ...code, explicitModel: "claude-opus" }).modelId, "claude-opus");
  assert.equal(resolveSmartModel({ ...code, defaultProvider: "openai" }).reason, "configured-default");
  assert.deepEqual(resolveAutoModelAttempts({ decision, ...config }), [
    { provider: "vertex-open", model: "deepseek-ai/deepseek-v4.1-flash-maas" },
    { provider: "vertex-gemini", model: "gemini-3.8-flash" },
  ]);
  assert.deepEqual(resolveAutoModelAttempts({ decision: resolveSmartModel({ ...code, hasImage: true }), ...config, hasImage: true }), [
    { provider: "vertex-gemini", model: "gemini-3.8-flash" },
  ]);
  assert.deepEqual(resolveAutoModelAttempts({ decision, ...config, isProviderConfigured: () => false }), []);
  assert.equal(resolveAutoModelAttempts({ decision, ...config, isProviderConfigured: p => p === "vertex-gemini" }).length, 1);
});

test("Auto retries known model rejection only; not budget, quota, refusal, transport, or uncertain timeout", async () => {
  const { isKnownAutoModelRejection } = await import("../src/services/smartRoutingService.js");
  const { NovariumError } = await import("../src/services/novariumService.js");
  const { VertexAiGeminiError } = await import("../src/services/vertexAiGeminiService.js");
  const { VertexOpenModelError } = await import("../src/services/vertexOpenModelsService.js");
  const { ProductError } = await import("../src/services/productPlansService.js");
  assert.equal(isKnownAutoModelRejection(new VertexAiGeminiError("fixture", "VERTEX_GEMINI_MODEL_NOT_FOUND", 404)), true);
  assert.equal(isKnownAutoModelRejection(new VertexOpenModelError("fixture", "VERTEX_OPEN_MODEL_NOT_FOUND", 404)), true);
  assert.equal(isKnownAutoModelRejection(new NovariumError("fixture", "OPENAI_UPSTREAM_ERROR", 401)), true);
  for (const error of [
    new VertexAiGeminiError("fixture", "VERTEX_GEMINI_RATE_LIMITED", 429),
    new VertexAiGeminiError("fixture", "VERTEX_GEMINI_BLOCKED_RESPONSE", 400),
    new VertexOpenModelError("fixture", "VERTEX_OPEN_MODEL_TIMEOUT", 504),
    new NovariumError("fixture", "OPENAI_UPSTREAM_ERROR", 503),
    new ProductError("fixture", "AI_ATTEMPT_LIMIT", 429),
    new TypeError("fixture"),
    Object.assign(new Error("fixture"), { code: "VERTEX_OPEN_MODEL_NOT_FOUND" }),
  ]) assert.equal(isKnownAutoModelRejection(error), false, error.code);
});
