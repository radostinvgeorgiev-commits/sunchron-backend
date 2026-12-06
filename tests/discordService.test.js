import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DiscordServiceError,
  sendDiscordWebhook,
} from '../src/services/discordService.js';

const TOKEN = 'test-token-not-real';
const WEBHOOK_URL = 'https://discord.com/api/webhooks/123456789012345678/' + TOKEN;

const noContent = () => new Response(null, { status: 204 });

test('rejects webhook URLs outside the allowed Discord prefixes', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return noContent();
  };
  const badUrls = [
    'http://discord.com/api/webhooks/1/x',
    'https://example.com/api/webhooks/1/x',
    'https://discord.com/api/other/1/x',
    '',
    undefined,
    null,
  ];
  for (const webhookUrl of badUrls) {
    await assert.rejects(
      sendDiscordWebhook({ webhookUrl, content: 'hi' }, { fetchImpl }),
      (error) =>
        error instanceof DiscordServiceError &&
        error.code === 'DISCORD_WEBHOOK_URL_INVALID',
    );
  }
  assert.equal(calls, 0);
});

test('accepts the discordapp.com webhook prefix', async () => {
  const url = 'https://discordapp.com/api/webhooks/1/' + TOKEN;
  const result = await sendDiscordWebhook(
    { webhookUrl: url, content: 'hi' },
    { fetchImpl: async () => noContent() },
  );
  assert.deepEqual(result, { ok: true, status: 204 });
});

test('rejects empty or whitespace-only content', async () => {
  for (const content of ['', '   ', 42, undefined]) {
    await assert.rejects(
      sendDiscordWebhook(
        { webhookUrl: WEBHOOK_URL, content },
        { fetchImpl: async () => noContent() },
      ),
      (error) =>
        error instanceof DiscordServiceError &&
        error.code === 'DISCORD_CONTENT_INVALID',
    );
  }
});

test('rejects content longer than 2000 characters and accepts exactly 2000', async () => {
  await assert.rejects(
    sendDiscordWebhook(
      { webhookUrl: WEBHOOK_URL, content: 'x'.repeat(2001) },
      { fetchImpl: async () => noContent() },
    ),
    (error) =>
      error instanceof DiscordServiceError &&
      error.code === 'DISCORD_CONTENT_TOO_LONG',
  );

  const result = await sendDiscordWebhook(
    { webhookUrl: WEBHOOK_URL, content: 'x'.repeat(2000) },
    { fetchImpl: async () => noContent() },
  );
  assert.deepEqual(result, { ok: true, status: 204 });
});

test('rejects an invalid timeout before sending', async () => {
  let calls = 0;
  await assert.rejects(
    sendDiscordWebhook(
      { webhookUrl: WEBHOOK_URL, content: 'hi' },
      {
        fetchImpl: async () => {
          calls += 1;
          return noContent();
        },
        timeoutMs: 0,
      },
    ),
    (error) =>
      error instanceof DiscordServiceError &&
      error.code === 'DISCORD_TIMEOUT_INVALID',
  );
  assert.equal(calls, 0);
});

test('posts JSON content to the webhook and returns ok', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return noContent();
  };

  const result = await sendDiscordWebhook(
    { webhookUrl: WEBHOOK_URL, content: 'Здравей', username: 'NovariumAI' },
    { fetchImpl },
  );

  assert.deepEqual(result, { ok: true, status: 204 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, WEBHOOK_URL);
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    content: 'Здравей',
    username: 'NovariumAI',
  });
  assert.ok(calls[0].options.signal instanceof AbortSignal);
});

test('omits username when it is not given', async () => {
  let body;
  await sendDiscordWebhook(
    { webhookUrl: WEBHOOK_URL, content: 'hi' },
    {
      fetchImpl: async (_url, options) => {
        body = JSON.parse(options.body);
        return noContent();
      },
    },
  );
  assert.deepEqual(body, { content: 'hi' });
});

test('turns a non-OK Discord response into DiscordServiceError without the URL', async () => {
  await assert.rejects(
    sendDiscordWebhook(
      { webhookUrl: WEBHOOK_URL, content: 'hi' },
      { fetchImpl: async () => new Response('rate limited', { status: 429 }) },
    ),
    (error) =>
      error instanceof DiscordServiceError &&
      error.code === 'DISCORD_HTTP_ERROR' &&
      error.status === 429 &&
      !String(error.message).includes(TOKEN),
  );
});

test('turns a network failure into DiscordServiceError', async () => {
  await assert.rejects(
    sendDiscordWebhook(
      { webhookUrl: WEBHOOK_URL, content: 'hi' },
      {
        fetchImpl: async () => {
          throw new TypeError('fetch failed');
        },
      },
    ),
    (error) =>
      error instanceof DiscordServiceError &&
      error.code === 'DISCORD_NETWORK_ERROR' &&
      !String(error.message).includes(TOKEN),
  );
});

test('reports a timed-out request as DISCORD_TIMEOUT', async () => {
  await assert.rejects(
    sendDiscordWebhook(
      { webhookUrl: WEBHOOK_URL, content: 'hi' },
      {
        fetchImpl: async () => {
          const error = new Error('The operation was aborted due to timeout');
          error.name = 'TimeoutError';
          throw error;
        },
      },
    ),
    (error) =>
      error instanceof DiscordServiceError && error.code === 'DISCORD_TIMEOUT',
  );
});
