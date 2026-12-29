import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import {
  CALL_ROOM_MAX_AGE_HOURS,
  createDirectMessageRouter,
  removeStaleCallRooms,
} from "../src/routes/directMessageRouter.js";
import {
  createLocalDocumentStore,
  getLocalDocumentStore,
} from "../src/services/localDocumentStore.js";
import {
  DirectMessageService,
  removeExpiredPeopleHolds,
  userHandleFor,
} from "../src/services/directMessageService.js";

const DM = "synchron-direct-messages-v1";
const RTC = "synchron-rtc-signals-v1";
const HOUR = 60 * 60 * 1000;

// A signed-in member as a page request (req.owner) sees them.
const member = (email, displayName) => ({
  id: `uid-${email}`,
  email,
  displayName,
  role: "member",
  authProvider: "identity-platform",
  memoryOwnerId: `identity-platform:uid-${email}`,
});
// The same person as the account deletion sees them (no display name).
const identityOf = ({ id, memoryOwnerId, email, authProvider, role }) =>
  ({ id, memoryOwnerId, email, authProvider, role });
const handle = (person) => userHandleFor(person.email);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clash = () => Object.assign(new Error("clash"), { upstreamErrorStatus: "FAILED_PRECONDITION" });

const alice = member("alice@example.test", "Алис");
const bob = member("bob@example.test", "Боб");
const carol = member("carol@example.test", "Карол");
const dave = member("dave@example.test", "Дейв");

test("forgetPerson removes only that person's entry; their messages stay with the other person", async () => {
  const store = createLocalDocumentStore();
  const service = new DirectMessageService({ store });
  // Near misses: an email that only starts like Bob's, a shorter one, and
  // one whose handle starts with the same 8 characters as Bob's.
  const bobby = member("bob@example.test.org", "Боби");
  const bo = member("bo@example.test", "Бо");
  const twin = member("bob-twin-10661916@example.test", "Близнак");
  assert.equal(handle(twin).slice(0, 8), handle(bob).slice(0, 8));
  assert.notEqual(handle(twin), handle(bob));
  for (const person of [alice, bob, bobby, bo, twin]) await service.listPeople(person);

  const fromBob = await service.sendMessage(bob, {
    to: handle(alice),
    body: "Здравей, Алис!",
    attachment: { name: "photo.png", mimeType: "image/png", dataUrl: "data:image/png;base64,iVBORw0KGgo=" },
  });
  await pause(5);
  const fromAlice = await service.sendMessage(alice, { to: handle(bob), body: "Здравей, Боб!" });
  await service.toggleReaction(bob, fromAlice.id, "❤️");
  await service.sendMessage(bobby, { to: handle(bo), body: "Между други хора" });

  // Same handle as the chat computes, also with other capitals and spaces.
  assert.equal(
    await service.forgetPerson(identityOf({ ...bob, email: " BOB@Example.TEST " })),
    true,
  );

  const stored = (await store.get(DM, "people")).data.people;
  assert.deepEqual(Object.keys(stored).sort(), [alice, bobby, bo, twin].map(handle).sort());
  const seenByAlice = await service.listPeople(alice);
  assert.deepEqual(seenByAlice.map((person) => person.name).sort(), ["Близнак", "Бо", "Боби"]);
  for (const person of seenByAlice) assert.deepEqual(Object.keys(person).sort(), ["id", "initials", "name"]);

  // What stays: every message with its text, attachment, name and handles.
  const thread = await service.listMessages(alice, handle(bob));
  assert.deepEqual(thread.map((message) => message.id), [fromBob.id, fromAlice.id]);
  assert.equal(thread[0].fromName, "Боб");
  assert.equal(thread[0].from, handle(bob));
  assert.equal(thread[0].attachment.dataUrl, "data:image/png;base64,iVBORw0KGgo=");
  assert.deepEqual(thread[1].reactions["❤️"], [handle(bob)]);
  // Alice's chat list names Bob only from his own newest message; here hers
  // is the newest, so the list says "Потребител".
  const [row] = await service.listThreads(alice);
  assert.equal(row.peer, handle(bob));
  assert.equal(row.peerName, "Потребител");

  // Nothing more to remove: false, and the others stay as they are.
  assert.equal(await service.forgetPerson(identityOf(bob)), false);
  assert.equal(await service.forgetPerson(identityOf(member("nobody@example.test", "X"))), false);
  assert.equal(await service.forgetPerson({}), false);
  assert.deepEqual(
    Object.keys((await store.get(DM, "people")).data.people).sort(),
    [alice, bobby, bo, twin].map(handle).sort(),
  );
});

