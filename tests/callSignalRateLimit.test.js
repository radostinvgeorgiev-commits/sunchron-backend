import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";
import {
  CALL_SIGNAL_LIMIT,
  createRateLimiters,
  limitCallSignalsApart,
} from "../src/middleware/rateLimits.js";
import { createDirectMessageRouter } from "../src/routes/directMessageRouter.js";
import { userHandleFor } from "../src/services/directMessageService.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";

// Two test accounts on one home network (one address) in one call: each
// side polls the room about once a second. Before call signals had their own
// per-account limit, the shared 600-per-address read limit ended the call
// after about 5.5 minutes.
test("a 15-minute call between two accounts on one address is not rate limited", async () => {
  const users = {
    first: { email: "first-tester@example.test" },
    second: { email: "second-tester@example.test" },
  };
  const { sessionReadRateLimiter, callSignalRateLimiter } = createRateLimiters({});
  const app = express().use(
    express.json(),
    (req, _res, next) => {
      req.owner = users[req.get("test-user")];
      next();
    },
    limitCallSignalsApart({
      callLimiter: callSignalRateLimiter,
      otherLimiter: sessionReadRateLimiter,
    }),
    createDirectMessageRouter({ rtcStore: createLocalDocumentStore() }),
  );
  const client = request(app);
  const room = "/rtc/nv2_two_testers";
  await client
    .post(room)
    .set("test-user", "first")
    .send({ type: "offer", payload: { type: "offer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" }, peer: userHandleFor(users.second.email) })
    .expect(200);
  const pollsPerSide = Math.ceil((15 * 60) / 1.1);
  for (let poll = 0; poll < pollsPerSide; poll += 1) {
    for (const user of ["first", "second"]) {
      await client.get(`${room}?since=0`).set("test-user", user).expect(200);
    }
  }
  // Ordinary chat reads keep the per-address limit.
  const chat = await client.get("/ice-servers").set("test-user", "first");
  assert.equal(chat.status, 200);
  assert.ok(pollsPerSide < CALL_SIGNAL_LIMIT);
});

test("call signals are limited per account, not shared with another account", async () => {
  const { callSignalRateLimiter } = createRateLimiters({ CALL_SIGNAL_RATE_LIMIT: "3" });
  const owners = { a: { email: "a@example.test" }, b: { email: "b@example.test" } };
  const app = express().use(
    (req, _res, next) => {
      req.owner = owners[req.get("test-user")];
      next();
    },
    limitCallSignalsApart({
      callLimiter: callSignalRateLimiter,
      otherLimiter: (_req, _res, next) => next(),
    }),
    (_req, res) => res.json({ ok: true }),
  );
  const client = request(app);
  for (let i = 0; i < 3; i += 1) await client.get("/rtc/room").set("test-user", "a").expect(200);
  await client.get("/rtc/room").set("test-user", "a").expect(429);
  await client.get("/rtc/room").set("test-user", "b").expect(200);
  await client.get("/people").set("test-user", "a").expect(200);
});
