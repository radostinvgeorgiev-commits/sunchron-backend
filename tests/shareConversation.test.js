import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import express from "express";

import {
  createShareService,
  isShareToken,
  snapshotMessages,
  SHARE_COLLECTION,
} from "../src/services/shareService.js";
import { createShareRouter, createSharedReadRouter } from "../src/routes/shareRouter.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";

// Keeps the document store's limits: a query needs a filter and returns at
// most 1000 documents, a commit takes at most 500 writes.
function memoryStore() {
  const docs = new Map();
  return {
    docs,
    async get(collection, id) {
      const data = docs.get(`${collection}/${id}`);
      return data ? { data: structuredClone(data) } : null;
    },
    async query(collection, { filters = [], limit = 200 } = {}) {
      assert.ok(filters.length > 0, "a query needs a filter");
      return [...docs]
        .filter(([path, data]) =>
          path.startsWith(`${collection}/`) && filters.every(({ field, value }) => data[field] === value),
        )
        .slice(0, Math.min(Math.max(Number(limit) || 1, 1), 1000))
        .map(([path, data]) => ({ id: path.slice(collection.length + 1), data: structuredClone(data) }));
    },
    async commitOperations(operations) {
      assert.ok(operations.length <= 500, "a commit takes at most 500 writes");
      for (const op of operations) {
        const key = `${op.collection}/${op.id}`;
        if (op.type === "delete") docs.delete(key);
        else docs.set(key, structuredClone(op.data));
      }
    },
  };
}

// Holds the first `count` writes until all of them have arrived, as when
// overlapping requests (a fast double click) all read before any writes.
function overlapping(store, count) {
  const held = [];
  return {
    ...store,
    commitOperations(operations) {
      if (held.length >= count) return store.commitOperations(operations);
      return new Promise((resolve, reject) => {
        held.push(() => store.commitOperations(operations).then(resolve, reject));
        if (held.length === count) held.forEach((write) => write());
      });
    },
  };
}

// The local store, with a step that runs just before each write of „Спри“
// (a write that only deletes), as when another tab makes a new link right
// after „Спри“ has looked.
function beforeStopWrites(step) {
  const local = createLocalDocumentStore();
  return {
    ...local,
    async commitOperations(operations) {
      if (operations.every((operation) => operation.type === "delete")) await step();
      return local.commitOperations(operations);
    },
  };
}

const conversations = {
  "alice:s1": [
    { role: "user", content: "Как да сготвя боб?", ownerId: "alice", sessionId: "s1" },
    { role: "assistant", content: "Накисни го от вечерта.", ownerId: "alice" },
    { role: "system", content: "скрито" },
  ],
};
let counter = 0;
const tokens = () => `${String(++counter).padStart(6, "0")}${"a".repeat(26)}`;

function service(store = memoryStore()) {
  return createShareService({
    store,
    listMessages: async (sessionId, ownerId) => conversations[`${ownerId}:${sessionId}`] || [],
    newToken: tokens,
    now: () => Date.parse("2026-11-26T00:00:00Z"),
  });
}

test("a link holds a copy of only user and assistant text", async () => {
  const store = memoryStore();
  const shares = service(store);
  const created = await shares.create({ ownerId: "alice", sessionId: "s1" });
  assert.ok(isShareToken(created.token));
  const shared = await shares.read(created.token);
  assert.equal(shared.title, "Как да сготвя боб?");
  assert.deepEqual(shared.messages, [
    { role: "user", content: "Как да сготвя боб?" },
    { role: "assistant", content: "Накисни го от вечерта." },
  ]);
  assert.doesNotMatch(JSON.stringify([...store.docs.values()]), /ownerId|alice|скрито/u);
});

test("deleting the account stops every link of that person and no one else's", async (t) => {
  conversations["alice:s2"] = [{ role: "user", content: "Втори разговор" }];
  conversations["bob:s1"] = [{ role: "user", content: "Разговор на Боб" }];
  t.after(() => {
    delete conversations["alice:s2"];
    delete conversations["bob:s1"];
  });
  const store = memoryStore();
  const shares = service(store);
  const first = await shares.create({ ownerId: "alice", sessionId: "s1" });
  const second = await shares.create({ ownerId: "alice", sessionId: "s2" });
  const bobs = await shares.create({ ownerId: "bob", sessionId: "s1" });

  const result = await shares.removeAll({
    ownerId: "alice",
    sessionIds: ["s1", "s2", "s3", "s1", "", null, "x".repeat(201)],
  });

  assert.deepEqual(result, { removed: 2 });
  assert.equal(await shares.read(first.token), null);
  assert.equal(await shares.read(second.token), null);
  assert.deepEqual(await shares.status({ ownerId: "alice", sessionId: "s1" }), { shared: false });
  assert.ok(await shares.read(bobs.token));
  assert.deepEqual(await shares.status({ ownerId: "bob", sessionId: "s1" }), {
    shared: true,
    token: bobs.token,
  });
  assert.equal(store.docs.size, 2);
  assert.deepEqual(await shares.removeAll({ ownerId: "alice", sessionIds: [] }), { removed: 0 });
});