test("for 10 minutes a page still open cannot add the removed person back; the list keeps only their handle and the time", async () => {
  const shared = createLocalDocumentStore();
  const clock = { now: Date.UTC(2026, 11, 3, 12) };
  // Two servers: the deletion runs on one, Bob's open page polls the other.
  const deleting = new DirectMessageService({ store: shared, now: () => clock.now });
  const polling = new DirectMessageService({ store: shared, now: () => clock.now });
  await polling.listPeople(alice);
  await polling.listThreads(bob);
  assert.equal(await deleting.forgetPerson(identityOf(bob)), true);
  const removedAt = clock.now;

  for (const later of [5_000, 61_000, 9 * 60_000]) {
    clock.now = removedAt + later;
    await polling.listThreads(bob);
    await polling.listPeople(bob);
    await polling.sendMessage(bob, { to: handle(alice), body: "Още съм тук" });
    assert.deepEqual((await polling.listPeople(alice)).map((person) => person.id), []);
  }
  const stored = (await shared.get(DM, "people")).data;
  assert.deepEqual(stored.holds, { [handle(bob)]: removedAt });
  assert.ok(!JSON.stringify(stored).includes("Боб"));

  // After 10 minutes the hold is gone with the next change of the list, and
  // a person signing up again with the same email is listed again.
  clock.now = removedAt + 10 * 60_000;
  await polling.listPeople(carol);
  assert.deepEqual((await shared.get(DM, "people")).data.holds, {});
  await polling.listThreads(bob);
  assert.deepEqual((await polling.listPeople(alice)).map((person) => person.name).sort(), ["Боб", "Карол"]);
});

test("removeExpiredPeopleHolds drops holds whose 10 minutes are over and never throws", async (t) => {
  const shared = createLocalDocumentStore();
  const clock = { now: Date.UTC(2026, 11, 3, 12) };
  const service = new DirectMessageService({ store: shared, now: () => clock.now });
  await service.listPeople(alice);
  await service.forgetPerson(identityOf(bob));
  clock.now += 5 * 60_000;
  await service.forgetPerson(identityOf(carol));
  assert.equal(await removeExpiredPeopleHolds({ service }), 0);
  clock.now += 5 * 60_000;
  assert.equal(await removeExpiredPeopleHolds({ service }), 1);
  assert.deepEqual(Object.keys((await shared.get(DM, "people")).data.holds), [handle(carol)]);
  assert.ok((await shared.get(DM, "people")).data.people[handle(alice)]);

  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args));
  const broken = new DirectMessageService({
    store: { async get() { throw Object.assign(new Error("down 203.0.113.7"), { code: "FIRESTORE_UNAVAILABLE" }); } },
  });
  assert.equal(await removeExpiredPeopleHolds({ service: broken }), 0);
  assert.equal(logged.length, 1);
  assert.equal(logged[0][0], "[Direct messages] Removal hold cleanup failure");
  assert.ok(!JSON.stringify(logged).includes("203.0.113.7"));
});

test("forgetPerson works without a store and reports what it removed", async () => {
  const service = new DirectMessageService({ store: null });
  service._docStore = () => null;
  await service.listPeople(alice);
  await service.listPeople(bob);
  assert.equal(await service.forgetPerson(identityOf(alice)), true);
  await assert.rejects(service.listThreads(alice), { code: "DM_STORAGE_UNAVAILABLE" });
  await service.listPeople(alice);
  assert.deepEqual((await service.listPeople(bob)).map((person) => person.id), []);
  assert.equal(await service.forgetPerson(identityOf(alice)), false);
});

