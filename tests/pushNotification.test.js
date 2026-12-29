import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { createHash } from "node:crypto";
import {
  PushNotificationService,
  PUSH_ACCOUNTS,
  PUSH_DEVICES,
  pushDeviceCookie,
  pushDeviceCookieValue,
  revokePushOnLogout,
} from "../src/services/pushNotificationService.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import { userHandleFor } from "../src/services/directMessageService.js";
import { createDirectMessageRouter } from "../src/routes/directMessageRouter.js";
const a = {
    memoryOwnerId: "identity:a",
    email: "a@example.invalid",
    role: "owner",
  },
  b = {
    memoryOwnerId: "identity:b",
    email: "b@example.invalid",
    role: "member",
  };
const phone = "fixture-phone-123456",
  laptop = "fixture-laptop-12345";
const input = (deviceId, token) => ({
  deviceId,
  token,
  provider: "fcm",
  consent: true,
});
const hash = (token) => createHash("sha256").update(token).digest("hex");
function fixture(options = {}) {
  const store = options.store || createLocalDocumentStore(),
    calls = [];
  const service = new PushNotificationService({
    store,
    getToken: async () => "fake-token",
    fetchImpl: async (url, init) => {
      calls.push(JSON.parse(init.body));
      return { ok: true };
    },
    ...options,
  });
  return { store, calls, service };
}
test("push explicit enrolment, exclusive token, two devices, conditional revoke, generic provider payload", async () => {
  const { store, calls, service } = fixture();
  await store.set("synchron-push-tokens-v1", userHandleFor(a.email), {
    tokens: ["legacy-only"],
  });
  assert.deepEqual(await service.notifyUser(a.email), {
    sent: 0,
    status: "no_device",
  });
  await assert.rejects(() => service.registerToken(a, "bare-token"), {
    code: "PUSH_INVALID_OPT_IN",
  });
  await assert.rejects(
    () =>
      service.registerToken(a, {
        ...input(phone, "token-one"),
        consent: false,
      }),
    { code: "PUSH_INVALID_OPT_IN" },
  );
  assert.equal(
    (await service.registerToken(a, input(phone, "token-one"))).status,
    "registered_unverified",
  );
  await service.registerToken(a, input(laptop, "token-two"));
  await assert.rejects(
    () => service.registerToken(b, input(phone, "token-one")),
    { code: "PUSH_DEVICE_CONFLICT" },
  );
  await service.registerToken(b, input(phone, "token-other"));
  assert.deepEqual(
    await service.notifyUser(a.email, {
      title: "PRIVATE",
      body: "SECRET",
      isCall: true,
    }),
    { sent: 2, status: "accepted" },
  );
  assert.equal(calls.length, 2);
  assert.ok(
    calls.every(
      (c) =>
        c.message.notification.body ===
          "Имаш ново известие. Отвори приложението." &&
        c.message.webpush.headers.Urgency === "normal",
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(calls),
    /PRIVATE|SECRET|legacy-only|token-other|a@example/u,
  );
  await service.revokeDevice(b, laptop); // not registered by B: A remains unchanged
  await service.revokeDevice(a, phone);
  calls.length = 0;
  assert.deepEqual(await service.notifyUser(a.email), {
    sent: 1,
    status: "accepted",
  });
  assert.equal(calls[0].message.token, "token-two");
  assert.equal(await store.get(PUSH_DEVICES, hash("token-one")), null);
  await service.registerToken(b, input(laptop, "token-one")); // explicit rebind after revocation
});
test("push CAS prevents simultaneous duplicate token and lost device registrations", async () => {
  const store = createLocalDocumentStore(),
    one = fixture({ store }).service,
    two = fixture({ store }).service;
  const result = await Promise.allSettled([
    one.registerToken(a, input(phone, "same-token")),
    two.registerToken(b, input(phone, "same-token")),
  ]);
  assert.equal(result.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(result.filter((r) => r.status === "rejected").length, 1);
  const concurrent = await Promise.allSettled([
    one.registerToken(a, input("fixture-third-12345", "third-token")),
    two.registerToken(a, input("fixture-fourth-12345", "fourth-token")),
  ]);
  assert.equal(concurrent.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(concurrent.filter((r) => r.status === "rejected").length, 1);
  // Only a new explicit user action can re-submit a conflict.
  await one.registerToken(a, input("fixture-third-12345", "third-token"));
  await two.registerToken(a, input("fixture-fourth-12345", "fourth-token"));
  const account = await store.get(PUSH_ACCOUNTS, hash(a.memoryOwnerId));
  assert.ok(
    account.data.devices["fixture-third-12345"] &&
      account.data.devices["fixture-fourth-12345"],
  );
});
test("push timeout aborts provider and no known accepted receipt; UNREGISTERED only prunes exact device", async () => {
  const { store, service } = fixture({
    timeoutMs: 20,
    fetchImpl: async (_url, { signal }) =>
      new Promise((resolve, reject) =>
        signal.addEventListener("abort", () => reject(Error("abort")), {
          once: true,
        }),
      ),
  });
  await service.registerToken(a, input(phone, "token-timeout"));
  assert.deepEqual(await service.notifyUser(a.email), {
    sent: 0,
    status: "timeout",
  });
  assert.ok(await store.get(PUSH_DEVICES, hash("token-timeout")));
  const failed = fixture({
    store,
    fetchImpl: async () => ({
      ok: false,
      status: 404,
      json: async () => ({
        error: {
          details: [
            {
              "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError",
              errorCode: "UNREGISTERED",
            },
          ],
        },
      }),
    }),
  }).service;
  assert.deepEqual(await failed.notifyUser(a.email), {
    sent: 0,
    status: "unavailable",
  });
  assert.equal(await store.get(PUSH_DEVICES, hash("token-timeout")), null);
  await service.registerToken(a, input(phone, "token-new"));
  const notRegistered = fixture({
    store,
    fetchImpl: async () => ({
      ok: false,
      status: 404,
      json: async () => ({ error: { status: "NOT_FOUND" } }),
    }),
  }).service;
  await notRegistered.notifyUser(a.email);
  assert.ok(await store.get(PUSH_DEVICES, hash("token-new")));
});
test("push durable store write failure never reports enrolled; no read fallback", async () => {
  const store = createLocalDocumentStore(),
    failed = fixture({
      store: {
        ...store,
        commitOperations: async () => {
          throw Error("write failed");
        },
      },
    }).service;
  await assert.rejects(
    () => failed.registerToken(a, input(phone, "token-one")),
    /write failed/u,
  );
  assert.deepEqual(await failed.notifyUser(a.email), {
    sent: 0,
    status: "no_device",
  });
  const one = fixture({ store }).service;
  await one.registerToken(a, input(phone, "token-one"));
  const broken = fixture({
    store: {
      ...store,
      get: async () => {
        throw Error("read failed");
      },
    },
  }).service;
  assert.deepEqual(await broken.notifyUser(a.email), {
    sent: 0,
    status: "unavailable",
  });
});
test("mounted token route requires actual authenticated HTTPS JSON origin and opt-in; sets opaque cookie; DM status independent", async () => {
  const { service } = fixture();
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json(), (req, _res, next) => {
    req.owner =
      req.get("X-Test-Profile") === "a"
        ? a
        : req.get("X-Test-Profile") === "b"
          ? b
          : null;
    next();
  });
  app.use(
    "/api/dm",
    createDirectMessageRouter({
      pushService: service,
      service: {
        sendMessage: async (owner, { to, body }) => ({
          id: "fixture-message",
          to,
          body,
          from: owner.email,
          fromName: "private sender",
          durableCommitConfirmed: true,
        }),
      },
    }),
  );
  const api = request(app);
  const write = (path, profile, body) =>
    api
      .post(path)
      .set("X-Test-Profile", profile)
      .set("Host", "novarium.test")
      .set("X-Forwarded-Proto", "https")
      .set("Origin", "https://novarium.test")
      .set("Sec-Fetch-Site", "same-origin")
      .send(body);
  await api
    .post("/api/dm/push-token")
    .send(input(phone, "test-token"))
    .expect(401);
  await api
    .post("/api/dm/push-token")
    .set("X-Test-Profile", "a")
    .send(input(phone, "test-token"))
    .expect(403);
  const enrolled = await write(
    "/api/dm/push-token",
    "a",
    input(phone, "test-token"),
  ).expect(200);
  assert.match(
    enrolled.headers["set-cookie"][0],
    /novarium_push_device=[a-f0-9]{64}\.fixture-phone-123456.*HttpOnly.*Secure.*SameSite=Strict/u,
  );
  assert.doesNotMatch(JSON.stringify(enrolled.body), /test-token/u);
  await write("/api/dm/push-token", "b", input(phone, "test-token")).expect(
    409,
  );
  const message = await write("/api/dm/", "b", {
    to: a.email,
    body: "PRIVATE nvcall://forged",
  }).expect(201);
  assert.equal(message.body.push.status, "not_verified");
  const revoked = await write("/api/dm/push-token/revoke", "a", {
    deviceId: phone,
  })
    .set("Cookie", "novarium_push_device=" + pushDeviceCookieValue(a, phone))
    .expect(200);
  assert.equal(revoked.body.revoked, true);
  assert.match(revoked.headers["set-cookie"][0], /novarium_push_device=;/u);
  assert.equal(
    pushDeviceCookie({
      headers: { cookie: "novarium_push_device=evil; foo=bar" },
    }),
    null,
  );
});
test("logout revokes only the bound profile/device, and preserves a foreign/stale binding on failure", async () => {
  const { service, calls } = fixture();
  await service.registerToken(a, input(phone, "token-one"));
  await service.registerToken(a, input(laptop, "token-two"));
  await service.registerToken(b, input(phone, "token-other"));
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json());
  app.post("/logout", async (req, res) => {
    const revoked = await revokePushOnLogout(req, res, {
      resolveIdentity: async () => (req.get("X-Test-Profile") === "a" ? a : b),
      service: () => service,
    });
    res.json({ revoked });
  });
  const api = request(app);
  const write = (profile, origin = "https://novarium.test") =>
    api
      .post("/logout")
      .set("X-Test-Profile", profile)
      .set("Host", "novarium.test")
      .set("X-Forwarded-Proto", "https")
      .set("Origin", origin)
      .set("Sec-Fetch-Site", "same-origin")
      .set("Cookie", "novarium_push_device=" + pushDeviceCookieValue(a, phone))
      .send({});
  assert.equal((await write("b").expect(200)).body.revoked, false);
  assert.equal(
    (await write("a", "https://foreign.test").expect(200)).body.revoked,
    false,
  );
  assert.equal((await write("a").expect(200)).body.revoked, true);
  await service.notifyUser(a.email);
  await service.notifyUser(b.email);
  assert.deepEqual(calls.map((c) => c.message.token).sort(), [
    "token-other",
    "token-two",
  ]);
});

test("same memoryOwnerId across GitHub no-email and Google email aliases uses stable device index; logout/current alias and clear revoke all known aliases", async () => {
  const { store, service, calls } = fixture();
  const github = {
    id: "primary-user",
    memoryOwnerId: a.memoryOwnerId,
    role: "owner",
  };
  const google = { ...a };
  await service.registerToken(github, input(phone, "alias-phone"));
  const cookie = "novarium_push_device=" + pushDeviceCookieValue(github, phone);
  const headers = {
    Origin: "https://novarium.test",
    Host: "novarium.test",
    "Sec-Fetch-Site": "same-origin",
  };
  assert.equal(
    await revokePushOnLogout(
      {
        secure: true,
        is: () => true,
        get: (name) => headers[name],
        headers: { cookie },
      },
      {},
      {
        resolveIdentity: async () => google,
        service: () => service,
      },
    ),
    true,
  );
  assert.deepEqual(await service.notifyUser(github.memoryOwnerId), {
    sent: 0,
    status: "no_device",
  });
  await service.registerToken(github, input(phone, "alias-phone"));
  await service.registerToken(google, input(laptop, "alias-laptop"));
  await service.notifyUser(github.memoryOwnerId);
  assert.deepEqual(calls.map((c) => c.message.token).sort(), [
    "alias-laptop",
    "alias-phone",
  ]);
  calls.length = 0;
  await service.revokeDevice(google, phone);
  await service.notifyUser(github.memoryOwnerId);
  assert.deepEqual(
    calls.map((c) => c.message.token),
    ["alias-laptop"],
  );
  await store.set(
    "synchron-push-tokens-v1",
    userHandleFor(github.memoryOwnerId),
    { tokens: ["legacy-github"] },
  );
  await store.set("synchron-push-tokens-v1", userHandleFor(google.email), {
    tokens: ["legacy-google"],
  });
  await service.clear(google);
  assert.equal(
    await store.get(
      "synchron-push-tokens-v1",
      userHandleFor(github.memoryOwnerId),
    ),
    null,
  );
  assert.equal(
    await store.get("synchron-push-tokens-v1", userHandleFor(google.email)),
    null,
  );
  assert.equal(await store.get(PUSH_DEVICES, hash("alias-laptop")), null);
  assert.deepEqual(await service.notifyUser(github.memoryOwnerId), {
    sent: 0,
    status: "no_device",
  });
  await assert.rejects(
    () => service.registerToken(github, input(phone, "new-alias")),
    { code: "PUSH_ACCOUNT_CONFLICT" },
  );
});

for (const delayedRead of [1, 2])
  test(`delayed token snapshot #${delayedRead} arriving after confirmed revoke cannot dispatch to FCM`, async () => {
    const store = createLocalDocumentStore();
    const writer = fixture({ store }).service;
    await writer.registerToken(a, input(phone, "delayed-token"));
    let unblock, seen;
    const waiting = new Promise((resolve) => {
        seen = resolve;
      }),
      pause = new Promise((resolve) => {
        unblock = resolve;
      });
    let tokenReads = 0;
    const reader = fixture({
      store: {
        ...store,
        get: async (...args) => {
          const snapshot = await store.get(...args);
          if (args[0] === PUSH_DEVICES && ++tokenReads === delayedRead) {
            seen();
            await pause;
          }
          return snapshot;
        },
      },
    });
    const result = reader.service.notifyUser(a.email);
    await waiting;
    assert.equal((await writer.revokeDevice(a, phone)).revoked, true);
    unblock();
    assert.equal((await result).sent, 0);
    assert.deepEqual(reader.calls, []);
  });

test("stale registration CAS cannot automatically re-create a revoked binding; fresh explicit enrollment required", async () => {
  const store = createLocalDocumentStore(),
    writer = fixture({ store }).service;
  await writer.registerToken(a, input(phone, "renewed-token"));
  let unblock, seen;
  const waiting = new Promise((resolve) => {
      seen = resolve;
    }),
    pause = new Promise((resolve) => {
      unblock = resolve;
    });
  let first = true;
  const delayed = fixture({
    store: {
      ...store,
      commitOperations: async (ops) => {
        if (first) {
          first = false;
          seen();
          await pause;
        }
        return store.commitOperations(ops);
      },
    },
  }).service;
  const renewal = delayed.registerToken(a, input(phone, "renewed-token"));
  await waiting;
  assert.equal((await writer.revokeDevice(a, phone)).revoked, true);
  unblock();
  await assert.rejects(() => renewal, { code: "PUSH_CONSENT_RETRY_REQUIRED" });
  assert.equal((await writer.notifyUser(a.email)).sent, 0);
  assert.equal(
    (await writer.registerToken(a, input(phone, "renewed-token"))).enrolled,
    true,
  );
});

test("revoke with absent device fences a concurrently pending initial enrollment", async () => {
  const store = createLocalDocumentStore(),
    writer = fixture({ store }).service;
  let unblock, seen;
  const waiting = new Promise((resolve) => {
      seen = resolve;
    }),
    pause = new Promise((resolve) => {
      unblock = resolve;
    });
  let first = true;
  const delayed = fixture({
    store: {
      ...store,
      commitOperations: async (ops) => {
        if (first) {
          first = false;
          seen();
          await pause;
        }
        return store.commitOperations(ops);
      },
    },
  }).service;
  const enrollment = delayed.registerToken(a, input(phone, "initial-token"));
  await waiting;
  assert.equal((await writer.revokeDevice(a, phone)).revoked, true);
  unblock();
  await assert.rejects(() => enrollment, {
    code: "PUSH_CONSENT_RETRY_REQUIRED",
  });
  assert.equal((await writer.notifyUser(a.email)).sent, 0);
});
test("mounted real DM service never invokes push after an unverified durable message commit", async () => {
  const { DirectMessageService } =
    await import("../src/services/directMessageService.js");
  const store = createLocalDocumentStore(),
    pushCalls = [];
  let fail = false;
  const service = new DirectMessageService({
    store: {
      ...store,
      commitOperations: async (ops) => {
        if (fail && ops.some((op) => op.data?.items))
          throw Error("synthetic write failed");
        return store.commitOperations(ops);
      },
    },
  });
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    req.owner = a;
    next();
  });
  app.use(
    "/api/dm",
    createDirectMessageRouter({
      service,
      pushService: { notifyUser: async (to) => pushCalls.push(to) },
    }),
  );
  const api = request(app);
  await api
    .post("/api/dm")
    .send({ to: b.email, body: "durable fixture" })
    .expect(201);
  assert.equal(pushCalls.length, 1);
  fail = true;
  const failed = await api
    .post("/api/dm")
    .send({ to: b.email, body: "unverified fixture" })
    .expect(503);
  assert.equal(failed.body.code, "DM_COMMIT_UNCERTAIN");
  assert.equal(pushCalls.length, 1);
  assert.equal(failed.body.message, undefined);
  assert.equal(failed.body.push, undefined);
});
