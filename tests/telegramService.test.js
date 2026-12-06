import test from "node:test";
import assert from "node:assert/strict";
import {
  sendTelegramMessage,
  getTelegramBotInfo,
  TelegramServiceError,
} from "../src/services/telegramService.js";

test("TelegramService — валидация при липсващ токен или chatId", async () => {
  await assert.rejects(
    () => sendTelegramMessage({ botToken: "", chatId: "123", text: "hi" }),
    (err) => err instanceof TelegramServiceError && err.code === "TELEGRAM_CONFIG_MISSING"
  );

  await assert.rejects(
    () => sendTelegramMessage({ botToken: "token", chatId: "", text: "hi" }),
    (err) => err instanceof TelegramServiceError && err.code === "TELEGRAM_CONFIG_MISSING"
  );
});

test("TelegramService — успешно изпращане на съобщение", async () => {
  const mockFetch = async () => ({
    ok: true,
    json: async () => ({ ok: true, result: { message_id: 42, chat: { id: 123 } } }),
  });

  const res = await sendTelegramMessage(
    { botToken: "fake:token", chatId: "123", text: "Здравей NovariumAI" },
    { fetchImpl: mockFetch }
  );

  assert.equal(res.success, true);
  assert.equal(res.messageId, 42);
});

test("TelegramService — справка за бота (getTelegramBotInfo)", async () => {
  const mockFetch = async () => ({
    ok: true,
    json: async () => ({ ok: true, result: { id: 999, username: "NovariumBot", first_name: "Novarium" } }),
  });

  const info = await getTelegramBotInfo("fake:token", { fetchImpl: mockFetch });
  assert.equal(info.username, "NovariumBot");
  assert.equal(info.id, 999);
});

test("TelegramService — обработка на грешка от Telegram API", async () => {
  const mockFetch = async () => ({
    ok: false,
    status: 401,
    json: async () => ({ ok: false, description: "Unauthorized" }),
  });

  await assert.rejects(
    () => sendTelegramMessage({ botToken: "bad:token", chatId: "123", text: "test" }, { fetchImpl: mockFetch }),
    (err) => err instanceof TelegramServiceError && err.code === "TELEGRAM_API_ERROR" && err.status === 401
  );
});