test("a server holding an older copy of the people list cannot bring a removed person back", async () => {
  const shared = createLocalDocumentStore();
  const first = new DirectMessageService({ store: shared });
  await first.listPeople(alice);
  await first.listPeople(bob);

  // Carol's server reads the list (still with Bob); the deletion runs on
  // another server before Carol's server writes.
  const deleting = new DirectMessageService({ store: shared });
  let interleaved = false;
  const carolsServer = new DirectMessageService({
    store: {
      ...shared,
      async commitOperations(operations) {
        if (!interleaved && operations.some((operation) => operation.id === "people")) {
          interleaved = true;
          assert.equal(await deleting.forgetPerson(identityOf(bob)), true);
        }
        return shared.commitOperations(operations);
      },
    },
  });
  const seenByCarol = await carolsServer.listPeople(carol);
  assert.equal(interleaved, true);
  assert.deepEqual(seenByCarol.map((person) => person.id).sort(), [handle(alice)]);
  let people = (await shared.get(DM, "people")).data.people;
  assert.deepEqual(Object.keys(people).sort(), [alice, carol].map(handle).sort());

  // The other way round: Dave arrives between the deletion's read and write.
  const touching = new DirectMessageService({ store: shared });
  let raced = false;
  const deleter = new DirectMessageService({
    store: {
      ...shared,
      async commitOperations(operations) {
        if (!raced) {
          raced = true;
          await touching.listPeople(dave);
        }
        return shared.commitOperations(operations);
      },
    },
  });
  assert.equal(await deleter.forgetPerson(identityOf(alice)), true);
  people = (await shared.get(DM, "people")).data.people;
  assert.deepEqual(Object.keys(people).sort(), [carol, dave].map(handle).sort());
});

test("when the list cannot be read nothing is written or shown from memory, and forgetPerson fails loudly", async () => {
  const shared = createLocalDocumentStore();
  let failReads = false;
  let writes = 0;
  const flaky = {
    ...shared,
    async get(...args) {
      if (failReads) throw Object.assign(new Error("down"), { code: "FIRESTORE_UNAVAILABLE" });
      return shared.get(...args);
    },
    async commitOperations(operations) {
      writes += 1;
      return shared.commitOperations(operations);
    },
  };
  const carolsServer = new DirectMessageService({ store: flaky });
  await new DirectMessageService({ store: shared }).listPeople(bob);
  assert.deepEqual((await carolsServer.listPeople(carol)).map((person) => person.name), ["Боб"]);
  await new DirectMessageService({ store: shared }).forgetPerson(identityOf(bob));

  failReads = true;
  writes = 0;
  assert.deepEqual(await carolsServer.listPeople(carol), []);
  await assert.rejects(() => carolsServer.listThreads(carol), { code: "DM_STORAGE_UNAVAILABLE" });
  assert.equal(writes, 0);
  await assert.rejects(() => carolsServer.forgetPerson(identityOf(carol)), /down/u);
  await assert.rejects(() => carolsServer.exportPerson(carol), { code: "DM_STORAGE_UNAVAILABLE" });
  assert.equal(writes, 0);
});

test("forgetPerson keeps trying through clashes, then says the list is busy; a visit gives up quietly", async () => {
  const shared = createLocalDocumentStore();
  await new DirectMessageService({ store: shared }).listPeople(alice);
  let attempts = 0;
  const busy = new DirectMessageService({
    store: {
      ...shared,
      async commitOperations() {
        attempts += 1;
        throw clash();
      },
    },
  });
  await assert.rejects(
    () => busy.forgetPerson(identityOf(alice)),
    (error) => error.code === "DM_PEOPLE_BUSY" && error.status === 503 && /зает/u.test(error.message),
  );
  assert.equal(attempts, 8);
  attempts = 0;
  assert.deepEqual((await busy.listPeople(bob)).map((person) => person.name), ["Алис"]);
  assert.equal(attempts, 3);
  assert.ok((await shared.get(DM, "people")).data.people[handle(alice)]);
});

test("a visit rewrites the shared list at most once a minute unless the name changed", async () => {
  const shared = createLocalDocumentStore();
  let writes = 0;
  const service = new DirectMessageService({
    store: {
      ...shared,
      async commitOperations(operations) {
        writes += 1;
        return shared.commitOperations(operations);
      },
    },
  });
  await service.listPeople(alice);
  await service.listThreads(alice);
  await service.listPeople(alice);
  assert.equal(writes, 1);
  await service.listPeople({ ...alice, displayName: "Алиса" });
  assert.equal(writes, 2);
  assert.equal((await service.listPeople(bob))[0].name, "Алиса");
});

