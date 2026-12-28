import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { createDirectMessageRouter } from "../src/routes/directMessageRouter.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import { DirectMessageService, directMessageHandleForOwner, userHandleFor } from "../src/services/directMessageService.js";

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
  await send(a, "alice", { type: "offer", payload: { type: "offer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" }, peer: userHandleFor(users.bob.email) }).expect(200);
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

test("ice-servers returns Cloudflare Realtime TURN credentials and falls back to STUN on error", async () => {
  const cfTurnServer = {
    urls: ["turn:turn.cloudflare.com:3478?transport=udp", "turns:turn.cloudflare.com:5349?transport=tcp"],
    username: "cf-user",
    credential: "cf-pass",
  };
  const router = createDirectMessageRouter({
    env: {
      CF_TURN_TOKEN_ID: "token-123",
      CF_TURN_API_TOKEN: "api-secret-456",
    },
    fetchImpl: async (url, init) => {
      assert.equal(
        url,
        "https://rtc.live.cloudflare.com/v1/turn/keys/token-123/credentials/generate-ice-servers",
      );
      assert.equal(init.method, "POST");
      assert.equal(init.headers.Authorization, "Bearer api-secret-456");
      return Response.json({ iceServers: [cfTurnServer] });
    },
  });
  const api = request(express().use(router));
  const ok = await api.get("/ice-servers").expect(200);
  assert.equal(ok.body.iceServers.some((s) => s.username === "cf-user"), true);

  const failingRouter = createDirectMessageRouter({
    env: {
      CF_TURN_TOKEN_ID: "token-123",
      CF_TURN_API_TOKEN: "api-secret-456",
    },
    fetchImpl: async () => {
      throw new Error("network down");
    },
  });
  const fallback = await request(express().use(failingRouter)).get("/ice-servers").expect(200);
  assert.equal(fallback.body.iceServers.length, 2);
  assert.equal(fallback.body.iceServers[0].urls, "stun:stun.l.google.com:19302");
});

test("foreground recipient cursor preserves distinct same-ms inbound message and call behind outgoing text, verifies actual bound incoming offer privately", async (t) => {
  const store = createLocalDocumentStore();
  const service = new DirectMessageService({store});
  const users = {
    sender: {email:"sender@synthetic.invalid"},
    receiver: {email:"receiver@synthetic.invalid"},
    unrelated: {email:"unrelated@synthetic.invalid"},
  };
  const id = name => userHandleFor(users[name].email);
  const api = request(express().use(express.json(), (req,res,next)=>{
    req.owner=users[req.get("test-user")]; if(!req.owner) return res.sendStatus(401); next();
  }, createDirectMessageRouter({service, rtcStore:store, env:{},
    pushService:{notifyUser:async()=>({status:"synthetic_not_sent"})},
    fetchImpl:async()=>{throw Error("external provider prohibited");},
  })));
  const send = (who,body)=>api.post("/").set("test-user",who).send(body);
  const rtc = "/rtc/nv2_test-foreground";
  await api.post(rtc).set("test-user","sender").send({type:"offer",payload:{type:"offer",sdp:"v=0\r\nsynthetic\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"},peer:id("receiver")}).expect(200);
  t.mock.timers.enable({apis:["Date"], now:Date.now()});
  const msg1 = (await send("sender",{to:id("receiver"),body:"first"}).expect(201)).body.message;
  const call = (await send("sender",{to:id("receiver"),body:"Call nvcall://nv2_test-foreground?video=1"}).expect(201)).body.message;
  const msg2 = (await send("sender",{to:id("receiver"),body:"second"}).expect(201)).body.message;
  const reply = (await send("receiver",{to:id("sender"),body:"outgoing"}).expect(201)).body.message;
  assert.equal(msg1.createdAt,msg2.createdAt);
  assert.notEqual(msg1.id,msg2.id);
  const threadRes = await api.get("/").set("test-user","receiver").expect(200);
  assert.equal(threadRes.headers["cache-control"],"no-store");
  assert.equal(threadRes.body.recipientHandle,directMessageHandleForOwner(users.receiver));
  const thread = threadRes.body.threads[0];
  assert.equal(thread.fromMe,true);
  assert.equal(thread.lastMessage,reply.body);
  assert.deepEqual(thread.lastIncomingMessage,{id:msg2.id,createdAt:msg2.createdAt,preview:msg2.body});
  assert.deepEqual(thread.lastIncomingCall,{id:call.id,createdAt:call.createdAt,preview:call.body});
  assert.deepEqual((await api.get("/").set("test-user","unrelated").expect(200)).body.threads,[]);
  const incoming = await api.get(rtc+"/incoming").set("test-user","receiver").expect(200);
  assert.deepEqual(incoming.body,{caller:id("sender")});
  assert.equal(incoming.headers["cache-control"],"no-store");
  for(const name of ["sender","unrelated"])await api.get(rtc+"/incoming").set("test-user",name).expect(404);
  await api.get("/rtc/nv2_forged/incoming").set("test-user","receiver").expect(404);
  await api.post(rtc).set("test-user","receiver").send({type:"hangup",payload:{declined:true}}).expect(200);
  await api.get(rtc+"/incoming").set("test-user","receiver").expect(404);
  // Incoming status must not consume the hangup for the caller.
  const ended=await api.get(rtc).set("test-user","sender").expect(200);
  assert.equal(ended.body.ended,true);
  assert.equal(ended.body.events[0].payload.declined,true);
});

