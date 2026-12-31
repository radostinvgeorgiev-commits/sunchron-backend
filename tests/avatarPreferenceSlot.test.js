import assert from "node:assert/strict";
import test from "node:test";

process.env.NODE_ENV = "test";
const { createFirestoreMemoryStore } = await import("../src/services/firestoreMemoryStore.js");
const { createLocalDocumentStore } = await import("../src/services/localDocumentStore.js");
const {
  archiveProfileMemoryById, clearProfileMemories, deleteProfileMemory, deleteProfileMemoryByFact,
  findCognitiveMemories, listProfileMemories, saveAutomaticAvatarMemory, saveProfileMemory,
  setFirestoreMemoryStoreForTests, updateProfileMemoryById,
} = await import("../src/services/memoryService.js");

const SHORT = "Предпочитам кратки отговори";
const DETAILED = "Предпочитам подробни отговори";
// Vertex looks configured; any embedding request is counted, none is sent.
const vertex = { NODE_ENV: "test", VERTEX_AI_ENABLED: "true", VERTEX_AI_PROJECT_ID: "synthetic-project" };

function setup(t, { readers = 0 } = {}) {
  const documents = createLocalDocumentStore();
  const store = createFirestoreMemoryStore({ documentStore: documents });
  // Holds the first `readers` memory reads until all of them have read.
  let waiting = [];
  let held = readers;
  setFirestoreMemoryStoreForTests(!readers ? store : {
    ...store,
    async listAvatarTopicDocuments(...args) {
      const page = await store.listAvatarTopicDocuments(...args);
      if (held > 0) {
        held -= 1;
        await new Promise((resolve) => {
          waiting.push(resolve);
          if (waiting.length === readers) waiting.forEach((release) => release());
        });
      }
      return page;
    },
  });
  t.after(() => setFirestoreMemoryStoreForTests(null));
  const calls = [];
  const conflicts = [];
  const save = (ownerId, message, extra = {}) => saveAutomaticAvatarMemory({
    ownerId, message, note: "", env: vertex,
    embed: async (input) => { calls.push(input); return [[1, 0]]; },
    onConflict: (conflict) => conflicts.push(conflict),
    ...extra,
  });
  const active = async (ownerId) => (await listProfileMemories({ ownerId, includeAutomatic: true }))
    .map(({ fact }) => fact).filter((fact) => fact.startsWith("Предпочитам")).sort();
  return { documents, save, active, calls, conflicts };
}

test("two chats writing different values of one slot keep only one; the loser is a conflict", async (t) => {
  const { save, active, conflicts, calls } = setup(t, { readers: 2 });
  const results = await Promise.all([
    save("race", "Отговаряй ми кратко."),
    save("race", "Отговаряй ми подробно."),
  ]);
  assert.deepEqual(results.filter(Boolean), [true]);
  assert.equal((await active("race")).length, 1);
  assert.equal(conflicts.length, 1);
  assert.notEqual(conflicts[0].fact, conflicts[0].conflicts[0].fact);
  assert.equal(calls.length, 0);
});

test("two chats writing the same value store it once without a conflict", async (t) => {
  const { save, active, conflicts } = setup(t, { readers: 2 });
  const results = await Promise.all([
    save("same", "Отговаряй ми кратко."),
    save("same", "Предпочитам кратки отговори."),
  ]);
  assert.deepEqual(results.filter(Boolean), [true]);
  assert.deepEqual(await active("same"), [SHORT]);
  assert.equal(conflicts.length, 0);
});

test("the slot is per person and per project, and older records count", async (t) => {
  const { save, active, conflicts } = setup(t);
  assert.equal(await save("one", "Отговаряй ми кратко."), true);
  assert.equal(await save("identity-platform:two", "Отговаряй ми подробно."), true);
  assert.equal(await save("projects", "Отговаряй ми кратко.", { projectId: "alpha" }), true);
  assert.equal(await save("projects", "Отговаряй ми подробно.", { projectId: "beta" }), true);
  assert.equal(conflicts.length, 0);
  assert.equal(await save("projects", "Отговаряй ми подробно.", { projectId: "alpha" }), false);
  assert.equal(conflicts.length, 1);
  // A record written before slots existed, without any marker.
  await saveProfileMemory(SHORT, "confirmed", "personal", "legacy", { env: { NODE_ENV: "test" } });
  assert.equal(await save("legacy", "Отговаряй ми подробно."), false);
  assert.equal(conflicts.length, 2);
  assert.deepEqual(await active("legacy"), [SHORT]);
});

test("delete, archive, correction and approval free the slot", async (t) => {
  const { save, active, documents } = setup(t);
  const only = async (ownerId) => (await listProfileMemories({ ownerId, includeAutomatic: true }))
    .find(({ fact }) => fact.startsWith("Предпочитам"));
  const env = { NODE_ENV: "test" };
  for (const [owner, release] of [
    ["deleted", async (item) => deleteProfileMemory(item.id, "deleted")],
    ["by-fact", async () => deleteProfileMemoryByFact(SHORT, "personal", "by-fact")],
    ["archived", async (item) => archiveProfileMemoryById(item.id, "archived", { reason: "test" })],
  ]) {
    assert.equal(await save(owner, "Отговаряй ми кратко."), true);
    assert.ok(await release(await only(owner)), owner);
    assert.equal(await save(owner, "Отговаряй ми подробно."), true, owner);
    assert.deepEqual(await active(owner), [DETAILED]);
  }
  // A correction in the panel, then the old value again.
  assert.equal(await save("edited", "Отговаряй ми кратко."), true);
  await updateProfileMemoryById((await only("edited")).id, DETAILED, "personal", "edited", { env });
  assert.equal(await save("edited", "Отговаряй ми кратко."), false);
  assert.equal(await deleteProfileMemory((await only("edited")).id, "edited"), true);
  assert.equal(await save("edited", "Отговаряй ми кратко."), true);
  // An approved replacement supersedes the automatic record.
  assert.equal(await save("approved", "Отговаряй ми кратко."), true);
  const previous = await only("approved");
  await saveProfileMemory(DETAILED, "inbox-approved:novarium", "personal", "approved",
    { env, supersedeIds: [previous.id] });
  assert.deepEqual(await active("approved"), [DETAILED]);
  await clearProfileMemories("", "approved");
  assert.equal(await save("approved", "Отговаряй ми кратко."), true);
  // Clearing everything leaves no marker behind and counts only memories.
  assert.equal(await clearProfileMemories("", "deleted"), 1);
  assert.deepEqual(await documents.queryEqual("synchron-profile-memory-v1", "ownerId", "deleted", 10), []);
});

test("a fixed preference needs no embedding to be stored, checked or recalled", async (t) => {
  const { save, calls, conflicts } = setup(t);
  assert.equal(await save("quiet", "Отговаряй ми кратко."), true);
  assert.equal(await save("quiet", "Отговаряй ми подробно."), false);
  assert.equal(conflicts.length, 1);
  const found = await findCognitiveMemories("quiet", "Какви отговори предпочитам?",
    { env: vertex, embed: async (input) => { calls.push(input); return [[1, 0]]; } });
  assert.match(JSON.stringify(found), /кратки отговори/u);
  assert.equal(calls.length, 0);
  // The model's validated note keeps its indexing as before.
  const note = "Предпочитам кратки отговори.";
  assert.equal(await save("noted", note, { note }), true);
  assert.equal(calls.length, 1);
});