test("exportPerson gives the person's own entry and only the messages they sent or received", async () => {
  const store = createLocalDocumentStore();
  const service = new DirectMessageService({ store });
  for (const person of [alice, bob, carol, dave]) await service.listPeople(person);
  await service.sendMessage(alice, {
    to: handle(bob),
    body: "Снимка",
    attachment: { name: "a.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" },
  });
  await pause(5);
  await service.sendMessage(bob, { to: handle(alice), body: "Благодаря" });
  await service.sendMessage(carol, { to: handle(dave), body: "Само за Дейв" });

  const copy = await service.exportPerson(identityOf(alice));
  assert.equal(copy.handle, handle(alice));
  assert.deepEqual(Object.keys(copy.person).sort(), ["initials", "lastSeenAt", "name"]);
  assert.equal(copy.person.name, "Алис");
  assert.deepEqual(copy.messages.map((message) => [message.body, message.sentByMe]), [
    ["Снимка", true],
    ["Благодаря", false],
  ]);
  assert.deepEqual(copy.messages[0].attachment, { name: "a.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" });
  assert.equal(copy.messages[1].fromName, "Боб");
  const text = JSON.stringify(copy);
  assert.ok(!text.includes("Само за Дейв"));
  assert.ok(!text.includes("Карол"));
  assert.deepEqual(await service.exportPerson({}), { handle: null, person: null, messages: [] });
});

function callApi(store, clock) {
  const users = { alice, bob, carol, dave };
  const app = express().use(express.json(), (req, _res, next) => {
    req.owner = users[req.get("test-user")];
    next();
  }, createDirectMessageRouter({ rtcStore: store, now: () => clock.now }));
  const api = request(app);
  return {
    send: (user, room, body) => api.post(`/rtc/${room}`).set("test-user", user).send(body),
    read: (user, room) => api.get(`/rtc/${room}`).set("test-user", user),
  };
}

test("hang-up deletes offers, answers, network candidates and captions at once; the room goes when the other person reads the end", async () => {
  const store = createLocalDocumentStore();
  const clock = { now: Date.UTC(2026, 11, 3, 12) };
  const { send, read } = callApi(store, clock);
  const room = "nv2_room-alice-bob";
  const otherRoom = "nv2_room-carol-dave";
  await send("alice", room, { type: "offer", payload: { type: "offer", sdp: "v=0\r\no=alice 198.51.100.4\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" }, peer: handle(bob) }).expect(200);
  await send("bob", room, { type: "answer", payload: { type: "answer", sdp: "o=bob 198.51.100.9" } }).expect(200);
  await send("alice", room, { type: "ice", payload: { candidate: "candidate:1 1 udp 1 203.0.113.7 54400 typ srflx" } }).expect(200);
  await send("alice", room, { type: "caption", payload: "Лична реплика" }).expect(200);
  // Another call, between other people, at the same time.
  await send("carol", otherRoom, { type: "offer", payload: { type: "offer", sdp: "v=0\r\no=carol\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" }, peer: handle(dave) }).expect(200);

  clock.now += 30_000;
  const hangup = await send("bob", room, {
    type: "hangup",
    payload: { declined: true, note: "допълнително" },
    eventId: "bob-hangup-1",
  }).expect(200);
  const marker = (await store.get(RTC, room)).data;
  assert.equal(marker.ended, true);
  assert.equal(marker.endedAt, clock.now);
  assert.equal(marker.updatedAt, clock.now);
  assert.equal(marker.offerEvent, null);
  assert.equal(marker.answerEvent, null);
  assert.deepEqual(marker.events.map(({ type, payload }) => ({ type, payload })), [
    { type: "hangup", payload: { declined: true } },
  ]);
  assert.deepEqual([...marker.participants].sort(), [alice, bob].map(handle).sort());
  const kept = JSON.stringify(marker);
  for (const gone of ["198.51.100.4", "198.51.100.9", "203.0.113.7", "Лична реплика", "допълнително"]) {
    assert.ok(!kept.includes(gone), `${gone} is still stored`);
  }

  // A retry of the same hang-up keeps its number.
  const retried = await send("bob", room, { type: "hangup", payload: {}, eventId: "bob-hangup-1" }).expect(200);
  assert.equal(retried.body.seq, hangup.body.seq);
  // The one who hung up, and anyone outside the call, do not remove it.
  await read("bob", room).expect(200);
  await read("carol", room).expect(404);
  await send("carol", room, { type: "hangup", payload: {} }).expect(404);
  assert.ok(await store.get(RTC, room));

  // Alice learns of the decline; with that the room is gone.
  const ended = await read("alice", room).expect(200);
  assert.equal(ended.body.ended, true);
  assert.deepEqual(ended.body.events, [{ seq: hangup.body.seq, type: "hangup", payload: { declined: true } }]);
  assert.equal(await store.get(RTC, room), null);
  await send("alice", room, { type: "caption", payload: "Още" }).expect(410);
  await read("alice", room).expect(404);

  // The other call is untouched.
  const untouched = (await store.get(RTC, otherRoom)).data;
  assert.equal(untouched.ended, false);
  assert.equal(untouched.offerEvent.payload.sdp, "v=0\r\no=carol\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n");
});

