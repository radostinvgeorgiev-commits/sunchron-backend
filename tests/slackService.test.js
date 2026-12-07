import assert from "node:assert/strict";
import test from "node:test";
import { sendSlackWebhook, SlackServiceError } from "../src/services/slackService.js";

const VALID_URL = "https://hooks.slack.com/services/T000/B000/SECRET";

test("sendSlackWebhook rejects invalid webhook URLs and empty/long text", async () => {
  await assert.rejects(
    () => sendSlackWebhook({ webhookUrl: "https://example.com/hook", text: "Hi" }),
    (err) => err instanceof SlackServiceError && err.code === "SLACK_WEBHOOK_INVALID",
  );
  await assert.rejects(
    () => sendSlackWebhook({ webhookUrl: VALID_URL, text: "   " }),
    (err) => err instanceof SlackServiceError && err.code === "SLACK_EMPTY_MESSAGE",
  );
  await assert.rejects(
    () => sendSlackWebhook({ webhookUrl: VALID_URL, text: "a".repeat(4001) }),
    (err) => err instanceof SlackServiceError && err.code === "SLACK_MESSAGE_TOO_LONG",
  );
});

test("sendSlackWebhook posts JSON text and optional username cleanly", async () => {
  let sentBody = null;
  const result = await sendSlackWebhook(
    { webhookUrl: VALID_URL, text: "Здравей от NovariumAI", username: "NovariumAI" },
    {
      fetchImpl: async (url, init) => {
        assert.equal(url, VALID_URL);
        assert.equal(init.method, "POST");
        sentBody = JSON.parse(init.body);
        return { ok: true, status: 200 };
      },
    },
  );
  assert.deepEqual(result, { ok: true, status: 200 });
  assert.deepEqual(sentBody, { text: "Здравей от NovariumAI", username: "NovariumAI" });
});

test("sendSlackWebhook maps upstream errors and timeouts to SlackServiceError", async () => {
  await assert.rejects(
    () =>
      sendSlackWebhook(
        { webhookUrl: VALID_URL, text: "Test" },
        { fetchImpl: async () => ({ ok: false, status: 403 }) },
      ),
    (err) => err instanceof SlackServiceError && err.code === "SLACK_UPSTREAM_ERROR" && err.status === 403,
  );
  await assert.rejects(
    () =>
      sendSlackWebhook(
        { webhookUrl: VALID_URL, text: "Test" },
        {
          fetchImpl: async () => {
            const e = new Error("timeout");
            e.name = "TimeoutError";
            throw e;
          },
        },
      ),
    (err) => err instanceof SlackServiceError && err.code === "SLACK_TIMEOUT" && err.status === 504,
  );
});
