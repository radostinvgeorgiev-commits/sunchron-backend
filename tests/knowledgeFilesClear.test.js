import test from "node:test";
import assert from "node:assert/strict";

import { createMeetingNotesHandler } from "../src/routes/chat.js";
import {
  KNOWLEDGE_FILES_COLLECTION,
  chunkText,
  createKnowledgeFilesService,
  joinChunks,
  splitIntoChunks,
} from "../src/services/knowledgeFilesService.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import { formatMeetingNotes } from "../src/services/meetingNotesService.js";

const PRICES = "Ценоразпис на фирмата.\n\nАбонаментът за поддръжка струва 120 лева на месец.\n\nМонтажът на климатик е 250 лева.";
// A meeting transcript: speakers on new lines and no blank line, so the
// splitter cuts it into pieces of exactly one chunk.
const TRANSCRIPT = Array.from(
  { length: 120 },
  (_, i) => `Говорител ${(i % 2) + 1}: реплика ${i} за бюджета и сроковете.`,
).join("\n");

// The local store, remembering the id of every document the service writes.
function recordingStore() {
  const local = createLocalDocumentStore();
  const written = new Set();
  const store = {
    ...local,
    async commitOperations(operations) {
      for (const { type, id } of operations) if (type === "set") written.add(id);
      return local.commitOperations(operations);
    },
  };
  return { store, written };
}

async function idsWrittenBy(written, action) {
  const before = new Set(written);
  await action();
  return [...written].filter((id) => !before.has(id));
}

const serviceOn = (store, options = {}) =>
  createKnowledgeFilesService({ store, searchByEmbedding: async () => [], ...options });
const read = (store, id) => store.get(KNOWLEDGE_FILES_COLLECTION, id);

test("clear deletes every file of the person, also one left off the list, and nothing of anyone else", async () => {
  const { store, written } = recordingStore();
  const service = serviceOn(store);
  const aliceIds = await idsWrittenBy(written, async () => {
    await service.add("alice", { name: "ceni.txt", text: PRICES });
    // A meeting saved while a file uploads: both read the list first, so
    // one of the two files is left off it.
    await Promise.all([
      service.add("alice", { name: "a.txt", text: PRICES }),
      service.add("alice", { name: "Среща", text: TRANSCRIPT }),
    ]);
  });
  const bobIds = await idsWrittenBy(written, () => service.add("bob", { name: "bob.txt", text: PRICES }));
  assert.equal(aliceIds.length, 4);
  assert.equal((await service.list("alice")).length, 2);

  const stored = (await read(store, aliceIds.find((id) => id.startsWith("file-")))).data;
  assert.match(stored.owner, /^[0-9a-f]{40}$/u);
  assert.doesNotMatch(JSON.stringify(stored), /alice/u);
  // Only the person's own file documents go, even if another record carries the key.
  await store.set(KNOWLEDGE_FILES_COLLECTION, "other-record", { owner: stored.owner, name: "x", chunks: ["y"] });

  assert.equal(await service.clear("alice"), 3);
  for (const id of aliceIds) assert.equal(await read(store, id), null, id);
  for (const id of bobIds) assert.ok(await read(store, id), id);
  assert.ok(await read(store, "other-record"));
  assert.deepEqual(await service.list("alice"), []);
  assert.deepEqual(await service.exportAll("alice"), []);
  assert.equal((await service.search("bob", "Колко струва монтажът на климатик?"))[0].file, "bob.txt");
  assert.equal(await service.clear("alice"), 0);
  await assert.rejects(service.clear(""), { code: "KNOWLEDGE_OWNER_REQUIRED" });
  await assert.rejects(service.exportAll(""), { code: "KNOWLEDGE_OWNER_REQUIRED" });
});

test("the data copy has every file's name, saved time and full text, also a meeting record", async () => {
  const { store } = recordingStore();
  const service = serviceOn(store, { now: () => Date.parse("2026-12-03T10:00:00.000Z") });
  const prices = await service.add("alice", { name: "ceni.txt", text: PRICES });
  const recording = await service.add("alice", { name: "zapis.txt", text: TRANSCRIPT });

  const notes = {
    title: "Бюджет",
    summary: "Говорихме за бюджета.",
    decisions: ["Бюджетът е 1200 лева."],
    tasks: ["Иван: оферта"],
    transcript: "Говорител 1: Да започваме.\nГоворител 2: Бюджетът е готов.",
    name: "a.m4a",
  };
  const handler = createMeetingNotesHandler({ process: async () => notes, saveTurn: async () => {}, files: () => service });
  const headers = { "x-session-id": "s-1", "x-file-name": "a.m4a", "content-type": "audio/mp4" };
  let body;
  await handler(
    { get: (name) => headers[name.toLowerCase()], body: Buffer.alloc(4096, 7), owner: { memoryOwnerId: "alice" } },
    { status() { return this; }, json(value) { body = value; return this; } },
  );
  assert.equal(body.savedToFiles, true);

  const copy = await service.exportAll("alice");
  assert.deepEqual(JSON.parse(JSON.stringify(copy)), copy);
  assert.deepEqual(copy.slice(0, 2), [
    { id: prices.id, name: "ceni.txt", addedAt: "2026-12-03T10:00:00.000Z", text: PRICES },
    { id: recording.id, name: "zapis.txt", addedAt: "2026-12-03T10:00:00.000Z", text: TRANSCRIPT },
  ]);
  assert.match(copy[2].name, /^Среща \d{4}-\d{2}-\d{2}: Бюджет$/u);
  assert.equal(copy[2].text, `${formatMeetingNotes(notes)}\n\nТекст на записа:\n${notes.transcript}`);
  assert.deepEqual(await service.exportAll("bob"), []);

  assert.equal(await service.clear("alice"), 3);
  assert.deepEqual(await service.exportAll("alice"), []);
});