test("a late caption or network candidate does not remove the room before the other person reads how the call ended", async () => {
  const store = createLocalDocumentStore();
  const clock = { now: Date.UTC(2026, 11, 3, 12) };
  const { send, read } = callApi(store, clock);

  // Bob hangs up while Alice's last caption ("Чао") is still on its way.
  const room = "nv2_late-caption";
  await send("alice", room, { type: "offer", payload: { type: "offer", sdp: "v=0\r\no=alice\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" }, peer: handle(bob) }).expect(200);
  await send("bob", room, { type: "answer", payload: { type: "answer", sdp: "o=bob" } }).expect(200);
  const hangup = await send("bob", room, { type: "hangup", payload: {} }).expect(200);
  await send("alice", room, { type: "caption", payload: "Чао" }).expect(410);
  assert.ok(await store.get(RTC, room), "a late caption removed the room before Alice read the end");
  // Any other late signal from Alice is refused the same way and kept out.
  await send("alice", room, { type: "ice", payload: { candidate: "candidate:2 1 udp 1 203.0.113.8 54401 typ srflx" } }).expect(410);
  await send("alice", room, { type: "answer", payload: { type: "answer", sdp: "o=late" } }).expect(410);
  await send("alice", room, { type: "offer", payload: { type: "offer", sdp: "v=0\r\no=again\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" } }).expect(410);
  const marker = (await store.get(RTC, room))?.data;
  assert.ok(marker, "the end marker must wait for Alice's read");
  const kept = JSON.stringify(marker);
  for (const gone of ["Чао", "203.0.113.8", "o=late", "o=again"]) assert.ok(!kept.includes(gone), `${gone} is stored`);
  // Her next read learns that the call ended; with that the room goes.
  const ended = await read("alice", room).expect(200);
  assert.equal(ended.body.ended, true);
  assert.deepEqual(ended.body.events, [{ seq: hangup.body.seq, type: "hangup", payload: {} }]);
  assert.equal(await store.get(RTC, room), null);

  // A decline crosses the caller's trickled network candidate: the caller
  // still learns that the call was declined.
  const declinedRoom = "nv2_declined";
  await send("alice", declinedRoom, { type: "offer", payload: { type: "offer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" }, peer: handle(bob) }).expect(200);
  const decline = await send("bob", declinedRoom, { type: "hangup", payload: { declined: true } }).expect(200);
  await send("alice", declinedRoom, { type: "ice", payload: { candidate: "candidate:3 1 udp 1 203.0.113.9 54402 typ srflx" } }).expect(410);
  assert.ok(await store.get(RTC, declinedRoom));
  const declined = await read("alice", declinedRoom).expect(200);
  assert.equal(declined.body.ended, true);
  assert.deepEqual(declined.body.events, [{ seq: decline.body.seq, type: "hangup", payload: { declined: true } }]);
  assert.equal(await store.get(RTC, declinedRoom), null);
});

test("a second hang-up removes the room; a late signal from the one who hung up does not", async () => {
  const store = createLocalDocumentStore();
  const clock = { now: Date.UTC(2026, 11, 3, 12) };
  const { send } = callApi(store, clock);
  await send("alice", "nv2_both", { type: "offer", payload: { type: "offer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" }, peer: handle(bob) }).expect(200);
  await send("alice", "nv2_both", { type: "hangup", payload: {} }).expect(200);
  await send("alice", "nv2_both", { type: "caption", payload: "късно" }).expect(410);
  assert.ok(await store.get(RTC, "nv2_both"));
  // A late candidate from Bob is refused but leaves the room for his read.
  await send("bob", "nv2_both", { type: "ice", payload: { candidate: "x" } }).expect(410);
  assert.ok(await store.get(RTC, "nv2_both"));
  // Bob hangs up at the same moment: he is told it ended, and the room goes.
  await send("bob", "nv2_both", { type: "hangup", payload: {} }).expect(410);
  assert.equal(await store.get(RTC, "nv2_both"), null);
});

