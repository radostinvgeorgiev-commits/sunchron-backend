import assert from "node:assert/strict";
import test from "node:test";

import {
  avatarTopicMemoryOffered,
  splitAvatarTopicMemoryReply,
  topicMemoryDraft,
  topicMemoryLookupKeys,
} from "../src/services/avatarTopicMemory.js";
import {
  clearProfileMemories,
  deleteProfileMemory,
  findAutomaticAvatarMemories,
  listProfileMemories,
  saveAutomaticAvatarMemory,
  saveProfileMemory,
  setFirestoreMemoryStoreForTests,
  updateProfileMemoryById,
} from "../src/services/memoryService.js";
import { createFirestoreMemoryStore } from "../src/services/firestoreMemoryStore.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";

const decision = "Решихме за риболов да ползваме червената примамка.";
const marker = (note) => `[[NOVARIUM_TOPIC_MEMORY]]${note}[[/NOVARIUM_TOPIC_MEMORY]]`;

test("automatic memory is off by default and requires an exact account match", () => {
  assert.equal(avatarTopicMemoryOffered("owner", {}), false);
  const env = {
    AVATAR_FIRESTORE_TOPIC_MEMORY: "true",
    AVATAR_FIRESTORE_TOPIC_MEMORY_ACCOUNTS: "other, owner",
  };
  assert.equal(avatarTopicMemoryOffered("owner", env), true);
  assert.equal(avatarTopicMemoryOffered("own", env), false);
});

test("legacy profile documents gain cognitive metadata without being rewritten", async (t) => {
  const store = createLocalDocumentStore();
  const memory = createFirestoreMemoryStore({ documentStore: store });
  setFirestoreMemoryStoreForTests(memory);
  t.after(() => setFirestoreMemoryStoreForTests(null));
  await store.set("synchron-profile-memory-v1", "legacy-memory", {
    ownerId: "legacy-owner",
    fact: "Предпочитам кратки отговори",
    normalizedFact: "предпочитам кратки отговори",
    memoryKey: "personal:preference:short-answers",
    category: "preference",
    scope: "personal",
    source: "explicit-chat-command",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });

  const [item] = await listProfileMemories({
    ownerId: "legacy-owner",
    scope: "personal",
  });
  assert.equal(item.layer, "procedural");
  assert.equal(item.kind, "preference");
  assert.equal(item.status, "active");
  assert.equal(item.confidence, "user-confirmed");
  const raw = await store.get(
    "synchron-profile-memory-v1",
    "legacy-memory",
  );
  assert.equal(raw.data.layer, undefined);
  assert.equal(raw.data.sourceRefs, undefined);
});

test("only a whole decision from the current user can be saved; secrets and health are blocked", () => {
  assert.deepEqual(topicMemoryDraft(decision, decision), {
    fact: decision.slice(0, -1), topics: ["fishing"],
  });
  for (const text of [
    "Предпочитам примамката, но може би ще изберем друга.",
    "Решихме да пазим паролата на домашния рутер.",
    "Предпочитам лекарства с рецепта за този симптом.",
    "Не записвай нищо. " + decision,
    "> " + decision,
    "Цитирам човека:\n" + decision,
    "Пробен текст:\n```\n" + decision + "\n```",
  ]) {
    assert.equal(topicMemoryDraft(text, text.includes(decision) ? decision : text), null, text);
  }
  assert.equal(topicMemoryDraft("Може да купим примамка.", decision), null);
  assert.equal(topicMemoryDraft("Не сме " + decision, decision), null);
  assert.equal(topicMemoryDraft("Да.", "Уточнихме да ползваме червената примамка."), null);
  assert.notDeepEqual(topicMemoryLookupKeys("alice", decision), topicMemoryLookupKeys("bob", decision));
});

test("strips private complete and malformed markers without showing them or saving malformed text", () => {
  assert.deepEqual(splitAvatarTopicMemoryReply(`Отговор.\n${marker(decision)}`), {
    text: "Отговор.", note: decision,
  });
  for (const output of [
    "Отговор.\n[[NOVARIUM_TOPIC_MEMORY]]частичен запис",
    "Отговор.\n[[NOVARIUM_TOPIC",
    `Отговор. ${marker(decision)}`,
    `Отговор.\n${marker(decision)}\nДруг ред.`,
  ]) {
    assert.deepEqual(splitAvatarTopicMemoryReply(output), { text: "Отговор.", note: "" });
  }
});