test("a long text cut into pieces comes back whole, paragraphs keep their blank line", () => {
  const chunks = splitIntoChunks(TRANSCRIPT);
  assert.ok(chunks.length > 3);
  assert.equal(joinChunks(chunks), TRANSCRIPT);
  assert.notEqual(chunks.join("\n\n"), TRANSCRIPT);
  const mixed = `${PRICES}\n\n${TRANSCRIPT}\n\nКрай на файла.`;
  assert.equal(joinChunks(splitIntoChunks(mixed)), mixed);
  assert.equal(joinChunks(undefined), "");
  assert.equal(joinChunks(["а", null, "б"]), "а\n\nб");
});

// Paragraphs that end at exactly one chunk's length, or a whole number of
// them, look like cut pieces; the saved cuts keep them apart.
const EDGE_TEXTS = [
  `${"а".repeat(1200)}\n\nвтори абзац`,
  `${"б".repeat(2400)}\n\nследващ`,
  `${"в".repeat(1200)} ${"г".repeat(10)}\n\nкрай`,
  `едно\n\n${"д".repeat(1198)}\n\nпоследно`,
];

test("a paragraph that ends at exactly a chunk's length keeps its blank line in the data copy", async () => {
  for (const text of EDGE_TEXTS) {
    const { chunks, cuts } = chunkText(text);
    assert.equal(joinChunks(chunks, undefined, cuts), text);
  }
  // Without cuts (a file saved before them) the old rule runs the first
  // two on into the next paragraph.
  assert.equal(joinChunks(chunkText(EDGE_TEXTS[0]).chunks), `${"а".repeat(1200)}втори абзац`);

  const { store } = recordingStore();
  const service = createKnowledgeFilesService({ store, now: () => Date.parse("2026-12-03T10:00:00.000Z") });
  for (const [index, text] of EDGE_TEXTS.entries()) {
    await service.add("alice", { name: `edge-${index}.txt`, text });
  }
  const copy = await service.exportAll("alice");
  assert.deepEqual(copy.map((file) => file.text), EDGE_TEXTS);
});

test("a file saved before the owner key is still exported and deleted through the list", async () => {
  const { store, written } = recordingStore();
  const service = serviceOn(store);
  const ids = await idsWrittenBy(written, () => service.add("alice", { name: "stari.txt", text: PRICES }));
  const fileId = ids.find((id) => id.startsWith("file-"));
  const { name, chunks } = (await read(store, fileId)).data;
  await store.set(KNOWLEDGE_FILES_COLLECTION, fileId, { name, chunks });

  assert.equal((await service.exportAll("alice"))[0].text, PRICES);
  assert.equal(await service.clear("alice"), 1);
  for (const id of ids) assert.equal(await read(store, id), null, id);
});

test("many files left off the list are found page by page", async () => {
  const { store, written } = recordingStore();
  const service = serviceOn(store);
  const names = Array.from({ length: 15 }, (_, i) => `f${i}.txt`);
  const ids = await idsWrittenBy(written, () =>
    Promise.all(names.map((name) => service.add("alice", { name, text: PRICES }))),
  );
  assert.equal((await service.list("alice")).length, 1);

  const copy = await service.exportAll("alice");
  assert.deepEqual(copy.map(({ name }) => name).sort(), [...names].sort());
  assert.ok(copy.every(({ text }) => text === PRICES));
  assert.equal(await service.clear("alice"), 15);
  for (const id of ids) assert.equal(await read(store, id), null, id);
});

test("a store that repeats the same page stops the read instead of looping", async () => {
  const { store } = recordingStore();
  await Promise.all(
    Array.from({ length: 13 }, (_, i) => serviceOn(store).add("alice", { name: `f${i}.txt`, text: PRICES })),
  );
  const stuck = { ...store, query: (collection, options) => store.query(collection, { ...options, startAfterId: undefined }) };
  await assert.rejects(serviceOn(stuck).clear("alice"), { code: "KNOWLEDGE_UNAVAILABLE" });
});