test("a room without a valid time counts as stale", async () => {
  const store = createLocalDocumentStore();
  const clock = { now: Date.UTC(2026, 11, 3, 12) };
  const { send, read } = callApi(store, clock);
  await store.set(RTC, "nv2_no-time", { events: [], participants: [handle(alice), handle(bob)], seq: 1 });
  await read("alice", "nv2_no-time").expect(410);
  await send("alice", "nv2_no-time", { type: "ice", payload: { candidate: "x" } }).expect(410);
});

test("removeStaleCallRooms removes rooms past 24 hours and ended rooms nobody read, and keeps the rest", async () => {
  assert.equal(CALL_ROOM_MAX_AGE_HOURS, 24);
  const store = createLocalDocumentStore();
  const now = Date.UTC(2026, 11, 3, 12);
  const people = [handle(alice), handle(bob)];
  const rooms = {
    "nv2_live": { updatedAt: now - 60_000, ended: false },
    "nv2_quiet": { updatedAt: now - 23 * HOUR, ended: false },
    "nv2_stale-one": { updatedAt: now - 25 * HOUR, ended: false },
    "nv2_stale-two": { updatedAt: now - 24 * HOUR - 1, ended: false },
    "nv2_just-ended": { updatedAt: now - 60_000, endedAt: now - 60_000, ended: true },
    "nv2_ended-unread": { updatedAt: now - 3 * 60_000, endedAt: now - 3 * 60_000, ended: true },
  };
  for (const [id, data] of Object.entries(rooms)) await store.set(RTC, id, { events: [], participants: people, ...data });
  // A room in the shape the first version wrote: only events and updatedAt.
  await store.set(RTC, "legacy-room", { events: [{ seq: 1, sender: "alice@example.test", type: "offer", payload: {} }], updatedAt: now - 30 * HOUR });
  // The same field in another collection is never touched.
  await store.set("synchron-other-v1", "keep", { updatedAt: 0, endedAt: 0 });

  const queries = [];
  const spy = {
    ...store,
    query(collection, options) {
      queries.push({ collection, options });
      return store.query(collection, options);
    },
  };
  assert.equal(await removeStaleCallRooms({ now, store: spy }), 4);
  const left = [];
  for (const id of [...Object.keys(rooms), "legacy-room"]) if (await store.get(RTC, id)) left.push(id);
  assert.deepEqual(left.sort(), ["nv2_just-ended", "nv2_live", "nv2_quiet"]);
  assert.ok(await store.get("synchron-other-v1", "keep"));
  // Every query is one range filter on one field with no order, which
  // Firestore's automatic single-field indexes serve.
  assert.ok(queries.length >= 2);
  for (const { collection, options } of queries) {
    assert.equal(collection, RTC);
    assert.equal(options.filters.length, 1);
    assert.equal(options.filters[0].op, "LESS_THAN");
    assert.ok(["endedAt", "updatedAt"].includes(options.filters[0].field));
    assert.equal(options.orderBy, undefined);
    assert.equal(options.startAfterId, undefined);
    assert.ok(options.limit <= 50);
  }

  assert.equal(await removeStaleCallRooms({ now, maxAgeHours: 22, store }), 1);
  assert.equal(await store.get(RTC, "nv2_quiet"), null);
  assert.equal(await removeStaleCallRooms({ now: now + 2 * 60_000, store }), 1);
  assert.equal(await store.get(RTC, "nv2_just-ended"), null);
  assert.ok(await store.get(RTC, "nv2_live"));
});

test("removeStaleCallRooms deletes at most 20 batches of 50 in one run", async () => {
  const store = createLocalDocumentStore();
  const now = Date.UTC(2026, 11, 3, 12);
  for (let index = 0; index < 1_050; index += 1) {
    await store.set(RTC, `nv2_old-${String(index).padStart(4, "0")}`, { events: [], updatedAt: now - 48 * HOUR });
  }
  let commits = 0;
  const counting = {
    ...store,
    async commitOperations(operations) {
      commits += 1;
      assert.ok(operations.length <= 50);
      return store.commitOperations(operations);
    },
  };
  assert.equal(await removeStaleCallRooms({ now, store: counting }), 1_000);
  assert.equal(commits, 20);
  assert.equal(await removeStaleCallRooms({ now, store: counting }), 50);
  assert.equal(await removeStaleCallRooms({ now, store: counting }), 0);
});

