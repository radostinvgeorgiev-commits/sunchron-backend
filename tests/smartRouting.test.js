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