test("bound incoming offer requires actual descriptor and server offer freshness, unaffected by ICE", async () => {
  const store = createLocalDocumentStore();
  const users = { sender:{email:"sender@synthetic.invalid"},receiver:{email:"receiver@synthetic.invalid"} };
  const id = name => userHandleFor(users[name].email);
  let clock = Date.now();
  const api=request(express().use(express.json(),(req,_res,next)=>{req.owner=users[req.get("test-user")];next();},
    createDirectMessageRouter({rtcStore:store,now:()=>clock,env:{}})));
  const rtc="/rtc/nv2_fresh_offer";
  const send=(payload)=>api.post(rtc).set("test-user","sender").send({type:"offer",payload,peer:id("receiver")});
  for(const payload of [{},{type:"answer",sdp:"v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"},{type:"offer",sdp:""}, {type:"offer",sdp:"garbage"}, {type:"offer",sdp:"v=0\r\n"}]){
    await send(payload).expect(400);
    await api.get(rtc+"/incoming").set("test-user","receiver").expect(404);
  }
  const offer={type:"offer",sdp:"v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"};
  await send(offer).expect(200);
  await api.get(rtc+"/incoming").set("test-user","receiver").expect(200);
  clock += 61_000;
  await api.post(rtc).set("test-user","sender").send({type:"ice",payload:{candidate:"synthetic"}}).expect(200);
  await api.get(rtc+"/incoming").set("test-user","receiver").expect(404);
  // Old rows without server offer time and malformed payloads fail closed
  // even when other signals left their room.updatedAt recent.
  for(const event of [{sender:id("sender"),payload:offer},{sender:id("sender"),payload:{},createdAt:clock}]){
    await store.set("synchron-rtc-signals-v1","nv2_old_fixture",{
      participants:[id("sender"),id("receiver")],offerEvent:event,updatedAt:clock,ended:false,
    });
    await api.get("/rtc/nv2_old_fixture/incoming").set("test-user","receiver").expect(404);
  }
});

test("auth shell opaque handle uses the same verified member or owner DM mapping", async () => {
  const identities = [
    {email:" Member@synthetic.invalid ",memoryOwnerId:"identity-platform:member",id:"member"},
    {memoryOwnerId:"synthetic-primary-owner",id:"github-owner",role:"owner"},
    {id:"fallback-verified"},
  ];
  const store=createLocalDocumentStore();
  const router=createDirectMessageRouter({service:new DirectMessageService({store}),env:{}});
  for(const identity of identities){
    const api=request(express().use((req,_res,next)=>{req.owner=identity;next();},router));
    const actual=(await api.get("/").expect(200)).body.recipientHandle;
    const expected=userHandleFor(identity.email||identity.memoryOwnerId||identity.id);
    assert.equal(directMessageHandleForOwner(identity),expected);
    assert.equal(actual,expected);
    assert.match(actual,/^u_[a-f0-9]{12}$/u);
    assert.doesNotMatch(actual,/synthetic|member|github-owner/u);
  }
  assert.equal(directMessageHandleForOwner(null),"");
});
