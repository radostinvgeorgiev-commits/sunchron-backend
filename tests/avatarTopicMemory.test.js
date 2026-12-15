import assert from "node:assert/strict";
import test from "node:test";

import {
  avatarTopicMemoryOffered,
  explicitTopicMemoryCorrection,
  matchingCorrectionMemories,
  splitAvatarTopicMemoryReply,
  topicMemoryDraft,
  topicMemoryLookupKeys,
} from "../src/services/avatarTopicMemory.js";
import {
  clearProfileMemories,
  deleteProfileMemory,
  findCognitiveMemories,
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

const correctionText = "Отсега нататък променям правилото: отговорът вече НЕ започва със ЗОРА-527, а с ИЗГРЕВ-888 и 4 точки.";

test("explicit corrections retain negation and respect privacy and quotation gates", () => {
  const correction = explicitTopicMemoryCorrection(correctionText);
  assert.equal(correction.previousFragment, "започва със ЗОРА-527");
  assert.equal(correction.note, correctionText);
  for (const text of ["> " + correctionText, "Не записвай нищо. " + correctionText,
    "Цитирам:\n" + correctionText, correctionText.replace("4 точки", "може би 4 точки"),
    correctionText.replace("правилото", "паролата"), correctionText + "\n" + correctionText]) {
    assert.equal(explicitTopicMemoryCorrection(text), null, text);
  }
  const records = [
    { id: "correct", fact: "Отговорът започва със ЗОРА-527 и има 3 точки." },
    { id: "longer", fact: "Отговорът започва със ЗОРА-5279 и има 3 точки." },
    { id: "project", projectId: "another", fact: "Отговорът започва със ЗОРА-527." },
    { id: "old", status: "superseded", fact: "Отговорът започва със ЗОРА-527." },
    { id: "negated", fact: "Отговорът вече не започва със ЗОРА-527." },
  ];
  assert.deepEqual(matchingCorrectionMemories(records, correction).map(({ id }) => id), ["correct"]);
});

test("a correction finds the old rule by its meaningful words, not the exact phrase", () => {
  const correction = explicitTopicMemoryCorrection(correctionText);
  const records = [
    { id: "live", fact: "Отговорът започва винаги с кодовата дума ЗОРА-527" },
    { id: "plural", fact: "Отговорите започват със ЗОРА-527." },
    { id: "other-verb", fact: "Отговорът завършва със ЗОРА-527." },
    { id: "longer-id", fact: "Отговорът започва винаги с ЗОРА-5279." },
    { id: "negated", fact: "Отговорът вече не започва със ЗОРА-527." },
    { id: "negated-filler", fact: "Отговорът не винаги започва със ЗОРА-527." },
  ];
  assert.deepEqual(matchingCorrectionMemories(records, correction).map(({ id }) => id), ["live", "plural"]);
  assert.deepEqual(matchingCorrectionMemories(records.slice(0, 1).concat(records.slice(2)), correction)
    .map(({ id }) => id), ["live"]);
  // One plain word cannot point at a single rule.
  assert.deepEqual(matchingCorrectionMemories(records, { previousFragment: "започва винаги" }), []);
});

test("the live correction replaces the old rule worded differently", async (t) => {
  const docs = createLocalDocumentStore();
  setFirestoreMemoryStoreForTests(createFirestoreMemoryStore({ documentStore: docs }));
  t.after(() => setFirestoreMemoryStoreForTests(null));
  const old = "Отсега нататък отговорът започва винаги с кодовата дума ЗОРА-527.";
  assert.equal(await saveAutomaticAvatarMemory({ ownerId: "live-owner", message: old, note: old }), true);
  assert.equal(await saveAutomaticAvatarMemory({ ownerId: "live-owner", message: correctionText, note: correctionText }), true);
  const active = await listProfileMemories({ ownerId: "live-owner", includeAutomatic: true });
  assert.deepEqual(active.map(({ fact }) => fact), [correctionText.slice(0, -1)]);
  const history = await listProfileMemories({ ownerId: "live-owner", includeAutomatic: true, includeHistory: true });
  assert.equal(history.find(({ fact }) => fact === old.slice(0, -1)).status, "superseded");
});

test("explicit correction archives only a unique referenced rule and survives a new store instance", async (t) => {
  const docs = createLocalDocumentStore();
  setFirestoreMemoryStoreForTests(createFirestoreMemoryStore({ documentStore: docs }));
  t.after(() => setFirestoreMemoryStoreForTests(null));
  const old = "Отсега нататък отговорът започва със ЗОРА-527 и съдържа 3 точки.";
  const other = "Предпочитам отговорите да бъдат на български език.";
  for (const ownerId of ["correction-owner", "other-owner"]) {
    for (const text of [old, other]) assert.equal(await saveAutomaticAvatarMemory({ownerId, message: text, note: text}), true);
  }
  assert.equal(await saveAutomaticAvatarMemory({ownerId: "correction-owner", message: correctionText, note: correctionText}), true);
  setFirestoreMemoryStoreForTests(createFirestoreMemoryStore({ documentStore: docs }));
  const active = await listProfileMemories({ ownerId: "correction-owner", includeAutomatic: true });
  assert.equal(active.length, 2);
  assert.ok(active.some(({fact}) => fact === other.slice(0, -1)));
  assert.ok(active.some(({fact}) => fact === correctionText.slice(0, -1)));
  const history = await listProfileMemories({ownerId: "correction-owner", includeAutomatic: true, includeHistory: true});
  assert.equal(history.find(({fact}) => fact === old.slice(0, -1)).status, "superseded");
  const foreign = await listProfileMemories({ownerId: "other-owner", includeAutomatic: true});
  assert.ok(foreign.some(({fact}) => fact === old.slice(0, -1)));
});

test("ambiguous correction preserves both rules and requests review", async (t) => {
  const docs = createLocalDocumentStore();
  setFirestoreMemoryStoreForTests(createFirestoreMemoryStore({ documentStore: docs }));
  t.after(() => setFirestoreMemoryStoreForTests(null));
  await docs.commitOperations(["a", "b"].map((id) => ({
    type: "set", collection: "synchron-profile-memory-v1", id,
    data: { avatarAutoOwnerId: "ambiguous", scope: "personal", status: "active",
      source: "avatar-automatic", fact: `Отговорът ${id} започва със ЗОРА-527 и има 3 точки.` },
  })));
  const proposals = [];
  assert.equal(await saveAutomaticAvatarMemory({ownerId: "ambiguous", message: correctionText,
    note: correctionText, onConflict: async (proposal) => proposals.push(proposal)}), false);
  assert.equal(proposals[0].conflicts.length, 2);
  assert.equal((await listProfileMemories({ ownerId: "ambiguous", includeAutomatic: true })).length, 2);
});

test("a failed correction write leaves the old rule active", async (t) => {
  const docs = createLocalDocumentStore();
  const memory = createFirestoreMemoryStore({ documentStore: docs });
  setFirestoreMemoryStoreForTests(memory);
  t.after(() => setFirestoreMemoryStoreForTests(null));
  const old = "Отсега нататък отговорът започва със ЗОРА-527 и има 3 точки.";
  await saveAutomaticAvatarMemory({ ownerId: "failure", message: old, note: old });
  setFirestoreMemoryStoreForTests({ ...memory,
    commitProfileDocument: async () => { throw new Error("test storage failure"); },
  });
  await assert.rejects(saveAutomaticAvatarMemory({ ownerId: "failure", message: correctionText,
    note: correctionText }), /test storage failure/u);
  const active = await listProfileMemories({ ownerId: "failure", includeAutomatic: true });
  assert.deepEqual(active.map(({fact}) => fact), [old.slice(0, -1)]);
});

test("automatic memory follows the flag for every person, not a pilot list", () => {
  assert.equal(avatarTopicMemoryOffered("owner", {}), false);
  const env = {
    AVATAR_FIRESTORE_TOPIC_MEMORY: "true",
    AVATAR_FIRESTORE_TOPIC_MEMORY_ACCOUNTS: "other, owner",
  };
  assert.equal(avatarTopicMemoryOffered("owner", env), true);
  assert.equal(avatarTopicMemoryOffered("own", env), true);
  assert.equal(avatarTopicMemoryOffered("", env), false);
  assert.equal(avatarTopicMemoryOffered("anyone", { AVATAR_FIRESTORE_TOPIC_MEMORY: "true" }), true);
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
    "Може ли да изпратиш този имейл?",
    "Изпрати ми документа по-късно.",
    "Разрешавам ти да публикуваш от мое име.",
    "Имаш право да платиш тази фактура.",
    "Днес използваме синята примамка, но утре може да се промени.",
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
  assert.equal(await clearProfileMemories("personal", ownerId), 4);
  assert.deepEqual(await listProfileMemories({ ownerId, includeAutomatic: true }), []);
});

test("a confirmed replacement keeps a superseded history link", async (t) => {
  const store = createLocalDocumentStore();
  setFirestoreMemoryStoreForTests(
    createFirestoreMemoryStore({ documentStore: store }),
  );
  t.after(() => setFirestoreMemoryStoreForTests(null));
  const ownerId = "history-owner";
  const first = await saveProfileMemory(
    "Любимият ми цвят е син",
    "explicit-chat-command",
    "personal",
    ownerId,
  );
  const second = await saveProfileMemory(
    "Любимият ми цвят е зелен",
    "explicit-chat-command",
    "personal",
    ownerId,
  );

  const active = await listProfileMemories({
    ownerId,
    scope: "personal",
  });
  assert.deepEqual(active.map(({ fact }) => fact), [
    "Любимият ми цвят е зелен",
  ]);
  assert.equal(active[0].status, "active");
  assert.ok(active[0].validFrom);
  assert.ok(active[0].supersedesId);

  const history = await listProfileMemories({
    ownerId,
    scope: "personal",
    includeHistory: true,
  });
  assert.equal(history.length, 2);
  const archived = history.find(({ status }) => status === "superseded");
  assert.equal(archived?.fact, "Любимият ми цвят е син");
  assert.ok(archived.validTo);
  assert.equal(archived.supersededBy, second.id);
  assert.equal(second.replaced, true);
  assert.equal(second.supersededCount, 1);
  assert.equal(first.id, second.id);
  assert.equal(await deleteProfileMemory(second.id, ownerId), true);
  assert.deepEqual(
    await listProfileMemories({
      ownerId,
      scope: "personal",
      includeHistory: true,
    }),
    [],
  );
});

test("project-scoped facts use separate keys and cannot supersede each other", async (t) => {
  const store = createLocalDocumentStore();
  setFirestoreMemoryStoreForTests(
    createFirestoreMemoryStore({ documentStore: store }),
  );
  t.after(() => setFirestoreMemoryStoreForTests(null));
  const ownerId = "project-owner";
  const a = await saveProfileMemory(
    "Текущата цел на проекта е release A",
    "explicit-chat-command",
    "project",
    ownerId,
    { projectId: "project-a" },
  );
  const b = await saveProfileMemory(
    "Текущата цел на проекта е release B",
    "explicit-chat-command",
    "project",
    ownerId,
    { projectId: "project-b" },
  );

  assert.notEqual(a.id, b.id);
  assert.equal(a.memoryKey, undefined);
  const aDocument = await store.get("synchron-profile-memory-v1", a.id);
  const bDocument = await store.get("synchron-profile-memory-v1", b.id);
  assert.notEqual(aDocument.data.memoryKey, bDocument.data.memoryKey);
  const records = await listProfileMemories({
    ownerId,
    scope: "project",
    includeHistory: true,
  });
  assert.deepEqual(
    new Set(records.map(({ projectId }) => projectId)),
    new Set(["project-a", "project-b"]),
  );
});

test("confirmed writes persist bounded embedding metadata when Vertex is available", async (t) => {
  const store = createLocalDocumentStore();
  setFirestoreMemoryStoreForTests(
    createFirestoreMemoryStore({ documentStore: store }),
  );
  t.after(() => setFirestoreMemoryStoreForTests(null));
  const ownerId = "embedding-owner";
  let embeddingCalls = 0;
  const saved = await saveProfileMemory(
    "Предпочитам кратки отговори.",
    "explicit-chat-command",
    "personal",
    ownerId,
    {
      env: {
        VERTEX_AI_ENABLED: "true",
        VERTEX_AI_PROJECT_ID: "project-123",
        VERTEX_AI_LOCATION: "global",
      },
      embed: async () => {
        embeddingCalls++;
        return [[0.1, 0.2, 0.3]];
      },
      now: () => "2026-12-02T10:00:00.000Z",
    },
  );

  assert.equal(saved.embeddingModel, "text-embedding-004");
  assert.equal(saved.embedding, undefined);
  assert.equal(saved.hasEmbedding, true);
  const row = await store.get("synchron-profile-memory-v1", saved.id);
  assert.deepEqual(row.data.embedding, [0.1, 0.2, 0.3]);
  assert.match(row.data.embeddingInputHash, /^[a-f0-9]{64}$/u);
  assert.equal(row.data.embeddingUpdatedAt, "2026-12-02T10:00:00.000Z");
  await saveProfileMemory(
    "Предпочитам кратки отговори.",
    "explicit-chat-command",
    "personal",
    ownerId,
    {
      env: {
        VERTEX_AI_ENABLED: "true",
        VERTEX_AI_PROJECT_ID: "project-123",
        VERTEX_AI_LOCATION: "global",
      },
      embed: async () => {
        embeddingCalls++;
        return [[9, 9, 9]];
      },
    },
  );
  assert.equal(embeddingCalls, 1);
});

test("startup memory self-test does not make an embedding call", async (t) => {
  const store = createLocalDocumentStore();
  setFirestoreMemoryStoreForTests(
    createFirestoreMemoryStore({ documentStore: store }),
  );
  t.after(() => setFirestoreMemoryStoreForTests(null));
  let calls = 0;
  const saved = await saveProfileMemory(
    "Моят автоматичен тестов код е A-123",
    "memory-self-test",
    "personal",
    "test-owner",
    {
      env: {
        VERTEX_AI_ENABLED: "true",
        VERTEX_AI_PROJECT_ID: "project-123",
        VERTEX_AI_LOCATION: "global",
      },
      embed: async () => {
        calls++;
        return [[0.1, 0.2]];
      },
    },
  );

  assert.equal(calls, 0);
  assert.equal(saved.hasEmbedding, false);
});

test("semantic retrieval uses persisted owner vectors before exact words", async (t) => {
  const store = createLocalDocumentStore();
  setFirestoreMemoryStoreForTests(
    createFirestoreMemoryStore({ documentStore: store }),
  );
  t.after(() => setFirestoreMemoryStoreForTests(null));
  const ownerId = "semantic-owner";
  const env = {
    VERTEX_AI_ENABLED: "true",
    VERTEX_AI_PROJECT_ID: "project-123",
    VERTEX_AI_LOCATION: "global",
  };
  await saveAutomaticAvatarMemory({
    ownerId,
    message: "Решихме за риболов да ползваме червената примамка.",
    note: "Решихме за риболов да ползваме червената примамка.",
    env,
    embed: async () => [[1, 0]],
  });

  const result = await findCognitiveMemories(
    ownerId,
    "Кое използваме, когато излизаме за улов?",
    {
      env,
      embed: async () => [[0.98, 0.02]],
      limit: 3,
    },
  );
  assert.equal(result[0].record.layer, "semantic");
  assert.equal(result[0].record.kind, "decision");
  assert.match(result[0].record.fact, /червената примамка/u);
  assert.ok(result[0].semanticScore > 0.9);
  assert.deepEqual(
    await findCognitiveMemories(
      "other-owner",
      "Кое използваме, когато излизаме за улов?",
      {
        env,
        embed: async () => [[0.98, 0.02]],
      },
    ),
    [],
  );
});

test("a conflicting automatic decision waits in conflict review", async (t) => {
  const store = createLocalDocumentStore();
  setFirestoreMemoryStoreForTests(
    createFirestoreMemoryStore({ documentStore: store }),
  );
  t.after(() => setFirestoreMemoryStoreForTests(null));
  const ownerId = "conflict-owner";
  const conflicts = [];
  assert.equal(
    await saveAutomaticAvatarMemory({
      ownerId,
      sessionId: "session-1",
      message: "Решихме за риболов да ползваме червената примамка.",
      note: "Решихме за риболов да ползваме червената примамка.",
    }),
    true,
  );
  assert.equal(
    await saveAutomaticAvatarMemory({
      ownerId,
      sessionId: "session-2",
      message: "Решихме за риболов да ползваме синята примамка.",
      note: "Решихме за риболов да ползваме синята примамка.",
      onConflict: async (proposal) => conflicts.push(proposal),
    }),
    false,
  );
  assert.equal(conflicts.length, 1);
  assert.match(conflicts[0].fact, /синята/u);
  assert.equal(conflicts[0].conflicts.length, 1);
  assert.match(conflicts[0].conflicts[0].fact, /червената/u);
  assert.deepEqual(
    (await findAutomaticAvatarMemories(ownerId, "Коя е примамката?")).map(
      ({ fact }) => fact,
    ),
    ["Решихме за риболов да ползваме червената примамка"],
  );
});

test("approved conflict replacement supersedes the old automatic record", async (t) => {
  const store = createLocalDocumentStore();
  setFirestoreMemoryStoreForTests(
    createFirestoreMemoryStore({ documentStore: store }),
  );
  t.after(() => setFirestoreMemoryStoreForTests(null));
  const ownerId = "approved-conflict-owner";
  await saveAutomaticAvatarMemory({
    ownerId,
    sessionId: "old-session",
    message: "Решихме за риболов да ползваме червената примамка.",
    note: "Решихме за риболов да ползваме червената примамка.",
  });
  const [old] = await findAutomaticAvatarMemories(
    ownerId,
    "Коя примамка?",
  );
  const saved = await saveProfileMemory(
    "Решихме за риболов да ползваме синята примамка.",
    "inbox-approved:novarium",
    "personal",
    ownerId,
    {
      supersedeIds: [old.id],
      sourceRefs: [{ type: "conversation", id: "new-session" }],
    },
  );

  assert.equal(saved.supersededCount, 1);
  assert.equal(
    (await findAutomaticAvatarMemories(ownerId, "Коя примамка?")).length,
    0,
  );
  const history = await listProfileMemories({
    ownerId,
    includeAutomatic: true,
    includeHistory: true,
  });
  assert.equal(
    history.find(({ id }) => id === old.id)?.status,
    "superseded",
  );
  assert.equal(
    (
      await store.get(
        "synchron-profile-memory-v1",
        old.id,
      )
    ).data.avatarAutoOwnerId,
    undefined,
  );
  assert.equal(
    (
      await store.get(
        "synchron-profile-memory-v1",
        old.id,
      )
    ).data.cognitiveHistoryOwnerId,
    ownerId,
  );
  assert.equal(
    history.find(({ id }) => id === old.id)?.supersededBy,
    saved.id,
  );
  assert.equal(
    history.find(({ id }) => id === saved.id)?.supersedesId,
    old.id,
  );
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