test("a new link replaces the old one and stopping removes the copy", async () => {
  const store = memoryStore();
  const shares = service(store);
  const first = await shares.create({ ownerId: "alice", sessionId: "s1" });
  const second = await shares.create({ ownerId: "alice", sessionId: "s1" });
  assert.equal(await shares.read(first.token), null);
  assert.ok(await shares.read(second.token));
  assert.deepEqual(await shares.status({ ownerId: "alice", sessionId: "s1" }), {
    shared: true,
    token: second.token,
  });
  await shares.remove({ ownerId: "alice", sessionId: "s1" });
  assert.equal(await shares.read(second.token), null);
  assert.equal([...store.docs.keys()].filter((key) => key.startsWith(SHARE_COLLECTION)).length, 0);
});

for (const [after, stop] of [
  ["„Спри“", (shares) => shares.remove({ ownerId: "alice", sessionId: "s1" })],
  ["deleting the account", (shares) => shares.removeAll({ ownerId: "alice", sessionIds: ["s1"] })],
]) {
  test(`two overlapping „Създай линк“ requests leave no copy after ${after}`, async (t) => {
    conversations["bob:s1"] = [{ role: "user", content: "Разговор на Боб" }];
    t.after(() => delete conversations["bob:s1"]);
    const store = memoryStore();
    const shares = service(overlapping(store, 3));
    // Alice's two requests both read before either writes; Bob shares his
    // own conversation with the same id at the same moment.
    const [first, second, bobs] = await Promise.all([
      shares.create({ ownerId: "alice", sessionId: "s1" }),
      shares.create({ ownerId: "alice", sessionId: "s1" }),
      shares.create({ ownerId: "bob", sessionId: "s1" }),
    ]);
    assert.ok(await shares.read(first.token));
    assert.ok(await shares.read(second.token));

    await stop(shares);

    assert.equal(await shares.read(first.token), null);
    assert.equal(await shares.read(second.token), null);
    assert.deepEqual(await shares.status({ ownerId: "alice", sessionId: "s1" }), { shared: false });
    assert.ok(await shares.read(bobs.token));
    assert.deepEqual(await shares.status({ ownerId: "bob", sessionId: "s1" }), {
      shared: true,
      token: bobs.token,
    });
    assert.equal(store.docs.size, 2);
  });
}

test("deleting the account removes more copies than one lookup returns", async (t) => {
  conversations["alice:s2"] = [{ role: "user", content: "Втори разговор" }];
  conversations["bob:s1"] = [{ role: "user", content: "Разговор на Боб" }];
  t.after(() => {
    delete conversations["alice:s2"];
    delete conversations["bob:s1"];
  });
  const store = memoryStore();
  const shares = service(overlapping(store, 46));
  const made = await Promise.all([
    ...Array.from({ length: 45 }, () => shares.create({ ownerId: "alice", sessionId: "s1" })),
    shares.create({ ownerId: "bob", sessionId: "s1" }),
  ]);
  const bobs = made.pop();
  made.push(await shares.create({ ownerId: "alice", sessionId: "s2" }));
  for (const { token } of made) assert.ok(await shares.read(token));
  assert.equal(store.docs.size, 46 + 2 + 2);

  assert.deepEqual(await shares.removeAll({ ownerId: "alice", sessionIds: ["s1", "s2"] }), {
    removed: 2,
  });

  for (const { token } of made) assert.equal(await shares.read(token), null);
  assert.ok(await shares.read(bobs.token));
  assert.equal(store.docs.size, 2);
});

test("a new link also replaces a copy left by overlapping requests", async () => {
  const store = memoryStore();
  const shares = service(overlapping(store, 2));
  const earlier = await Promise.all([
    shares.create({ ownerId: "alice", sessionId: "s1" }),
    shares.create({ ownerId: "alice", sessionId: "s1" }),
  ]);
  const latest = await shares.create({ ownerId: "alice", sessionId: "s1" });
  for (const { token } of earlier) assert.equal(await shares.read(token), null);
  assert.ok(await shares.read(latest.token));
  assert.equal(store.docs.size, 2);
});

