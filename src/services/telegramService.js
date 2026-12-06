import { setTimeout as setTimeoutPromise } from "node:timers/promises";

export class TelegramServiceError extends Error {
  constructor(message, code = "TELEGRAM_ERROR", status = 502) {
    super(message);
    this.name = "TelegramServiceError";
    this.code = code;
    this.status = status;
  }
}

function sanitizeText(text) {
  if (typeof text !== "string") return "";
  return text.trim().slice(0, 4096);
}

function validateConfig(botToken, chatId) {
  const token = typeof botToken === "string" ? botToken.trim() : "";
  const chat = typeof chatId === "string" ? chatId.trim() : "";

  if (!token) {
    throw new TelegramServiceError(
      "Липсва Telegram botToken.",
      "TELEGRAM_CONFIG_MISSING",
      400
    );
  }
  if (!chat) {
    throw new TelegramServiceError(
      "Липсва Telegram chatId.",
      "TELEGRAM_CONFIG_MISSING",
      400
    );
  }
  return { token, chat };
}

export async function sendTelegramMessage(
  { botToken, chatId, text, parseMode = "Markdown" },
  { fetchImpl = fetch, timeoutMs = 10000 } = {}
) {
  const { token, chat } = validateConfig(botToken, chatId);
  const cleanText = sanitizeText(text);

  if (!cleanText) {
    throw new TelegramServiceError(
      "Съобщението към Telegram не може да бъде празно.",
      "TELEGRAM_EMPTY_MESSAGE",
      400
    );
  }

  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chat,
        text: cleanText,
        parse_mode: parseMode,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok || !data.ok) {
      const description = data?.description || `HTTP ${response.status}`;
      throw new TelegramServiceError(
        `Telegram грешка: ${description}`,
        "TELEGRAM_API_ERROR",
        response.status >= 400 && response.status < 500 ? response.status : 502
      );
    }

    return {
      success: true,
      messageId: data.result?.message_id,
      chatId: data.result?.chat?.id,
    };
  } catch (error) {
    if (error instanceof TelegramServiceError) throw error;
    
    const isTimeout = error.name === "AbortError" || error.code === "ETIMEDOUT";
    throw new TelegramServiceError(
      isTimeout ? "Времето за връзка с Telegram изтече (10s)." : `Мрежова грешка с Telegram: ${error.message}`,
      isTimeout ? "TELEGRAM_TIMEOUT" : "TELEGRAM_NETWORK_ERROR",
      isTimeout ? 504 : 502
    );
  }
}

export async function getTelegramBotInfo(
  botToken,
  { fetchImpl = fetch, timeoutMs = 10000 } = {}
) {
  const token = typeof botToken === "string" ? botToken.trim() : "";
  if (!token) {
    throw new TelegramServiceError(
      "Липсва Telegram botToken.",
      "TELEGRAM_CONFIG_MISSING",
      400
    );
  }

  const url = `https://api.telegram.org/bot${token}/getMe`;

  try {
    const response = await fetchImpl(url, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok || !data.ok) {
      throw new TelegramServiceError(
        `Telegram грешка: ${data?.description || response.status}`,
        "TELEGRAM_API_ERROR",
        401
      );
    }

    return {
      id: data.result?.id,
      username: data.result?.username,
      firstName: data.result?.first_name,
    };
  } catch (error) {
    if (error instanceof TelegramServiceError) throw error;
    throw new TelegramServiceError(
      `Грешка при проверка на бот: ${error.message}`,
      "TELEGRAM_NETWORK_ERROR",
      502
    );
  }
}
