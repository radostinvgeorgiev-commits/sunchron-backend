import assert from "node:assert/strict";
import test from "node:test";

import { createFirestoreOAuthSessionStore } from "../src/services/firestoreOAuthSessionStore.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import {
  createSession,
  disconnectGoogleAccount,
  encryptGoogleSession,
  linkSaveSession,
  resetGoogleSessionsForTests,
  setFirestoreGoogleSessionStoreForTests,
} from "../src/services/googleDriveService.js";

// Every reconnect stores a new Google connection and keeps the old one, so a
// person's oldest connections can be behind the newest 1000, the most one
// read of the store returns. "Прекъсни връзката" and account deletion must
// still find and delete each one. These tests never reach Google: they record
// which tokens would be revoked.
const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const passThroughFetch = globalThis.fetch;
const revokedTokens = [];
globalThis.fetch = async (url, init) => {
  if (String(url) !== GOOGLE_REVOKE_URL) return passThroughFetch(url, init);
  revokedTokens.push(new URLSearchParams(String(init?.body || "")).get("token"));
  return new Response("{}", { status: 200 });
};

const FIRESTORE_ENV = {
  GOOGLE_CLOUD_PROJECT: "handy-boulevard-479120-q9",
  FIRESTORE_DATABASE_ID: "(default)",
  PERSISTENCE_BACKEND: "firestore",
  GOOGLE_SESSION_ENCRYPTION_KEY: "test-google-session-key",
};
const MAIN =
  "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/contacts";
const SAVE =
  "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/drive.file";
// Older than any connection stored while the test runs.
const LONG_AGO = "2000-01-01T00:00:00.000Z";

const ana = { memoryOwnerId: "member:ana", role: "member" };
process.env.GOOGLE_CLIENT_ID ||= "test-google-client";
const idToken = (sub) =>
  ["h", Buffer.from(JSON.stringify({ sub, aud:process.env.GOOGLE_CLIENT_ID, iss:"accounts.google.com" })).toString("base64url"), "s"].join(".");
// A connection as Google gives it; without `sub` its Google account is unknown.
const tokens = (name, sub, scope = MAIN) => ({
  access_token: name,
  refresh_token: `${name}-refresh`,
  expires_in: 3600,
  scope,
  ...(sub ? { id_token: idToken(sub) } : {}),
});

