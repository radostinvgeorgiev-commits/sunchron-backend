const ALLOWED_WEBHOOK_PREFIXES = Object.freeze([
  'https://discord.com/api/webhooks/',
  'https://discordapp.com/api/webhooks/',
]);
const MAX_CONTENT_LENGTH = 2000;
const MAX_USERNAME_LENGTH = 80;
const DEFAULT_TIMEOUT_MS = 10000;

export class DiscordServiceError extends Error {
  constructor(message, code = 'DISCORD_ERROR', status = 400) {
    super(message);
    this.name = 'DiscordServiceError';
    this.code = code;
    this.status = status;
  }
}

function validateWebhookUrl(webhookUrl) {
  const hasAllowedPrefix =
    typeof webhookUrl === 'string' &&
    ALLOWED_WEBHOOK_PREFIXES.some((prefix) => webhookUrl.startsWith(prefix));
  if (!hasAllowedPrefix) {
    throw new DiscordServiceError(
      'Невалиден Discord webhook URL.',
      'DISCORD_WEBHOOK_URL_INVALID',
      400,
    );
  }
  let parsed;
  try {
    parsed = new URL(webhookUrl);
  } catch {
    throw new DiscordServiceError(
      'Невалиден Discord webhook URL.',
      'DISCORD_WEBHOOK_URL_INVALID',
      400,
    );
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new DiscordServiceError(
      'Невалиден Discord webhook URL.',
      'DISCORD_WEBHOOK_URL_INVALID',
      400,
    );
  }
  return webhookUrl;
}

function validateContent(content) {
  if (typeof content !== 'string' || !content.trim()) {
    throw new DiscordServiceError(
      'Съобщението за Discord не може да е празно.',
      'DISCORD_CONTENT_INVALID',
      400,
    );
  }
  if (content.length > MAX_CONTENT_LENGTH) {
    throw new DiscordServiceError(
      'Съобщението за Discord може да е най-много 2000 символа.',
      'DISCORD_CONTENT_TOO_LONG',
      400,
    );
  }
}

function validateUsername(username) {
  if (username === undefined) return;
  if (typeof username !== 'string' || username.length > MAX_USERNAME_LENGTH) {
    throw new DiscordServiceError(
      'Името за Discord е невалидно.',
      'DISCORD_USERNAME_INVALID',
      400,
    );
  }
}

function validateTimeout(timeoutMs) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new DiscordServiceError(
      'Невалиден timeout за Discord заявката.',
      'DISCORD_TIMEOUT_INVALID',
      400,
    );
  }
}

export async function sendDiscordWebhook(
  { webhookUrl, content, username } = {},
  { fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {},
) {
  const url = validateWebhookUrl(webhookUrl);
  validateContent(content);
  validateUsername(username);
  validateTimeout(timeoutMs);
  if (typeof fetchImpl !== 'function') {
    throw new DiscordServiceError(
      'Липсва fetch функция за Discord заявката.',
      'DISCORD_FETCH_INVALID',
      500,
    );
  }

  const payload = { content };
  if (username !== undefined) payload.username = username;

  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    throw new DiscordServiceError(
      timedOut ? 'Discord не отговори навреме.' : 'Заявката към Discord не успя.',
      timedOut ? 'DISCORD_TIMEOUT' : 'DISCORD_NETWORK_ERROR',
      503,
    );
  }

  if (!response?.ok) {
    throw new DiscordServiceError(
      'Discord отхвърли съобщението.',
      'DISCORD_HTTP_ERROR',
      response?.status ?? 502,
    );
  }

  return Object.freeze({ ok: true, status: response.status });
}