test("same collection: topic recall, deduplication, separate accounts, edit and forget", async (t) => {
  const store = createLocalDocumentStore();
  setFirestoreMemoryStoreForTests(createFirestoreMemoryStore({ documentStore: store }));
  t.after(() => setFirestoreMemoryStoreForTests(null));
  const ownerId = "alice";
  const draft = {
    ownerId,
    sessionId: "decision-session",
    message: decision,
    note: decision,
  };
  const manual = await saveProfileMemory(
    "Казвам се Алиса",
    "confirmed",
    "personal",
    ownerId,
  );
  assert.equal(manual.layer, "semantic");
  assert.equal(manual.kind, "fact");
  assert.equal(manual.confidence, "user-confirmed");
  const manualRow = await store.get(
    "synchron-profile-memory-v1",
    manual.id,
  );
  assert.equal(manualRow.data.layer, "semantic");
  assert.equal(manualRow.data.kind, "fact");
  assert.equal(manualRow.data.status, "active");
  assert.deepEqual(manualRow.data.indexHints, [
    "identity",
    "personal",
  ]);
  assert.equal(await saveAutomaticAvatarMemory(draft), true);
  assert.equal(await saveAutomaticAvatarMemory(draft), false);
  const astrology = "Решихме да започнем с астрология и натална карта.";
  assert.equal(
    await saveAutomaticAvatarMemory({
      ownerId,
      sessionId: "astrology-session",
      message: astrology,
      note: astrology,
    }),
    true,
  );
  const own = await findAutomaticAvatarMemories(ownerId, "Коя беше примамката?");
  assert.deepEqual(own.map(({ fact }) => fact), [decision.slice(0, -1)]);
  assert.equal(own[0].layer, "semantic");
  assert.equal(own[0].kind, "decision");
  assert.equal(own[0].status, "active");
  assert.equal(own[0].confidence, "user-stated");
  assert.equal(own[0].avatarAutoOwnerId, undefined);
  assert.equal(own[0].avatarAutoKeys, undefined);
  assert.deepEqual(await findAutomaticAvatarMemories("bob", "Коя беше примамката?"), []);
  assert.deepEqual(await findAutomaticAvatarMemories(ownerId, "Какво решихме за фотография?"), []);
  assert.equal((await listProfileMemories({ ownerId })).length, 1);
  assert.equal((await listProfileMemories({ ownerId, includeAutomatic: true })).length, 3);
  assert.equal(await deleteProfileMemory(own[0].id, "bob"), false);
  await assert.rejects(updateProfileMemoryById(own[0].id, "Чужд запис", "personal", "bob"), { code: "MEMORY_NOT_FOUND" });
  assert.equal(await deleteProfileMemory(own[0].id, ownerId), true);
  assert.deepEqual(await findAutomaticAvatarMemories(ownerId, "Коя беше примамката?"), []);
  const [before] = await findAutomaticAvatarMemories(ownerId, "Какво за астрологията?");
  const corrected = await updateProfileMemoryById(before.id, "Предпочитам да уча астрология по книга", "personal", ownerId);
  assert.equal(corrected.source, "confirmed-memory-update");
  assert.equal(corrected.layer, "procedural");
  assert.equal(corrected.kind, "preference");
  assert.equal(corrected.confidence, "user-confirmed");
  assert.deepEqual(corrected.sourceRefs, [
    { type: "conversation", id: "astrology-session" },
  ]);
  assert.deepEqual(await findAutomaticAvatarMemories(ownerId, "Какво за астрологията?"), []);
  assert.equal(await saveAutomaticAvatarMemory(draft), true);
  assert.equal(await clearProfileMemories("personal", ownerId), 3);
  assert.deepEqual(await listProfileMemories({ ownerId, includeAutomatic: true }), []);
});

test("auto-owner documents paginate without using up the manual profile window", async (t) => {
  const docs = createLocalDocumentStore();
  const memory = createFirestoreMemoryStore({ documentStore: docs });
  setFirestoreMemoryStoreForTests(memory);
  t.after(() => setFirestoreMemoryStoreForTests(null));
  const ownerId = "pagination-owner";
  const collection = "synchron-profile-memory-v1";
  await docs.commitOperations(Array.from({ length: 252 }, (_, i) => ({
    type: "set", collection, id: `test-auto-${String(i).padStart(3, "0")}`,
    data: { avatarAutoOwnerId: ownerId, fact: `Решение ${i}`, topics: ["work"], scope: "personal", source: "avatar-automatic" },
  })));
  assert.equal((await listProfileMemories({ ownerId, includeAutomatic: true })).length, 252);
  assert.deepEqual(await listProfileMemories({ ownerId }), []);
  assert.equal(await clearProfileMemories("personal", ownerId), 252);
});