// Runs `callback` with Google connections stored as in production: encrypted
// documents in the session store, here over the in-process document store.
async function withStoredConnections(callback, documentStore = createLocalDocumentStore()) {
  const saved = Object.fromEntries(Object.keys(FIRESTORE_ENV).map((key) => [key, process.env[key]]));
  Object.assign(process.env, FIRESTORE_ENV);
  const sessionStore = createFirestoreOAuthSessionStore({
    provider: "google",
    env: FIRESTORE_ENV,
    documentStore,
  });
  resetGoogleSessionsForTests();
  setFirestoreGoogleSessionStoreForTests(sessionStore);
  revokedTokens.length = 0;
  try {
    return await callback(sessionStore);
  } finally {
    resetGoogleSessionsForTests();
    revokedTokens.length = 0;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// Another server instance: nothing in memory, only what is stored.
function otherInstance(sessionStore) {
  resetGoogleSessionsForTests();
  setFirestoreGoogleSessionStoreForTests(sessionStore);
}

// A connection stored long ago, behind every newer one.
async function makeOld(sessionStore, id) {
  await sessionStore.set(id, { ...(await sessionStore.get(id)), updatedAt: LONG_AGO });
}

// 1000 other people, each with their own Google account, all newer than the
// old connections.
async function storeOtherPeople(count = 1000) {
  const ids = [];
  for (let index = 0; index < count; index += 1) {
    const person = { memoryOwnerId: `member:other-${index}`, role: "member" };
    ids.push(await createSession(tokens(`other-${index}`, `google-other-${index}`), person));
  }
  return ids;
}

// Stored with a key this server no longer has, so it names no person.
function unreadablePayload() {
  const key = process.env.GOOGLE_SESSION_ENCRYPTION_KEY;
  process.env.GOOGLE_SESSION_ENCRYPTION_KEY = "an-older-key";
  try {
    return { ...encryptGoogleSession({ access_token: "lost" }), updatedAt: LONG_AGO };
  } finally {
    process.env.GOOGLE_SESSION_ENCRYPTION_KEY = key;
  }
}

async function newestIds(sessionStore) {
  return new Set((await sessionStore.listLatest(1000)).map(({ id }) => id));
}

async function stored(sessionStore, ids) {
  const found = await Promise.all(ids.map((id) => sessionStore.get(id)));
  return ids.filter((_id, index) => found[index]);
}

for (const [label, withBrowser] of [
  ["„Прекъсни връзката“", true],
  ["account deletion", false],
]) {
  test(`${label} deletes the person's connections behind the newest 1000, and nobody else's`, async () => {
    await withStoredConnections(async (sessionStore) => {
      const oldMain = await createSession(tokens("ana-old", "google-ana"), ana);
      const oldSave = await createSession(tokens("ana-old-save", "google-ana", SAVE), ana, {
        saveOnly: true,
      });
      assert.equal(await linkSaveSession(oldMain, oldSave), true);
      await makeOld(sessionStore, oldMain);
      await makeOld(sessionStore, oldSave);
      await sessionStore.set("unreadable", unreadablePayload());
      const others = await storeOtherPeople();
      const current = await createSession(tokens("ana-new", "google-ana"), ana);
      // One read of the store gives the newest 1000: the old ones are not there.
      const newest = await newestIds(sessionStore);
      assert.equal(newest.has(oldMain) || newest.has(oldSave), false);
      assert.equal(newest.has(current), true);
      otherInstance(sessionStore);

      await disconnectGoogleAccount(withBrowser ? current : null, ana);

      assert.deepEqual(await stored(sessionStore, [oldMain, oldSave, current]), []);
      assert.deepEqual(await stored(sessionStore, others), others);
      // A session that cannot be decrypted names no person, so it stays.
      assert.deepEqual(await stored(sessionStore, ["unreadable"]), ["unreadable"]);
      // Every connection was seen and nobody else uses google-ana: each of
      // the person's tokens is revoked at Google, and nobody else's.
      assert.deepEqual(revokedTokens.sort(), [
        "ana-new-refresh",
        "ana-old-refresh",
        "ana-old-save-refresh",
      ]);
    });
  });
}

test("a Google account used by another profile far down the list is only forgotten, never revoked", async () => {
  const secondProfile = { memoryOwnerId: "member:ana-2", role: "member" };
  const elsewhereCases = [
    // The person's second NovariumAI profile, on the same Google account.
    ["the same Google account", tokens("second-profile", "google-ana")],
    // From before the Google account was kept: it could be any account.
    ["an unknown Google account", tokens("legacy", null)],
  ];
  for (const [label, theirTokens] of elsewhereCases) {
    await withStoredConnections(async (sessionStore) => {
      const theirs = await createSession(theirTokens, secondProfile);
      await makeOld(sessionStore, theirs);
      await storeOtherPeople();
      const current = await createSession(tokens("ana", "google-ana"), ana);
      assert.equal((await newestIds(sessionStore)).has(theirs), false, label);
      otherInstance(sessionStore);

      await disconnectGoogleAccount(current, ana);

      assert.deepEqual(revokedTokens, [], label);
      assert.deepEqual(await stored(sessionStore, [current, theirs]), [theirs], label);
    });
  }
});

test("when a later page cannot be read, the disconnect fails and nothing is revoked or deleted", async () => {
  const documents = createLocalDocumentStore();
  // The first page reads; every next one fails, as an unreachable Firestore.
  const failingLaterPages = {
    ...documents,
    async query(collection, options = {}) {
      if (options.startAfterId) {
        throw Object.assign(new Error("unavailable"), { code: "FIRESTORE_UNAVAILABLE", status: 503 });
      }
      return documents.query(collection, options);
    },
  };
  await withStoredConnections(async (sessionStore) => {
    const old = await createSession(tokens("ana-old", "google-ana"), ana);
    await makeOld(sessionStore, old);
    await storeOtherPeople();
    const current = await createSession(tokens("ana-new", "google-ana"), ana);
    otherInstance(sessionStore);

    await assert.rejects(
      disconnectGoogleAccount(current, ana),
      (error) => error.code === "FIRESTORE_UNAVAILABLE",
    );
    assert.deepEqual(revokedTokens, []);
    // Both stay, so „Прекъсни връзката“ (or the deletion) can run again.
    assert.deepEqual(await stored(sessionStore, [old, current]), [old, current]);
  }, failingLaterPages);
});

test("the session store reads every stored session of its provider, page by page in id order", async () => {
  const documents = createLocalDocumentStore();
  const queries = [];
  const recording = {
    ...documents,
    async query(collection, options = {}) {
      queries.push(options);
      return documents.query(collection, options);
    },
  };
  // GitHub sessions kept in the same collection are not Google's.
  const env = { ...FIRESTORE_ENV, FIRESTORE_GITHUB_SESSION_COLLECTION: "synchron-google-sessions-v1" };
  const sessionStore = (provider, documentStore) =>
    createFirestoreOAuthSessionStore({ provider, env, documentStore });
  const google = sessionStore("google", recording);
  const github = sessionStore("github", recording);
  const ids = Array.from({ length: 1001 }, (_, index) => `session-${String(index).padStart(4, "0")}`);
  for (const id of ids) await google.set(id, { data: "encrypted", updatedAt: LONG_AGO });
  await github.set("github-session", { data: "encrypted", updatedAt: LONG_AGO });

  const seen = [];
  await google.forEachSession(({ id, payload }) => {
    assert.equal(payload.data, "encrypted");
    seen.push(id);
  });
  assert.deepEqual(seen, ids);
  // An equality on the provider ordered by id: no composite index needed.
  assert.deepEqual(
    queries.map(({ startAfterId }) => startAfterId),
    [undefined, "session-0999"],
  );
  for (const options of queries) {
    assert.deepEqual(options.filters, [{ field: "firestoreProvider", value: "google" }]);
    assert.deepEqual(options.orderBy, { field: "__name__", direction: "ASCENDING" });
    assert.equal(options.limit, 1000);
  }

  // A store whose pages never move on is an error, not an endless read.
  const stuck = {
    ...documents,
    query: (collection, { startAfterId: _ignored, ...options } = {}) =>
      documents.query(collection, options),
  };
  const stuckGoogle = sessionStore("google", stuck);
  await assert.rejects(
    stuckGoogle.forEachSession(() => {}),
    (error) => error.code === "OAUTH_SESSION_STORAGE_UNAVAILABLE",
  );
});
