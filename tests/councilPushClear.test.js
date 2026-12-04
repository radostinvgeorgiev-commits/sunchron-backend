import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

import {
  clearCouncilIntents,
  consumeCouncilIntent,
  CouncilIntentError,
  createCouncilIntent,
  listCouncilIntentsForExport,
  setFirestoreCouncilIntentStoreForTests,
} from "../src/services/councilIntentService.js";
import {
  createLocalDocumentStore,
  getLocalDocumentStore,
  resetLocalDocumentStoreForTests,
} from "../src/services/localDocumentStore.js";
import { PushNotificationService } from "../src/services/pushNotificationService.js";

const COUNCIL = "synchron-council-intents-v1";
const PUSH = "synchron-push-tokens-v1";
const ME = "identity-platform:person-one";
const OTHER = "identity-platform:person-two";
// Creating and using an intent requires Firestore. The data download and
// account deletion take the store as configured: here the in-process one.
const FIRESTORE = {
  PERSISTENCE_BACKEND: "firestore",
  GOOGLE_CLOUD_PROJECT: "test-project",
};
const LOCAL = { PERSISTENCE_BACKEND: "local" };

afterEach(() => {
  setFirestoreCouncilIntentStoreForTests(null);
  resetLocalDocumentStoreForTests();
});

// Intents are created through a stand-in for Firestore that writes to the
// same in-process store the service reads with the LOCAL settings. That store
// returns at most 1000 documents a query and refuses a commit over 500 writes.
function createIntoLocalStore() {
  const store = getLocalDocumentStore();
  setFirestoreCouncilIntentStoreForTests({
    get: (id, options) => store.get(COUNCIL, id, options),
    set: (id, data, options) => store.set(COUNCIL, id, data, options),
  });
}

// From here on the service builds its own store, as in production.
function useConfiguredStore() {
  setFirestoreCouncilIntentStoreForTests(null);
}

const at = (minute) =>
  new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString();

// `name` is "me-…" or "other-…"; each person chats in one session.
function addIntent(ownerId, name, minute) {
  return createCouncilIntent(
    {
      ownerId,
      sessionId: `session-${name.split("-")[0]}`,
      question: `Въпрос ${name}`,
      recommendation: "Препоръка",
      rationale: "Причина",
      nextSteps: ["Стъпка"],
    },
    { env: FIRESTORE, createId: () => name, now: () => at(minute) },
  );
}

function useIntent(ownerId, name, minute) {
  return consumeCouncilIntent(
    {
      ownerId,
      sessionId: `session-${name.split("-")[0]}`,
      intentId: `council-${name}`,
    },
    { env: FIRESTORE, now: () => at(minute + 1) },
  );
}

// Every intent left in the store, whoever owns it.
function everyIntent() {
  return getLocalDocumentStore().query(COUNCIL, {
    filters: [{ field: "createdAt", op: "GREATER_THAN_OR_EQUAL", value: "" }],
    limit: 1000,
  });
}

test("council: the download holds every intent of the person and clear deletes them all, past one page", async () => {
  createIntoLocalStore();
  const names = Array.from(
    { length: 1203 },
    (_, index) => `me-${String(index).padStart(5, "0")}`,
  );
  for (const [minute, name] of names.entries()) {
    await addIntent(ME, name, minute);
  }
  const others = ["other-001", "other-002", "other-003"];
  for (const [minute, name] of others.entries()) {
    await addIntent(OTHER, name, minute);
  }
  // Used intents keep the question too, so they are the person's data.
  await useIntent(ME, "me-00007", 7);
  await useIntent(ME, "me-01100", 1100);
  await useIntent(OTHER, "other-002", 1);
  useConfiguredStore();

  const mine = await listCouncilIntentsForExport(ME, { env: LOCAL });
  assert.deepEqual(
    mine.map((intent) => intent.id),
    names.map((name) => `council-${name}`).reverse(),
  );
  assert.deepEqual(
    mine
      .filter((intent) => intent.status === "selected")
      .map((intent) => intent.id),
    ["council-me-01100", "council-me-00007"],
  );
  assert.ok(mine.every((intent) => intent.sessionId === "session-me"));

  assert.equal(await clearCouncilIntents(ME, { env: LOCAL }), 1203);
  assert.deepEqual(await listCouncilIntentsForExport(ME, { env: LOCAL }), []);
  // The other person's intents, used or not, are all still there.
  assert.deepEqual(
    (await listCouncilIntentsForExport(OTHER, { env: LOCAL })).map((intent) => [
      intent.id,
      intent.status,
    ]),
    [
      ["council-other-003", "proposed"],
      ["council-other-002", "selected"],
      ["council-other-001", "proposed"],
    ],
  );
  assert.deepEqual((await everyIntent()).map(({ id }) => id).sort(), [
    "council-other-001",
    "council-other-002",
    "council-other-003",
  ]);
  assert.equal(await clearCouncilIntents(ME, { env: LOCAL }), 0);
});

test("council: the download shows the whole stored intent, without the owner key", async () => {
  createIntoLocalStore();
  const question = "Как да подредя седмицата?".padEnd(6000, ".");
  const intent = await createCouncilIntent(
    {
      ownerId: ME,
      sessionId: "session-1",
      question,
      recommendation: "Започни с най-важното.",
      rationale: "Така денят е по-спокоен.",
      nextSteps: ["Запиши трите задачи.", "Сложи час за всяка."],
    },
    {
      env: FIRESTORE,
      createId: () => "week-plan-1",
      now: () => "2026-12-01T10:00:00.000Z",
    },
  );
  await consumeCouncilIntent(
    { ownerId: ME, sessionId: "session-1", intentId: intent.id },
    { env: FIRESTORE, now: () => "2026-12-01T10:05:00.000Z" },
  );
  useConfiguredStore();

  assert.deepEqual(await listCouncilIntentsForExport(ME, { env: LOCAL }), [
    {
      id: "council-week-plan-1",
      question,
      recommendation: "Започни с най-важното.",
      rationale: "Така денят е по-спокоен.",
      nextSteps: ["Запиши трите задачи.", "Сложи час за всяка."],
      status: "selected",
      createdAt: "2026-12-01T10:00:00.000Z",
      expiresAt: "2026-12-01T10:30:00.000Z",
      sessionId: "session-1",
      selectedAt: "2026-12-01T10:05:00.000Z",
    },
  ]);
});

