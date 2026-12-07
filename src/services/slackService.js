const SLACK_WEBHOOK_PREFIX = "https://hooks.slack.com/services/";
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_SLACK_TEXT_LENGTH = 4000;

export class SlackServiceError extends Error {
  constructor(message, code = "SLACK_ERROR", status = 502) {
    super(message);
    this.name = "SlackServiceError";
    this.code = code;
    this.status = status;
  }
}

export async function sendSlackWebhook(
  { webhookUrl, text, username } = {},
  { fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {},
) {
  const cleanUrl = typeof webhookUrl === "string" ? webhookUrl.trim() : "";
  if (!cleanUrl.startsWith(SLACK_WEBHOOK_PREFIX) || cleanUrl.length <= SLACK_WEBHOOK_PREFIX.length) {
    throw new SlackServiceError(
      "Невалиден Slack Webhook URL (трябва да започва с https://hooks.slack.com/services/).",
      "SLACK_WEBHOOK_INVALID",
      400,
    );
  }
  const cleanText = typeof text === "string" ? text.trim() : "";
  if (!cleanText) {
    throw new SlackServiceError(
      "Съобщението към Slack не може да бъде празно.",
      "SLACK_EMPTY_MESSAGE",
      400,
    );
  }
  if (cleanText.length > MAX_SLACK_TEXT_LENGTH) {
    throw new SlackServiceError(
      `Съобщението към Slack не може да надвишава ${MAX_SLACK_TEXT_LENGTH} символа.`,
      "SLACK_MESSAGE_TOO_LONG",
      400,
    );
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new SlackServiceError("Невалиден timeoutMs за Slack заявката.", "SLACK_INVALID_TIMEOUT", 400);
  }

  const payload = {
    text: cleanText,
    ...(typeof username === "string" && username.trim()
      ? { username: username.trim().slice(0, 80) }
      : {}),
  };

  try {
    const response = await fetchImpl(cleanUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      throw new SlackServiceError(
        `Slack върна грешка HTTP ${response.status}.`,
        "SLACK_UPSTREAM_ERROR",
        response.status >= 400 && response.status < 500 ? response.status : 502,
      );
    }

    return { ok: true, status: response.status };
  } catch (error) {
    if (error instanceof SlackServiceError) throw error;
    const isTimeout = error?.name === "AbortError" || error?.name === "TimeoutError";
    throw new SlackServiceError(
      isTimeout ? "Slack не отговори навреме." : "Връзката със Slack не е достъпна.",
      isTimeout ? "SLACK_TIMEOUT" : "SLACK_NETWORK_ERROR",
      isTimeout ? 504 : 502,
    );
  }
}
