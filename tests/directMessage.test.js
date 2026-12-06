import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { createDirectMessageRouter } from "../src/routes/directMessageRouter.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import { DirectMessageService, userHandleFor } from "../src/services/directMessageService.js";

test("direct messages support people directory (no emails), handle-based DM, attachments, and reactions", async () => {
  const docs = new Map();
  const store = {
    get: async (_col, id) => (docs.has(id) ? { data: docs.get(id) } : null),
    commitOperations: async (ops) => {
      for (const op of ops) docs.set(op.id, op.data);
    },
  };
  const service = new DirectMessageService({ store });
  const alice = { email: "alice@example.com", displayName: "Алис" };
  const bob = { email: "bob@example.com", displayName: "Боб" };
  const charlie = { email: "charlie@example.com", displayName: "Чарли" };

  // Register Bob in directory
  await service.listPeople(bob);
  const peopleForAlice = await service.listPeople(alice);
  assert.equal(peopleForAlice.length, 1);
  assert.equal(peopleForAlice[0].name, "Боб");
  assert.equal(peopleForAlice[0].email, undefined); // Never leaks emails!
  assert.deepEqual(Object.keys(peopleForAlice[0]).sort(), ["id", "initials", "name"]);

  // Send message by handle (no email typing!)
  const sent = await service.sendMessage(alice, {
    to: peopleForAlice[0].id,
    body: "Здравей, Боб!",
    attachment: {
      name: "photo.png",
      mimeType: "image/png",
      dataUrl: "data:image/png;base64,iVBORw0KGgo=",
    },
  });
  assert.equal(sent.from, userHandleFor(alice.email));
  assert.equal(sent.isMine, true);
  assert.equal(sent.attachment.name, "photo.png");

  const reacted = await service.toggleReaction(bob, sent.id, "❤️");
  assert.deepEqual(reacted.reactions["❤️"], [userHandleFor(bob.email)]);

  const bobThreads = await service.listThreads(bob);
  assert.equal(bobThreads.length, 1);
  assert.equal(bobThreads[0].peerName, "Алис");

  const threadMsgs = await service.listMessages(bob, bobThreads[0].peer);
  assert.equal(threadMsgs.length, 1);
  assert.equal(threadMsgs[0].isMine, false);

  const charlieThreads = await service.listThreads(charlie);
  assert.equal(charlieThreads.length, 0);

  await assert.rejects(
    () => service.sendMessage(alice, { to: userHandleFor(alice.email), body: "Само на себе си" }),
    /себе си/,
  );
});

test("two call router instances exchange ordered, private and retriable signals", async () => {
  const store = createLocalDocumentStore();
  const users = {
    alice: { email: "alice@example.test" },
    bob: { email: "bob@example.test" },
    charlie: { email: "charlie@example.test" },
  };
  const makeApp = () => express().use(express.json(), (req, _res, next) => {
    req.owner = users[req.get("test-user")];
    next();
  }, createDirectMessageRouter({ rtcStore: store }));
  const a = request(makeApp());
  const b = request(makeApp());
  const path = "/rtc/nv2_test-room";
  const send = (client, user, body) => client.post(path).set("test-user", user).send(body);
  await send(a, "alice", { type: "offer", payload: { type: "offer" }, peer: userHandleFor(users.bob.email) }).expect(200);
  const signal = { type: "ice", payload: { candidate: "alice-candidate" }, eventId: "alice-ice" };
  const [ice, answer] = await Promise.all([
    send(a, "alice", signal).expect(200),
    send(b, "bob", { type: "answer", payload: { type: "answer" } }).expect(200),
  ]);
  assert.notEqual(ice.body.seq, answer.body.seq);
  const retry = await send(b, "alice", signal).expect(200);
  assert.equal(retry.body.seq, ice.body.seq);
  await send(a, "alice", { type: "caption", payload: "Hello, Bob." }).expect(200);

  const received = await b.get(path).set("test-user", "bob").expect(200);
  assert.deepEqual(received.body.events.map(({ type }) => type), ["offer", "ice", "caption"]);
  assert.ok(received.body.events.every((event) => !("sender" in event)));
  await a.get(path).set("test-user", "charlie").expect(404);
  await send(b, "charlie", { type: "hangup", payload: {} }).expect(404);
  await send(b, "bob", { type: "hangup", payload: { declined: true } }).expect(200);
  const ended = await a.get(path).set("test-user", "alice").expect(200);
  assert.equal(ended.body.ended, true);
  assert.equal(ended.body.events.at(-1).payload.declined, true);
  await send(a, "alice", { type: "caption", payload: "Ended" }).expect(410);
});

test("translation uses the chosen language and retries when the provider fails", async () => {
  let attempt = 0;
  const router = createDirectMessageRouter({
    env: { GEMINI_API_KEY: "test-key", GEMINI_MODEL: "test-translation-model" },
    fetchImpl: async (url, requestInit) => {
      assert.match(url, /test-translation-model:generateContent$/u);
      assert.match(requestInit.body, /language code \\"de\\"/u);
      if (attempt++ === 0) return Response.json({}, { status: 503 });
      return Response.json({ candidates: [{ content: { parts: [{ text: "Guten Tag" }] } }] });
    },
  });
  const api = request(express().use(express.json(), router));
  const translate = () => api.post("/translate").send({ text: "Hello", targetLang: "de" }).expect(200);
  assert.deepEqual((await translate()).body, { translated: "Hello", sameLanguage: true, unavailable: true });
  assert.deepEqual((await translate()).body, { translated: "Guten Tag", sameLanguage: false });
  assert.deepEqual((await translate()).body, { translated: "Guten Tag", sameLanguage: false });
  assert.equal(attempt, 2);
});

test("translation uses Vertex AI Gemini adapter without GEMINI_API_KEY", async () => {
  let calls = 0;
  const router = createDirectMessageRouter({
    env: {
      VERTEX_AI_ENABLED: "true",
      VERTEX_AI_PROJECT_ID: "novarium-test",
    },
    vertexTranslateImpl: async ({ input }) => {
      calls += 1;
      assert.match(input[0].content, /language code "bg"/u);
      return { text: "Здравей, приятелю" };
    },
    fetchImpl: async () => {
      throw new Error("should not call API-key endpoint when Vertex AI succeeds");
    },
  });
  const api = request(express().use(express.json(), router));
  const res = await api.post("/translate").send({ text: "Hello, friend", targetLang: "bg" }).expect(200);
  assert.deepEqual(res.body, { translated: "Здравей, приятелю", sameLanguage: false });
  assert.equal(calls, 1);
});