test("council: without a person both calls refuse and nothing is deleted", async () => {
  createIntoLocalStore();
  await addIntent(OTHER, "other-001", 0);
  useConfiguredStore();

  for (const ownerId of [undefined, null, "", "   "]) {
    for (const call of [clearCouncilIntents, listCouncilIntentsForExport]) {
      await assert.rejects(
        () => call(ownerId, { env: LOCAL }),
        (error) =>
          error instanceof CouncilIntentError &&
          error.code === "COUNCIL_INTENT_INVALID" &&
          error.status === 400,
      );
    }
  }
  assert.equal((await everyIntent()).length, 1);
});

// A person who signed in with an email: tokens are kept under the email.
const ME_SIGNED_IN = {
  id: "person-one",
  email: "person.one@example.com",
  memoryOwnerId: ME,
};
const OTHER_SIGNED_IN = {
  id: "person-two",
  email: "person.two@example.com",
  memoryOwnerId: OTHER,
};

// The service over a store, recording the device token of every push sent.
function pushService(store, sent = []) {
  return new PushNotificationService({
    store,
    fetchImpl: async (_url, init) => {
      sent.push(JSON.parse(init.body).message.token);
      return { ok: true };
    },
    getToken: async () => "fake-google-token",
  });
}

// The token lists left in the store, whoever owns them.
async function everyTokenList(store) {
  const rows = await store.query(PUSH, {
    filters: [{ field: "updatedAt", op: "GREATER_THAN_OR_EQUAL", value: "" }],
    limit: 1000,
  });
  return rows.map(({ data }) => data.tokens);
}

test("push: clear removes the person's tokens and leaves other people's", async () => {
  const store = createLocalDocumentStore();
  let readable = true;
  const sent = [];
  // The same store, whose reads can fail as when Firestore does not answer.
  const service = pushService(
    {
      ...store,
      get: (...args) =>
        readable
          ? store.get(...args)
          : Promise.reject(new Error("Firestore не отговори.")),
    },
    sent,
  );
  await service.registerToken(ME_SIGNED_IN, "token-me-phone");
  await service.registerToken(ME_SIGNED_IN, "token-me-laptop");
  await service.registerToken(OTHER_SIGNED_IN, "token-other");

  assert.equal(await service.clear(ME_SIGNED_IN), true);

  assert.deepEqual(await everyTokenList(store), [["token-other"]]);
  const notifyBoth = async () => [
    await service.notifyUser(ME_SIGNED_IN.email, { title: "Здравей" }),
    await service.notifyUser(OTHER_SIGNED_IN.email, { title: "Здравей" }),
  ];
  assert.deepEqual(await notifyBoth(), [{ sent: 0 }, { sent: 1 }]);
  // When the store cannot be read, this server's memory stands in, and it
  // no longer holds the person's tokens either.
  readable = false;
  assert.deepEqual(await notifyBoth(), [{ sent: 0 }, { sent: 1 }]);
  assert.deepEqual(sent, ["token-other", "token-other"]);
});

test("push: after clear on one server, another server's memory copy is not used", async () => {
  const store = createLocalDocumentStore();
  const sent = [];
  const first = pushService(store, sent);
  const second = pushService(store, sent);
  await first.registerToken(ME_SIGNED_IN, "token-me-phone");

  await second.clear(ME_SIGNED_IN);

  assert.deepEqual(
    await first.notifyUser(ME_SIGNED_IN.email, { title: "Здравей" }),
    { sent: 0 },
  );
  assert.deepEqual(sent, []);
  // A token registered later starts a new list without the deleted one.
  await first.registerToken(ME_SIGNED_IN, "token-me-new");
  assert.deepEqual(await everyTokenList(store), [["token-me-new"]]);
});

test("push: clear uses the key registerToken used, and does nothing without a person", async () => {
  const store = createLocalDocumentStore();
  const service = pushService(store);
  // No email: the tokens are kept under the profile id.
  const noEmail = {
    id: "person-three",
    email: "",
    memoryOwnerId: "github:person-three",
  };
  await service.registerToken(noEmail, "token-three");
  await service.registerToken(ME_SIGNED_IN, "token-me");
  await service.registerToken(OTHER_SIGNED_IN, "token-other");

  assert.equal(await service.clear({}), false);
  assert.equal(await service.clear(""), false);
  assert.equal(await service.clear(undefined), false);
  assert.equal((await everyTokenList(store)).length, 3);

  assert.equal(await service.clear(noEmail), true);
  // A plain string is the key itself: here the email.
  assert.equal(await service.clear(ME_SIGNED_IN.email), true);
  assert.deepEqual(await everyTokenList(store), [["token-other"]]);
});

test("push: a failed delete is reported, not hidden", async () => {
  const service = pushService({
    get: async () => null,
    commitOperations: async () => {
      throw new Error("Firestore не отговори.");
    },
  });
  await assert.rejects(
    () => service.clear(ME_SIGNED_IN),
    /Firestore не отговори/,
  );
});
