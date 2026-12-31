import assert from "node:assert/strict";
import test from "node:test";

process.env.NODE_ENV = "test";
const { createFirestoreMemoryStore } = await import("../src/services/firestoreMemoryStore.js");
const { createLocalDocumentStore } = await import("../src/services/localDocumentStore.js");
const {
  archiveProfileMemoryById, clearProfileMemories, deleteProfileMemory, deleteProfileMemoryByFact,
  findCognitiveMemories, listLibrarianMemorySample, listProfileMemories, saveAutomaticAvatarMemory,
  saveProfileMemory,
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

// Lets the automatic writer read the empty slot, runs `between`, then lets it go on.
async function interleave(documents, between) {
  const store = createFirestoreMemoryStore({ documentStore: documents });
  let release;
  let reached;
  const read = new Promise((resolve) => { reached = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  let hold = true;
  setFirestoreMemoryStoreForTests({
    ...store,
    async listAvatarTopicDocuments(...args) {
      const page = await store.listAvatarTopicDocuments(...args);
      if (hold) { hold = false; reached(); await gate; }
      return page;
    },
  });
  return async (start) => {
    const automatic = start();
    await read;
    await between();
    release();
    return automatic;
  };
}

const env = { NODE_ENV: "test" };
const write = (ownerId, fact, extra = {}) =>
  saveProfileMemory(fact, "confirmed", "personal", ownerId, { env, ...extra });

test("an explicit write during an automatic one leaves one value: the explicit one", async (t) => {
  for (const projectId of ["", "alpha"]) {
    const { documents, save, active, conflicts } = setup(t);
    const owner = `between-${projectId || "global"}`;
    const run = await interleave(documents, () => write(owner, DETAILED, { projectId }));
    assert.equal(await run(() => save(owner, "Отговаряй ми кратко.", { projectId })), false);
    assert.deepEqual(await active(owner), [DETAILED]);
    assert.equal(conflicts.length, 1);
  }
});

test("an edit during an automatic write leaves one value: the edited one", async (t) => {
  const { documents, save, active } = setup(t);
  const other = await write("edit-between", "Обичам зелен чай сутрин");
  const run = await interleave(documents, () =>
    updateProfileMemoryById(other.id, DETAILED, "personal", "edit-between", { env }));
  assert.equal(await run(() => save("edit-between", "Отговаряй ми кратко.")), false);
  assert.deepEqual(await active("edit-between"), [DETAILED]);
});

test("an automatic value returns after every replacement and keeps its history", async (t) => {
  for (const projectId of ["", "alpha"]) {
    const { documents, save, active } = setup(t);
    const owner = `restore-${projectId || "global"}`;
    // Archived history carries cognitiveHistoryOwnerId instead of ownerId.
    const rows = () => documents.queryEqual("synchron-profile-memory-v1", "cognitiveHistoryOwnerId", owner, 100);
    const restore = () => save(owner, "Отговаряй ми кратко.", { projectId });
    const replace = async () => {
      // An archive's history id is unique per millisecond.
      await new Promise((resolve) => setTimeout(resolve, 2));
      const detailed = await write(owner, DETAILED, { projectId });
      assert.ok(await archiveProfileMemoryById(detailed.id, owner, { reason: "test", projectId }));
    };
    assert.equal(await restore(), true);
    for (const round of [1, 2]) {
      await replace();
      const history = await rows();
      assert.equal(history.length, 2 * round);
      assert.equal(await restore(), true, `restore ${round}`);
      assert.deepEqual(await active(owner), [SHORT]);
      const after = new Map((await rows()).map((row) => [row.id, row.data]));
      for (const row of history) assert.deepEqual(after.get(row.id), row.data);
    }
    // A confirmed write during the fourth restore still wins.
    await replace();
    const run = await interleave(documents, () => write(owner, DETAILED, { projectId }));
    assert.equal(await run(restore), false);
    assert.deepEqual(await active(owner), [DETAILED]);
  }
});

test("an explicit write or edit replaces the other value of its slot and nothing else", async (t) => {
  const { save, active } = setup(t);
  assert.equal(await save("explicit", "Отговаряй ми кратко."), true);
  await write("explicit", "Обичам зелен чай сутрин");
  await write("explicit", "Отговаряй ми подробно.");
  assert.deepEqual((await listProfileMemories({ ownerId: "explicit", includeAutomatic: true }))
    .map(({ fact }) => fact).sort(), ["Обичам зелен чай сутрин", "Отговаряй ми подробно"]);
  const tea = (await listProfileMemories({ ownerId: "explicit" }))
    .find(({ fact }) => fact.startsWith("Обичам"));
  await updateProfileMemoryById(tea.id, SHORT, "personal", "explicit", { env });
  assert.deepEqual(await active("explicit"), [SHORT]);
  // Another project and another person keep their own value.
  await write("explicit", DETAILED, { projectId: "alpha" });
  await write("identity-platform:explicit", DETAILED);
  assert.ok((await active("explicit")).includes(SHORT));
  // Two explicit writes at once still leave one value.
  await Promise.all([write("twice", SHORT), write("twice", DETAILED)]);
  assert.equal((await active("twice")).length, 1);
});

test("the slot fence takes no place in the bounded memory list or the librarian sample", async (t) => {
  const { save, documents } = setup(t);
  const fill = async (ownerId, count) => {
    for (let index = 0; index < count; index += 1) {
      // "zz-" sorts after every hashed id, so anything else in the same
      // bounded query pushes one of these out.
      const id = `zz-${ownerId}-${String(index).padStart(3, "0")}`;
      await documents.set("synchron-profile-memory-v1", id, {
        ownerId, scope: "personal", fact: `Синтетичен запис номер ${index}`,
        memoryKey: `synthetic-${index}`, updatedAt: "2026-01-01T00:00:00.000Z",
      });
    }
  };
  await fill("full-list", 200);
  await fill("full-sample", 250);
  const listed = async () => (await listProfileMemories({ ownerId: "full-list" })).length;
  const sampled = async () => (await listLibrarianMemorySample("full-sample")).records
    .filter(({ fact }) => fact.startsWith("Синтетичен")).length;
  const before = [await listed(), await sampled()];
  assert.equal(await save("full-list", "Отговаряй ми кратко."), true);
  assert.equal(await save("full-sample", "Отговаряй ми кратко."), true);
  assert.deepEqual([await listed(), await sampled()], before);
  assert.equal(await clearProfileMemories("", "full-list"), 201);
  for (const field of ["ownerId", "avatarAutoOwnerId", "cognitiveHistoryOwnerId", "preferenceSlotOwnerId"]) {
    assert.deepEqual(await documents.queryEqual("synchron-profile-memory-v1", field, "full-list", 10), [], field);
  }
});
