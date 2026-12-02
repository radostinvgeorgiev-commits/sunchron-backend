import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";

import { createFirestoreMemoryStore } from "../src/services/firestoreMemoryStore.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import {
  archiveProfileMemoryById,
  clearProfileMemories,
  deleteProfileMemory,
  deleteProfileMemoryByFact,
  listProfileMemories,
  profileMemoryDocumentId,
  saveProfileMemory,
  setFirestoreMemoryStoreForTests,
  updateProfileMemoryById,
} from "../src/services/memoryService.js";
import { exportAccountData } from "../src/services/accountDataService.js";

let documents;
let memoryStore;

beforeEach(() => {
  documents = createLocalDocumentStore();
  memoryStore = createFirestoreMemoryStore({ documentStore: documents });
  setFirestoreMemoryStoreForTests(memoryStore);
});

afterEach(() => setFirestoreMemoryStoreForTests(null));

test("profile commits carry create-only and update-time preconditions", async () => {
  let operations;
  const store = createFirestoreMemoryStore({
    documentStore: {
      commitOperations: async (writes) => {
        operations = writes;
        return { writeResults: writes.map(() => ({})) };
      },
    },
  });
  await store.commitProfileDocument({
    id: "destination",
    data: { fact: "new" },
    createOnly: true,
    versions: [
      {
        id: "predecessor",
        data: { fact: "old" },
        updateTime: "2026-12-02T10:00:00.000Z",
      },
      {
        id: "history-copy",
        data: { fact: "older" },
        createOnly: true,
      },
    ],
  });

  assert.equal(operations[0].updateTime, "2026-12-02T10:00:00.000Z");
  assert.equal(operations[1].createOnly, true);
  assert.equal(operations[2].createOnly, true);
});

test("project keys retain their suffix through hydration, replacement and deletion", async () => {
  const ownerId = "project-integrity-owner";
  const first = await saveProfileMemory(
    "Текущата цел на проекта е release A",
    "explicit-chat-command",
    "project",
    ownerId,
    { projectId: "project-a" },
  );
  const replacement = await saveProfileMemory(
    "Текущата цел на проекта е release A2",
    "explicit-chat-command",
    "project",
    ownerId,
    { projectId: "project-a" },
  );
  const other = await saveProfileMemory(
    "Текущата цел на проекта е release B",
    "explicit-chat-command",
    "project",
    ownerId,
    { projectId: "project-b" },
  );

  assert.equal(replacement.id, first.id);
  assert.equal(replacement.supersededCount, 1);
  const active = await listProfileMemories({
    ownerId,
    scope: "project",
  });

  assert.deepEqual(
    new Set(active.map(({ projectId }) => projectId)),
    new Set(["project-a", "project-b"]),
  );
  const history = await listProfileMemories({
    ownerId,
    scope: "project",
    includeHistory: true,
  });
  assert.equal(
    history.filter(({ projectId }) => projectId === "project-a").length,
    2,
  );
  assert.equal(history.some(({ id }) => id === other.id), true);

  assert.equal(
    await deleteProfileMemoryByFact(
      replacement.fact,
      "project",
      ownerId,
      { projectId: "project-a" },
    ),
    2,
  );
  assert.deepEqual(
    (await listProfileMemories({
      ownerId,
      scope: "project",
      includeHistory: true,
    })).map(({ projectId }) => projectId),
    ["project-b"],
  );
});

test("archiving preserves a history record until explicit deletion", async () => {
  const ownerId = "archive-owner";
  const memory = await saveProfileMemory(
    "Предпочитам проверени източници.",
    "confirmed-memory-api",
    "personal",
    ownerId,
    { sourceRefs: [{ type: "conversation", id: "archive-session" }] },
  );
  const archived = await archiveProfileMemoryById(memory.id, ownerId, {
    reason: "Вече не е актуално.",
  });

  assert.equal(archived.archived, true);
  assert.equal(
    (await listProfileMemories({ ownerId })).some(({ id }) => id === memory.id),
    false,
  );
  const history = await listProfileMemories({
    ownerId,
    includeHistory: true,
  });
  const archivedRecord = history.find(({ id }) => id === archived.id);
  assert.equal(archivedRecord.status, "archived");
  assert.equal(archivedRecord.archiveReason, "Вече не е актуално.");
  assert.equal(await deleteProfileMemory(archived.id, ownerId), true);
  assert.equal(
    (await listProfileMemories({ ownerId, includeHistory: true })).length,
    0,
  );
});

