import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ASSISTANT_PRESETS,
  listAssistantPresets,
  resolveAssistantPreset,
} from "../src/services/assistantPresets.js";
import { buildAvatarMessages } from "../src/routes/chat.js";

test("assistant presets resolve only known ids and the list hides instructions", () => {
  assert.ok(ASSISTANT_PRESETS.length >= 5);
  assert.equal(resolveAssistantPreset("lawyer")?.label, "Юрист");
  assert.equal(resolveAssistantPreset("hacker"), null);
  assert.equal(resolveAssistantPreset({}), null);
  for (const item of listAssistantPresets()) assert.equal(item.instruction, undefined);
});

test("the chosen assistant adds its role to the system prompt", () => {
  const lawyer = resolveAssistantPreset("lawyer");
  const [system] = buildAvatarMessages([], [], "Здравей", undefined, {
    mode: "chat",
    workContext: null,
    assistant: lawyer,
  });
  assert.match(system.content, /юридически помощник/u);
  const [plain] = buildAvatarMessages([], [], "Здравей");
  assert.doesNotMatch(plain.content, /юридически помощник/u);
});

test("lawyer and doctor presets expose exact disclaimers and marketplace CTA", () => {
  const cta = "Свържи ме с истински специалист от Пазара";
  const legal =
    "Този AI отговор е обща правна информация. За съвет по вашия случай се обърнете към адвокат.";
  const medical =
    "Този AI отговор е обща здравна информация. За диагноза или лечение се обърнете към лекар. При спешност се обадете на 112.";
  const listed = Object.fromEntries(listAssistantPresets().map((item) => [item.id, item]));
  assert.equal(listed.lawyer?.disclaimer, legal);
  assert.equal(listed.doctor?.disclaimer, medical);
  assert.equal(listed.lawyer?.marketplaceCta, cta);
  assert.equal(listed.doctor?.marketplaceCta, cta);
  assert.equal(resolveAssistantPreset("lawyer")?.disclaimer, legal);
  assert.equal(resolveAssistantPreset("doctor")?.disclaimer, medical);
  assert.equal(resolveAssistantPreset("lawyer")?.marketplaceCta, cta);
  assert.equal(resolveAssistantPreset("doctor")?.marketplaceCta, cta);
});

