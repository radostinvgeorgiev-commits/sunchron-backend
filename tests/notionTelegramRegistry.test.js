import assert from "node:assert/strict";
import test from "node:test";
import {
  ASSISTANT_TOOLS,
  listAssistantPresets,
} from "../src/services/assistantPresets.js";
import {
  CapabilityError,
  executeCapability,
  isToolExecutable,
} from "../src/tools/capabilityEngine.js";
import {
  findToolsByCapability,
  getTool,
  registerCoreTools,
  resetToolRegistryForTests,
} from "../src/tools/toolRegistry.js";

test.beforeEach(() => resetToolRegistryForTests());

test("registerCoreTools registers Notion with read/write capabilities, confirmation, and adapter", () => {
  registerCoreTools();

  const notion = getTool("notion");
  assert.ok(notion, "notion tool should be registered");
  assert.equal(notion.provider, "notion");
  assert.equal(notion.category, "workspace");
  assert.equal(notion.enabled, true);
  assert.equal(notion.requiresConfirmation, true);
  assert.deepEqual(notion.capabilities, ["notion.read", "notion.write"]);
  assert.deepEqual(notion.permissions, ["notion.read", "notion.write"]);
  assert.equal(notion.capabilityPermissions["notion.read"], "notion.read");
  assert.equal(notion.capabilityPermissions["notion.write"], "notion.write");
  assert.equal(isToolExecutable("notion"), true);

  assert.equal(
    findToolsByCapability("notion.read", { healthyOnly: false }).some(
      (t) => t.id === "notion",
    ),
    true,
  );
  assert.equal(
    findToolsByCapability("notion.write", { healthyOnly: false }).some(
      (t) => t.id === "notion",
    ),
    true,
  );
});

test("registerCoreTools registers Telegram with write capability, confirmation, and adapter", () => {
  registerCoreTools();

  const telegram = getTool("telegram");
  assert.ok(telegram, "telegram tool should be registered");
  assert.equal(telegram.provider, "telegram");
  assert.equal(telegram.category, "messaging");
  assert.equal(telegram.enabled, true);
  assert.equal(telegram.requiresConfirmation, true);
  assert.deepEqual(telegram.capabilities, ["telegram.write"]);
  assert.deepEqual(telegram.permissions, ["telegram.write"]);
  assert.equal(telegram.capabilityPermissions["telegram.write"], "telegram.write");
  assert.equal(isToolExecutable("telegram"), true);

  assert.equal(
    findToolsByCapability("telegram.write", { healthyOnly: false }).some(
      (t) => t.id === "telegram",
    ),
    true,
  );
});

test("Notion and Telegram write capabilities block execution without explicit confirmation", async () => {
  await assert.rejects(
    () =>
      executeCapability(
        "notion.write",
        { notionToken: "ntn_test", parentId: "p1", title: "Test" },
        { confirmed: false },
      ),
    (error) =>
      error instanceof CapabilityError &&
      error.code === "CAPABILITY_CONFIRMATION_REQUIRED",
  );

  await assert.rejects(
    () =>
      executeCapability(
        "telegram.write",
        { botToken: "bot_test", chatId: "123", text: "Hello" },
        { confirmed: false },
      ),
    (error) =>
      error instanceof CapabilityError &&
      error.code === "CAPABILITY_CONFIRMATION_REQUIRED",
  );
});

test("Notion and Telegram adapters execute cleanly when confirmed with mocked fetch", async () => {
  const notionResult = await executeCapability(
    "notion.read",
    {
      notionToken: "ntn_test",
      query: "Roadmap",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          results: [
            {
              id: "page-1",
              properties: { title: { title: [{ plain_text: "Roadmap 2026" }] } },
            },
          ],
        }),
      }),
    },
    { confirmed: true },
  );
  assert.match(notionResult.output, /Roadmap 2026/);

  const telegramResult = await executeCapability(
    "telegram.write",
    {
      botToken: "bot_test",
      chatId: "42",
      text: "Здравей от NovariumAI",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          result: { message_id: 777, chat: { id: 42 } },
        }),
      }),
    },
    { confirmed: true },
  );
  assert.match(telegramResult.output, /777/);
});

test("Specialists expose Notion and Telegram tools in assistantPresets", () => {
  assert.ok(ASSISTANT_TOOLS.notion, "ASSISTANT_TOOLS.notion should exist");
  assert.ok(ASSISTANT_TOOLS.telegram, "ASSISTANT_TOOLS.telegram should exist");

  const byId = Object.fromEntries(
    listAssistantPresets().map((preset) => [
      preset.id,
      preset.tools.map((t) => t.id),
    ]),
  );

  for (const id of ["business", "marketing", "programmer"]) {
    assert.equal(byId[id].includes("notion"), true, `${id} should include notion`);
    assert.equal(byId[id].includes("telegram"), true, `${id} should include telegram`);
  }
  for (const id of ["writer", "editor", "teacher", "accountant", "lawyer"]) {
    assert.equal(byId[id].includes("notion"), true, `${id} should include notion`);
  }
  assert.equal(byId.coach.includes("telegram"), true, "coach should include telegram");
});

test("registerCoreTools registers Discord with confirmation, adapter, and specialist wiring", async () => {
  registerCoreTools();
  const discord = getTool("discord");
  assert.ok(discord, "discord tool should be registered");
  assert.equal(discord.requiresConfirmation, true);
  assert.deepEqual(discord.capabilities, ["discord.write"]);
  assert.equal(isToolExecutable("discord"), true);
  assert.ok(ASSISTANT_TOOLS.discord, "ASSISTANT_TOOLS.discord should exist");

  const byId = Object.fromEntries(
    listAssistantPresets().map((preset) => [preset.id, preset.tools.map((t) => t.id)]),
  );
  for (const id of ["business", "marketing", "programmer", "gamer"]) {
    assert.equal(byId[id].includes("discord"), true, `${id} should include discord`);
  }

  await assert.rejects(
    () =>
      executeCapability(
        "discord.write",
        { webhookUrl: "https://discord.com/api/webhooks/1/abc", content: "Hi" },
        { confirmed: false },
      ),
    (error) => error instanceof CapabilityError && error.code === "CAPABILITY_CONFIRMATION_REQUIRED",
  );

  const sent = await executeCapability(
    "discord.write",
    {
      webhookUrl: "https://discord.com/api/webhooks/1/abc",
      content: "Здравей от NovariumAI",
      fetchImpl: async () => ({ ok: true, status: 204 }),
    },
    { confirmed: true },
  );
  assert.match(sent.output, /Discord/u);
});