test("clear operations delete only history from the selected scope", async () => {
  const ownerId = "scope-clear-owner";
  await saveProfileMemory(
    "Любимият ми цвят е син",
    "explicit-chat-command",
    "personal",
    ownerId,
  );
  await saveProfileMemory(
    "Любимият ми цвят е зелен",
    "explicit-chat-command",
    "personal",
    ownerId,
  );
  await saveProfileMemory(
    "Текущата цел на проекта е A",
    "explicit-chat-command",
    "project",
    ownerId,
    { projectId: "project-a" },
  );
  await saveProfileMemory(
    "Текущата цел на проекта е B",
    "explicit-chat-command",
    "project",
    ownerId,
    { projectId: "project-a" },
  );

  assert.equal(await clearProfileMemories("personal", ownerId), 2);
  const projectHistory = await listProfileMemories({
    ownerId,
    scope: "project",
    includeHistory: true,
  });
  assert.equal(projectHistory.length, 2);
  assert.ok(projectHistory.some(({ status }) => status === "superseded"));
  assert.equal(
    await listProfileMemories({
      ownerId,
      scope: "personal",
      includeHistory: true,
    }).then((items) => items.length),
    0,
  );
  assert.equal(await clearProfileMemories("project", ownerId), 2);
});

test("deleting an active record follows every superseded predecessor", async () => {
  const ownerId = "chain-owner";
  const collection = "synchron-profile-memory-v1";
  const at = "2026-12-02T10:00:00.000Z";
  await documents.commitOperations([
    {
      type: "set",
      collection,
      id: "old-memory-1",
      data: {
        ownerId,
        fact: "Старо решение едно",
        scope: "personal",
        source: "explicit-chat-command",
        memoryKey: "personal:fact:old-1",
        createdAt: at,
        updatedAt: at,
      },
    },
    {
      type: "set",
      collection,
      id: "old-memory-2",
      data: {
        ownerId,
        fact: "Старо решение две",
        scope: "personal",
        source: "explicit-chat-command",
        memoryKey: "personal:fact:old-2",
        createdAt: at,
        updatedAt: at,
      },
    },
  ]);

  const saved = await saveProfileMemory(
    "Решихме ново обединено решение",
    "inbox-approved:novarium",
    "personal",
    ownerId,
    {
      supersedeIds: ["old-memory-1", "old-memory-2"],
      sourceRefs: [{ type: "conversation", id: "chain-session" }],
    },
  );
  assert.equal(saved.supersededCount, 2);
  assert.equal(saved.supersedesIds.length, 2);
  assert.equal(await deleteProfileMemory(saved.id, ownerId), true);
  assert.equal(
    (
      await listProfileMemories({
        ownerId,
        includeHistory: true,
      })
    ).length,
    0,
  );
});

test("concurrent first writes and moves preserve both losing versions", async () => {
  const ownerId = "cas-owner";
  const competing = await Promise.all([
    saveProfileMemory(
      "Любимият ми цвят е син",
      "explicit-chat-command",
      "personal",
      ownerId,
    ),
    saveProfileMemory(
      "Любимият ми цвят е зелен",
      "explicit-chat-command",
      "personal",
      ownerId,
    ),
  ]);
  assert.equal(new Set(competing.map(({ id }) => id)).size, 1);
  const colors = await listProfileMemories({
    ownerId,
    includeHistory: true,
  });
  assert.equal(colors.length, 2);
  assert.ok(colors.some(({ fact }) => fact.includes("син")));
  assert.ok(colors.some(({ fact }) => fact.includes("зелен")));

  const home = await saveProfileMemory(
    "Живея във Варна",
    "explicit-chat-command",
    "personal",
    ownerId,
  );
  const sourceA = await saveProfileMemory(
    "Работя като дизайнер",
    "explicit-chat-command",
    "personal",
    ownerId,
  );
  const sourceB = await saveProfileMemory(
    "Казвам се Ина",
    "explicit-chat-command",
    "personal",
    ownerId,
  );
  await Promise.all([
    updateProfileMemoryById(
      sourceA.id,
      "Живея в Пловдив",
      "personal",
      ownerId,
    ),
    updateProfileMemoryById(
      sourceB.id,
      "Живея в Бургас",
      "personal",
      ownerId,
    ),
  ]);

  const records = await listProfileMemories({
    ownerId,
    includeHistory: true,
  });
  const facts = records.map(({ fact }) => fact);
  for (const expected of [
    home.fact,
    sourceA.fact,
    sourceB.fact,
    "Живея в Пловдив",
    "Живея в Бургас",
  ]) {
    assert.ok(facts.includes(expected), `missing retained fact: ${expected}`);
  }
  assert.equal(
    records.filter(
      ({ fact, status }) => /Живея/u.test(fact) && status === "active",
    ).length,
    1,
  );
});