test("removeStaleCallRooms never throws and logs one safe line", async (t) => {
  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args));
  const broken = {
    async query() {
      throw Object.assign(new Error("detail with 203.0.113.7"), { code: "FIRESTORE_UNAVAILABLE", status: 503 });
    },
  };
  assert.equal(await removeStaleCallRooms({ store: broken }), 0);
  assert.equal(logged.length, 1);
  assert.equal(logged[0][0], "[Calls] Stale room cleanup failure");
  assert.equal(logged[0][1].code, "FIRESTORE_UNAVAILABLE");
  assert.ok(!JSON.stringify(logged).includes("203.0.113.7"));

  // A failure halfway keeps what already went.
  const store = createLocalDocumentStore();
  const now = Date.UTC(2026, 11, 3, 12);
  for (let index = 0; index < 60; index += 1) {
    await store.set(RTC, `nv2_half-${index}`, { events: [], updatedAt: now - 48 * HOUR });
  }
  let commits = 0;
  const failsSecond = {
    ...store,
    async commitOperations(operations) {
      commits += 1;
      if (commits === 2) throw Object.assign(new Error("down"), { code: "FIRESTORE_UNAVAILABLE" });
      return store.commitOperations(operations);
    },
  };
  assert.equal(await removeStaleCallRooms({ now, store: failsSecond }), 50);
  assert.equal(logged.length, 2);
  assert.equal(await removeStaleCallRooms({ now: Number.NaN, store }), 0);
  assert.equal(logged.length, 3);
});

test("the cleanup timer can call both cleanups with no arguments", async () => {
  const saved = process.env.PERSISTENCE_BACKEND;
  process.env.PERSISTENCE_BACKEND = "local";
  try {
    const shared = getLocalDocumentStore();
    await shared.set(RTC, "nv2_timer-stale", { events: [], updatedAt: Date.now() - 25 * HOUR });
    await shared.set(RTC, "nv2_timer-fresh", { events: [], updatedAt: Date.now() });
    assert.equal(await removeStaleCallRooms(), 1);
    assert.equal(await shared.get(RTC, "nv2_timer-stale"), null);
    assert.ok(await shared.get(RTC, "nv2_timer-fresh"));
    // An odd argument falls back to the defaults instead of failing.
    assert.equal(await removeStaleCallRooms(null), 0);
    assert.ok(await shared.get(RTC, "nv2_timer-fresh"));

    // The shared service: an expired hold goes, a live one stays.
    await shared.set(DM, "people", {
      people: { [handle(alice)]: { id: handle(alice), name: "Алис", initials: "АЛ" } },
      holds: { [handle(bob)]: Date.now() - 11 * 60_000, [handle(carol)]: Date.now() },
    });
    assert.equal(await removeExpiredPeopleHolds(), 1);
    assert.equal(await removeExpiredPeopleHolds(null), 0);
    const kept = (await shared.get(DM, "people")).data;
    assert.deepEqual(Object.keys(kept.holds), [handle(carol)]);
    assert.deepEqual(Object.keys(kept.people), [handle(alice)]);
  } finally {
    if (saved === undefined) delete process.env.PERSISTENCE_BACKEND;
    else process.env.PERSISTENCE_BACKEND = saved;
  }
});

test("a translation is reused from memory for 10 minutes only", async () => {
  const clock = { now: 0 };
  let calls = 0;
  const router = createDirectMessageRouter({
    env: { GEMINI_API_KEY: "test-key" },
    now: () => clock.now,
    fetchImpl: async (_url, init) => {
      calls += 1;
      const prompt = JSON.parse(init.body).contents[0].parts[0].text;
      // Only the text and the language go to Gemini, no names or handles.
      assert.ok(prompt.endsWith("\n\nЗдравей"));
      assert.ok(!prompt.includes("@"));
      return Response.json({ candidates: [{ content: { parts: [{ text: `Hallo ${calls}` }] } }] });
    },
  });
  const api = request(express().use(express.json(), router));
  const translate = () => api.post("/translate").send({ text: "Здравей", targetLang: "de" }).expect(200);
  assert.equal((await translate()).body.translated, "Hallo 1");
  clock.now += 9 * 60_000;
  assert.equal((await translate()).body.translated, "Hallo 1");
  clock.now += 60_000;
  assert.equal((await translate()).body.translated, "Hallo 2");
  assert.equal(calls, 2);
});
