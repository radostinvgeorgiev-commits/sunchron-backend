import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import express from "express";
import request from "supertest";

import {
  createSearchRouter,
  createTrustCenterRouter,
  createUndoRouter,
  readOwnSources,
} from "../src/routes/trustToolsRouter.js";
import {
  _clearStore,
  recordAction,
} from "../src/services/actionUndoService.js";

// Readers that answer only for the person asked about, like the real stores.
function readersFor(data) {
  const byOwner = (key) => async (ownerId) =>
    structuredClone(data[ownerId]?.[key] || []);
  return {
    listMemories: byOwner("memories"),
    listConversations: byOwner("conversations"),
    listFiles: byOwner("files"),
    listTasks: byOwner("tasks"),
  };
}

const DATA = {
  "owner-a": {
    memories: [
      {
        id: "m1",
        fact: "Обичам кафе без захар",
        updateTime: "2026-12-01T10:00:00Z",
      },
    ],
    conversations: [
      {
        sessionId: "s1",
        title: "Ремонт на банята",
        updatedAt: "2026-12-02T10:00:00Z",
      },
    ],
    files: [
      {
        id: "f1",
        name: "оферта за плочки.txt",
        addedAt: "2026-12-03T10:00:00Z",
      },
    ],
    tasks: [{ id: "t1", title: "Купи плочки", description: "за банята" }],
  },
  "owner-b": {
    memories: [{ id: "m9", fact: "Тайна на друг човек: кафе" }],
  },
};

function appWith(router, owner) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (owner) req.owner = owner;
    next();
  });
  app.use(router);
  return app;
}

const PERSON_A = { id: "user-a", memoryOwnerId: "owner-a", role: "member" };

test("search finds the person's own memories, chats, files and tasks", async () => {
  const app = appWith(
    createSearchRouter({ readers: readersFor(DATA) }),
    PERSON_A,
  );
  const coffee = await request(app).get("/").query({ q: "кафе" });
  assert.equal(coffee.status, 200);
  assert.deepEqual(
    coffee.body.results.map((item) => item.id),
    ["m1"],
  );
  assert.equal(coffee.headers["cache-control"], "no-store");

  const bath = await request(app).get("/").query({ q: "банята" });
  assert.deepEqual(
    new Set(bath.body.results.map((item) => item.sourceType)),
    new Set(["conversation", "task"]),
  );

  const tiles = await request(app).get("/").query({ q: "плочки" });
  assert.deepEqual(
    new Set(tiles.body.results.map((item) => item.id)),
    new Set(["f1", "t1"]),
  );
});

test("search never returns another person's data", async () => {
  const app = appWith(
    createSearchRouter({ readers: readersFor(DATA) }),
    PERSON_A,
  );
  const response = await request(app).get("/").query({ q: "тайна" });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.results, []);
});

test("search asks for a query and refuses an overly long one", async () => {
  const app = appWith(
    createSearchRouter({ readers: readersFor(DATA) }),
    PERSON_A,
  );
  assert.equal((await request(app).get("/")).status, 400);
  assert.equal(
    (
      await request(app)
        .get("/")
        .query({ q: "а".repeat(201) })
    ).status,
    400,
  );
});

test("every route needs a signed-in person", async () => {
  for (const router of [
    createSearchRouter({ readers: readersFor(DATA) }),
    createUndoRouter(),
    createTrustCenterRouter({ readers: readersFor(DATA) }),
  ]) {
    const response = await request(appWith(router, null))
      .get("/")
      .query({ q: "кафе" });
    assert.equal(response.status, 401);
    assert.equal(response.body.code, "AUTH_REQUIRED");
  }
});

test("a part that cannot be read is named and the rest still answers", async () => {
  const readers = {
    ...readersFor(DATA),
    listFiles: async () => {
      throw new Error("store unavailable");
    },
  };
  const { sources, missing } = await readOwnSources("owner-a", readers);
  assert.deepEqual(missing, ["files"]);
  assert.equal(sources.memories.length, 1);
  assert.ok(sources.memories.every((item) => item.ownerId === "owner-a"));
});

test("undo lists only the person's own actions, without their states", async () => {
  _clearStore();
  const own = recordAction("owner-a", {
    actionType: "memory.write",
    label: "Запомни кафе",
    beforeState: { fact: "старо" },
  });
  recordAction("owner-b", { actionType: "memory.write", label: "Чуждо" });
  const app = appWith(createUndoRouter(), PERSON_A);

  const listed = await request(app).get("/");
  assert.equal(listed.status, 200);
  assert.deepEqual(
    listed.body.actions.map((item) => item.id),
    [own.id],
  );
  assert.equal(listed.body.actions[0].beforeState, undefined);

  const undone = await request(app).post(`/${own.id}`);
  assert.equal(undone.status, 200);
  assert.deepEqual(undone.body, {
    undone: true,
    applied: false,
    beforeState: { fact: "старо" },
  });

  assert.equal((await request(app).post(`/${own.id}`)).status, 409);
  _clearStore();
});

test("undo cannot touch another person's action", async () => {
  _clearStore();
  const foreign = recordAction("owner-b", {
    actionType: "memory.write",
    label: "Чуждо",
  });
  const response = await request(appWith(createUndoRouter(), PERSON_A)).post(
    `/${foreign.id}`,
  );
  assert.equal(response.status, 404);
  _clearStore();
});

test("trust center counts the person's data and points to the copy and the deletion", async () => {
  const response = await request(
    appWith(createTrustCenterRouter({ readers: readersFor(DATA) }), PERSON_A),
  ).get("/");
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.counts, {
    memories: 1,
    conversations: 1,
    tasks: 1,
    files: 1,
  });
  assert.deepEqual(response.body.actions, {
    export: "/api/account/export",
    delete: "/api/account/delete",
  });
  assert.equal(
    JSON.stringify(response.body).includes("кафе"),
    false,
    "only counts, not the data",
  );
});

test("trust center offers no copy or deletion of the owner's own profile", async () => {
  const response = await request(
    appWith(createTrustCenterRouter({ readers: readersFor(DATA) }), {
      ...PERSON_A,
      role: "owner",
    }),
  ).get("/");
  assert.deepEqual(response.body.actions, {});
});

test("the three routes sit behind the session check and the private limit", () => {
  const server = readFileSync(new URL("../server.js", import.meta.url), "utf8");
  for (const path of ["/api/search", "/api/undo", "/api/trust-center"]) {
    const start = server.indexOf(`"${path}"`);
    assert.ok(start > 0, `${path} is not mounted`);
    const mount = server.slice(start, server.indexOf(");", start));
    assert.match(mount, /requireOwnerSession,\s*privateApiRateLimiter/u, path);
  }
});
