import test from "node:test";
import assert from "node:assert/strict";
import { PushNotificationService } from "../src/services/pushNotificationService.js";

test("push notification service registers FCM tokens and sends HTTP v1 payload", async () => {
  const docs = new Map();
  const store = {
    get: async (_col, id) => (docs.has(id) ? { data: docs.get(id) } : null),
    commitOperations: async (ops) => {
      for (const op of ops) docs.set(op.id, op.data);
    },
  };
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return { ok: true };
  };
  const service = new PushNotificationService({
    store,
    fetchImpl,
    getToken: async () => "fake-google-token",
  });

  const reg = await service.registerToken({ email: "sofia@example.com" }, "fcm-tok-123");
  assert.equal(reg.ok, true);
  assert.equal(reg.count, 1);

  const res = await service.notifyUser("sofia@example.com", {
    title: "📞 Входящо обаждане",
    body: "Радко ти звъни",
    isCall: true,
  });
  assert.equal(res.sent, 1);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /fcm\.googleapis\.com\/v1\/projects\//);
  assert.equal(calls[0].body.message.token, "fcm-tok-123");
  assert.equal(calls[0].body.message.webpush.headers.Urgency, "high");
});