test("a link made while „Спри“ runs is stopped too", async () => {
  let shares;
  const meanwhile = [];
  const store = beforeStopWrites(async () => {
    if (!meanwhile.length) meanwhile.push(await shares.create({ ownerId: "alice", sessionId: "s1" }));
  });
  shares = service(store);
  const first = await shares.create({ ownerId: "alice", sessionId: "s1" });

  await shares.remove({ ownerId: "alice", sessionId: "s1" });

  assert.equal(meanwhile.length, 1);
  for (const { token } of [first, ...meanwhile]) assert.equal(await shares.read(token), null);
  assert.deepEqual(await shares.status({ ownerId: "alice", sessionId: "s1" }), { shared: false });
});

test("„Спри“ gives up after new links keep coming and hides none of them", async () => {
  let shares;
  const meanwhile = [];
  const store = beforeStopWrites(async () => {
    meanwhile.push(await shares.create({ ownerId: "alice", sessionId: "s1" }));
  });
  shares = service(store);
  const first = await shares.create({ ownerId: "alice", sessionId: "s1" });

  await assert.rejects(shares.remove({ ownerId: "alice", sessionId: "s1" }), {
    upstreamErrorStatus: "FAILED_PRECONDITION",
  });

  // Only the newest link is left, and the dialog shows it, so it can be
  // stopped again.
  assert.equal(meanwhile.length, 4);
  for (const { token } of [first, ...meanwhile.slice(0, -1)]) {
    assert.equal(await shares.read(token), null);
  }
  assert.ok(await shares.read(meanwhile.at(-1).token));
  assert.deepEqual(await shares.status({ ownerId: "alice", sessionId: "s1" }), {
    shared: true,
    token: meanwhile.at(-1).token,
  });
});

test("a link made before copies carried the key still opens and stops", async () => {
  const store = memoryStore();
  const shares = service(store);
  const toOldFormat = (token) => {
    const path = `${SHARE_COLLECTION}/${token}`;
    const { sessionKey, ...old } = store.docs.get(path);
    assert.ok(sessionKey);
    store.docs.set(path, old);
  };
  const old = await shares.create({ ownerId: "alice", sessionId: "s1" });
  toOldFormat(old.token);
  assert.ok(await shares.read(old.token));

  const next = await shares.create({ ownerId: "alice", sessionId: "s1" });
  assert.equal(await shares.read(old.token), null);
  toOldFormat(next.token);
  assert.ok(await shares.read(next.token));

  await shares.remove({ ownerId: "alice", sessionId: "s1" });
  assert.equal(await shares.read(next.token), null);
  assert.equal(store.docs.size, 0);
});

test("someone else's conversation or an empty one cannot be shared", async () => {
  const shares = service();
  await assert.rejects(shares.create({ ownerId: "bob", sessionId: "s1" }), { code: "SHARE_EMPTY" });
  await assert.rejects(shares.create({ ownerId: "alice", sessionId: "" }), { code: "SHARE_SESSION_REQUIRED" });
  assert.deepEqual(await shares.status({ ownerId: "bob", sessionId: "s1" }), { shared: false });
});

test("bad tokens are refused without a lookup and snapshots are capped", async () => {
  const shares = service();
  for (const token of ["", "short", "../../etc", "a".repeat(33), "session-abc"]) {
    assert.equal(await shares.read(token), null);
  }
  const many = Array.from({ length: 300 }, (_, i) => ({ role: "user", content: `m${i}` }));
  assert.equal(snapshotMessages(many).length, 200);
});

test("routes: owner endpoints use the signed-in owner, public read is noindex", async () => {
  const shares = service();
  const app = express();
  app.use(express.json());
  app.use("/api/share", (req, _res, next) => {
    req.owner = { memoryOwnerId: "alice" };
    next();
  }, createShareRouter({ service: shares }));
  app.use("/api/shared", createSharedReadRouter({ service: shares }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const made = await (await fetch(`${base}/api/share`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "s1" }),
    })).json();
    assert.match(made.url, /\/s\/[A-Za-z0-9_-]{32}$/u);
    const token = made.url.split("/s/")[1];
    const read = await fetch(`${base}/api/shared/${token}`);
    assert.equal(read.status, 200);
    assert.equal(read.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.equal((await read.json()).messages.length, 2);
    await fetch(`${base}/api/share/s1`, { method: "DELETE" });
    assert.equal((await fetch(`${base}/api/shared/${token}`)).status, 404);
  } finally {
    server.close();
  }
});

test("server mounts the share routes and the page uses no inline script", () => {
  const server = readFileSync(new URL("../server.js", import.meta.url), "utf8");
  const page = readFileSync(new URL("../public/shared.html", import.meta.url), "utf8");
  assert.match(server, /"\/api\/share",\s*requireOwnerSession/);
  assert.match(server, /app\.get\("\/s\/:token"/);
  assert.doesNotMatch(page, /<script>(?!<\/script>)/);
  assert.match(page, /noindex/);
});