test("the chat route serves the list and ignores the assistant in Work mode", () => {
  const chat = readFileSync(new URL("../src/routes/chat.js", import.meta.url), "utf8");
  assert.match(chat, /router\.get\("\/assistants"/);
  assert.match(chat, /interactionMode === "work"\s*\? null\s*: resolveAssistantPreset\(assistant\)/);
});

test("the page has the assistant picker and the / prompts", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const tools = readFileSync(new URL("../public/prompt-tools.js", import.meta.url), "utf8");
  const ui = readFileSync(new URL("../public/ui-refresh.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(html, /src="\/prompt-tools\.js/);
  // The specialist is picked at the top next to the model, not from "+".
  assert.doesNotMatch(ui, /data-plus="assistant"/);
  assert.match(tools, /id = "assistantPickerBtn"/);
  assert.match(tools, /fetch\("\/chat\/assistants"/);
  assert.match(tools, /className = "slash-menu"/);
  assert.match(app, /assistant: globalThis\.SynchronUi\.assistant\(\)/);
});

test("the new assistants exist and the health ones point to real help", () => {
  for (const id of ["architect", "doctor", "accountant", "coach", "chef", "listener"]) {
    assert.ok(resolveAssistantPreset(id), id);
  }
  assert.match(resolveAssistantPreset("doctor").instruction, /без да поставяш диагноза/u);
  assert.match(resolveAssistantPreset("doctor").instruction, /112/u);
  assert.match(resolveAssistantPreset("listener").instruction, /112/u);
  const tools = readFileSync(new URL("../public/prompt-tools.js", import.meta.url), "utf8");
  assert.doesNotMatch(tools, /assistant-row/u);
});

test("every specialist lists its tools, and the role knows about them", async () => {
  const { ASSISTANT_TOOLS } = await import("../src/services/assistantPresets.js");
  for (const item of listAssistantPresets()) {
    assert.ok(item.tools.length > 0, item.id);
    for (const tool of item.tools) assert.ok(ASSISTANT_TOOLS[tool.id], `${item.id}:${tool.id}`);
  }
  const accountant = listAssistantPresets().find(({ id }) => id === "accountant");
  assert.deepEqual(accountant.tools.map(({ id }) => id), ["book", "web", "fx", "drive", "gmail", "files", "notion"]);
  // Every specialist has its own project memory, named in its own field.
  for (const item of listAssistantPresets()) assert.ok(item.tools.some(({ id }) => id === "book"), item.id);
  assert.equal(accountant.tools[0].label, "Паметта на фирмата");
  assert.equal(listAssistantPresets().find(({ id }) => id === "writer").tools[0].label, "Паметта на книгата");
  assert.equal(accountant.tools.find(({ id }) => id === "gmail").needs, "google");
  assert.match(resolveAssistantPreset("chef").instruction, /Моите задачи/u);
  assert.match(resolveAssistantPreset("accountant").instruction, /Gmail/u);
});

test("the programmer specialist follows an engineering workflow, keeps full tools, and translates /код", () => {
  const programmer = listAssistantPresets().find(({ id }) => id === "programmer");
  assert.equal(programmer?.hint, "Планира, пише и проверява сигурен код");
  assert.deepEqual(
    programmer.tools.map(({ id }) => id),
    ["book", "files", "drive", "todos", "web", "youtube", "notion", "telegram", "discord"],
  );
  assert.equal(programmer.tools[0].label, "Паметта на проекта");
  const resolved = resolveAssistantPreset("programmer");
  for (const pattern of [
    /софтуерен архитект/u,
    /кратък план/u,
    /Паметта на проекта/u,
    /променливи на средата/u,
    /една ясна следваща стъпка/u,
    /Google Drive/u,
    /Моите задачи/u,
  ]) {
    assert.match(resolved.instruction, pattern);
  }
  const tools = readFileSync(new URL("../public/prompt-tools.js", import.meta.url), "utf8");
  assert.match(tools, /name:\s*"код",\s*label:\s*"Провери и поправи код"/u);
  const english = new Map(
    readFileSync(new URL("../public/locale-en.js", import.meta.url), "utf8")
      .split("\n")
      .filter((line) => line.includes("|") && !line.startsWith("window."))
      .map((line) => line.split("|")),
  );
  const requiredBg = [
    "Планира, пише и проверява сигурен код",
    "Провери и поправи код",
    "Провери този код за грешки, сигурност и гранични случаи, кажи какво засяга и дай точна поправка:",
  ];
  for (const bg of requiredBg) assert.ok(english.has(bg), `English missing: ${bg}`);
  for (const code of ["de", "es", "fr", "it", "ro"]) {
    const catalog = JSON.parse(readFileSync(new URL(`../public/locales/${code}.json`, import.meta.url), "utf8"));
    for (const bg of requiredBg) {
      assert.equal(typeof catalog[english.get(bg)], "string", `${code} missing: ${bg}`);
    }
  }
});

test("specialists wire project memory into chat, pass their role to web search, and expose image/video tools", async () => {
  const { buildSpecialistMemoryContext } = await import("../src/services/bookMemoryService.js");
  const { createWebSearchChatHandler } = await import("../src/routes/chat.js");
  const books = [
    {
      id: "p1",
      domain: "programmer",
      title: "NovariumAPI",
      facts: [
        { id: "f1", kind: "character", name: "Auth", text: "Използва се Firebase Auth." },
        { id: "f2", kind: "place", name: "/api/items", text: "Връща JSON масив items." },
        { id: "f3", kind: "rule", name: "Secrets", text: "Никакви ключове в кода." },
      ],
    },
    {
      id: "b1",
      domain: "writer",
      title: "Сивата роба",
      facts: [{ id: "f9", kind: "character", name: "Мила", text: "Има зелени очи." }],
    },
  ];
  const context = buildSpecialistMemoryContext(books, "programmer");
  assert.match(context, /Паметта на проекта/u);
  assert.match(context, /NovariumAPI/u);
  assert.match(context, /\[Интерфейс\] \/api\/items/u);
  assert.doesNotMatch(context, /Мила/u);
  // Priority kinds (place, rule) come before character for programmer.
  assert.ok(context.indexOf("/api/items") < context.indexOf("Firebase Auth"));
  assert.equal(buildSpecialistMemoryContext(books, "custom:123"), "");

  const [system] = buildAvatarMessages([], [], "Какъв е маршрутът?", undefined, {
    mode: "chat",
    workContext: null,
    assistant: resolveAssistantPreset("programmer"),
    specialistMemory: context,
  });
  assert.match(system.content, /NovariumAPI/u);
  assert.match(system.content, /\/api\/items/u);

  const searchCalls = [];
  const handler = createWebSearchChatHandler({
    search: async (...args) => {
      searchCalls.push(args);
      return { text: "Отговор", sources: [] };
    },
    reserve: async () => {},
    saveTurn: async () => {},
  });
  let status = 200;
  let body;
  await handler(
    {
      owner: { memoryOwnerId: "ana" },
      body: { message: "Node 22 LTS", sessionId: "sess-1", assistant: "programmer" },
    },
    {
      status(code) {
        status = code;
        return this;
      },
      json(value) {
        body = value;
      },
    },
  );
  assert.equal(status, 200);
  assert.equal(body.text, "Отговор");
  assert.equal(searchCalls.length, 1);
  assert.match(searchCalls[0][1]?.roleInstruction || "", /софтуерен архитект/u);

  const byId = Object.fromEntries(listAssistantPresets().map((item) => [item.id, item.tools.map(({ id }) => id)]));
  assert.ok(byId.marketing.includes("image") && byId.marketing.includes("video"));
  assert.ok(byId.writer.includes("image") && byId.architect.includes("image"));
  const promptTools = readFileSync(new URL("../public/prompt-tools.js", import.meta.url), "utf8");
  assert.match(promptTools, /image:\s*"novarium:draw-image"/u);
  assert.match(promptTools, /video:\s*"novarium:make-video"/u);
  assert.match(promptTools, /visibilitychange/u);
  const compare = readFileSync(new URL("../public/compare.js", import.meta.url), "utf8");
  assert.match(compare, /SynchronUi\?\.assistant\?\.\(\)/u);
});