test("an archived record at a deterministic active id is relocated, not overwritten", async () => {
  const ownerId = "history-collision-owner";
  const collection = "synchron-profile-memory-v1";
  const id = profileMemoryDocumentId(
    ownerId,
    "personal:preference:favorite-color",
  );
  await documents.set(collection, id, {
    cognitiveHistoryOwnerId: ownerId,
    fact: "Любимият ми цвят е син",
    scope: "personal",
    source: "explicit-chat-command",
    memoryKey: "personal:preference:favorite-color",
    status: "superseded",
    validTo: "2026-12-01T00:00:00.000Z",
  });

  await saveProfileMemory(
    "Любимият ми цвят е зелен",
    "explicit-chat-command",
    "personal",
    ownerId,
  );
  const history = await listProfileMemories({
    ownerId,
    scope: "personal",
    includeHistory: true,
  });
  assert.equal(history.find(({ id: current }) => current === id)?.fact, "Любимият ми цвят е зелен");
  const archived = history.find(({ status }) => status === "superseded");
  assert.notEqual(archived.id, id);
  assert.equal(archived.fact, "Любимият ми цвят е син");
});

test("full account export paginates profile and history without private lookup data", async () => {
  const ownerId = "export-owner";
  const collection = "synchron-profile-memory-v1";
  const writes = [];
  for (let index = 0; index < 252; index += 1) {
    const suffix = String(index).padStart(3, "0");
    writes.push(
      {
        type: "set",
        collection,
        id: `active-${suffix}`,
        data: {
          ownerId,
          fact: `Активен факт ${index}`,
          scope: index % 2 ? "project" : "personal",
          ...(index % 2 ? { projectId: "project-a" } : {}),
          memoryKey: `internal-key-${index}`,
          source: "explicit-chat-command",
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
          embedding: [0.1, 0.2],
          embeddingModel: "text-embedding-004",
          embeddingInputHash: "a".repeat(64),
          supersedesId: `history-${suffix}`,
        },
      },
      {
        type: "set",
        collection,
        id: `history-${suffix}`,
        data: {
          cognitiveHistoryOwnerId: ownerId,
          fact: `Исторически факт ${index}`,
          scope: index % 2 ? "project" : "personal",
          ...(index % 2 ? { projectId: "project-a" } : {}),
          memoryKey: `internal-history-key-${index}`,
          source: "explicit-chat-command",
          status: "superseded",
          supersededBy: `active-${suffix}`,
          validFrom: "2026-11-01T00:00:00.000Z",
          validTo: "2026-12-01T00:00:00.000Z",
        },
      },
    );
  }
  for (let index = 0; index < writes.length; index += 400) {
    await documents.commitOperations(writes.slice(index, index + 400));
  }

  const exported = await exportAccountData(
    {
      id: "member-export",
      memoryOwnerId: ownerId,
      role: "member",
    },
    {
      listMemories: listProfileMemories,
      listMessages: async () => [],
      loadWorkspace: async () => null,
      listSuggestions: async () => [],
      listGrants: async () => [],
      usage: async () => null,
      listProjects: async () => [],
      loadAvatarProfile: async () => ({}),
      now: () => new Date("2026-12-02T12:00:00.000Z"),
    },
  );

  assert.equal(exported.memories.length, 504);
  const serialized = JSON.stringify(exported.memories);
  assert.doesNotMatch(serialized, /ownerId|memoryKey|embeddingInputHash|"embedding":/u);
  const first = exported.memories.find(({ id }) => id === "active-000");
  assert.equal(first.hasEmbedding, true);
  assert.equal(first.supersedesId, "history-000");
  const project = exported.memories.find(({ id }) => id === "history-001");
  assert.equal(project.projectId, "project-a");
  assert.equal(project.status, "superseded");
  assert.equal(project.validTo, "2026-12-01T00:00:00.000Z");
});
