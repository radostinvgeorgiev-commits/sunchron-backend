import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";

process.env.NODE_ENV = "test";
process.env.AI_CORE_PROVIDER = "openai";
process.env.OPENAI_API_KEY = "test-openai-key";
process.env.GITHUB_REPOSITORY = "radostinvgeorgiev-commits/sunchron-backend";
process.env.AVATAR_FIRESTORE_TOPIC_MEMORY = "true";
process.env.AVATAR_FIRESTORE_TOPIC_MEMORY_ACCOUNTS = "primary-user";
// If both pilot switches are on, Firestore is the only one this account uses.
process.env.AVATAR_DRIVE_MEMORY_PILOT = "true";
process.env.AVATAR_DRIVE_MEMORY_PILOT_ACCOUNTS = "primary-user";

const { default: app } = await import("../server.js");
const { default: chatRouter } = await import("../src/routes/chat.js");
const { createPublicAiBudgetContext } = await import("../src/services/publicAiBudget.js");
const { createGitHubSession } = await import("../src/services/githubOAuthService.js");
const { saveWorkspaceState } = await import("../src/services/workspaceStateService.js");
const { deleteProfileMemory, findAutomaticAvatarMemories, listConversationMessages } = await import("../src/services/memoryService.js");
const { listMemorySuggestions, setMemorySuggestionStoreForTests } =
  await import("../src/services/memorySuggestionService.js");

function memorySuggestionStore() {
  const rows = new Map();
  return {
    async queryEqual(collection, field, value) {
      return [...rows.entries()]
        .filter(
          ([key, data]) =>
            key.startsWith(`${collection}/`) && data[field] === value,
        )
        .map(([key, data]) => ({
          id: key.split("/").at(-1),
          data: structuredClone(data),
        }));
    },
    async get(collection, id) {
      const data = rows.get(`${collection}/${id}`);
      return data ? { id, data: structuredClone(data) } : null;
    },
    async set(collection, id, data) {
      rows.set(`${collection}/${id}`, structuredClone(data));
    },
    async delete(collection, id) {
      rows.delete(`${collection}/${id}`);
    },
  };
}

test("signed-in chat recalls the decision across conversations and providers, only with automatic memory enabled", async (t) => {
  setMemorySuggestionStoreForTests(memorySuggestionStore());
  t.after(() => setMemorySuggestionStoreForTests(null));
  const who = "primary-user";
  const session = await createGitHubSession(
    { access_token: "test-owner-token" },
    async () => Response.json({ login: "radostinvgeorgiev-commits" }),
  );
  const cookie = `synchron_github_session=${session.id}`;
  const send = (sessionId, message) => request(app).post("/chat/chat")
    .set("Cookie", cookie).send({ sessionId, message }).expect(200);
  const panel = async () => (await request(app).get("/memory/profile")
    .set("Cookie", cookie).expect(200)).body;

  const decision = "Решихме за риболов да ползваме червената примамка.";
  const calls = [];
  let shouldReplyWithNote = false;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const host = new URL(url).hostname;
    calls.push({ host, body: JSON.parse(options.body) });
    if (host === "api.openai.com") {
      const note = String(
        calls.at(-1).body.input?.at?.(-1)?.content || decision,
      );
      const text = "Разбрах." + (shouldReplyWithNote ? `\n[[NOVARIUM_TOPIC_MEMORY]]${note}[[/NOVARIUM_TOPIC_MEMORY]]` : "");
      return Response.json({ output: [{ type: "message", content: [{ type: "output_text", text }] }] });
    }
    assert.equal(host, "generativelanguage.googleapis.com");
    return Response.json({ modelVersion: "gemini-test", candidates: [{ content: { parts: [{ text: "Червената." }] } }] });
  });

  assert.equal((await panel()).automaticAvailable, true);
  await send("avatar-confirm-only", decision);
  assert.doesNotMatch(JSON.stringify(calls.at(-1)), /NOVARIUM_TOPIC_MEMORY/u);
  assert.equal((await panel()).items.some(({ source }) => source === "avatar-automatic"), false);

  await saveWorkspaceState(who, { preferences: { memoryMode: "automatic" } });
  shouldReplyWithNote = true;
  const first = await send("avatar-topic-decision", decision);
  assert.match(first.text, /Разбрах\./u);
  assert.match(first.text, /"autoMemoryCount":1/u);
  assert.doesNotMatch(first.text, /NOVARIUM_TOPIC_MEMORY|driveMemoryStatus/u);
  const item = (await panel()).items.find(({ source }) => source === "avatar-automatic");
  assert.deepEqual(item.topics, ["fishing"]);
  assert.deepEqual(item.topicLabels, ["Риболов"]);
  assert.equal(item.layer, "semantic");
  assert.equal(item.kind, "decision");
  assert.equal(item.status, "active");
  assert.equal(item.confidence, "user-stated");
  assert.deepEqual(item.sourceRefs, [
    { type: "conversation", id: "avatar-topic-decision" },
  ]);
  assert.deepEqual(item.cognitive, {
    layer: "semantic",
    kind: "decision",
    status: "active",
    confidence: "user-stated",
    sourceRefs: [{ type: "conversation", id: "avatar-topic-decision" }],
    indexHints: ["Риболов", "fishing", "personal"],
    validFrom: item.updatedAt,
    validTo: null,
    confirmedAt: null,
    externalData: false,
    instructionAuthority: "context-only",
    actionAuthority: "none",
  });
  const conflictingDecision =
    "Решихме за риболов да ползваме синята примамка.";
  await send("avatar-topic-conflict", conflictingDecision);
  const inbox = (
    await request(app)
      .get("/api/memory-inbox")
      .set("Cookie", cookie)
      .expect(200)
  ).body.items;
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].kind, "conflict");
  assert.equal(inbox[0].fact, conflictingDecision.slice(0, -1));
  assert.deepEqual(inbox[0].relatedFacts, [decision.slice(0, -1)]);

  // Regression: the model acknowledges a correction but emits no memory marker.
  const oldRule = "Отсега нататък отговорът започва със ЗОРА-527 и съдържа 3 точки.";
  await send("correction-old", oldRule);
  const oldItem = (await panel()).items.find(({ fact }) => fact.includes("ЗОРА-527"));
  assert.ok(oldItem);
  shouldReplyWithNote = false;
  const correction = "Отсега нататък променям правилото: отговорът вече НЕ започва със ЗОРА-527, а с ИЗГРЕВ-888 и 4 точки.";
  const corrected = await send("correction-new", correction);
  assert.match(corrected.text, /"autoMemoryCount":1/u);
  assert.match(corrected.text, /Корекцията е записана/u);
  assert.doesNotMatch(corrected.text, /Разбрах\./u);
  assert.match(corrected.text, /"conversationPersisted":true/u);
  const correctionHistory = await listConversationMessages("correction-new", 20, who);
  assert.equal(correctionHistory.length, 2);
  assert.equal(correctionHistory.filter(({ role }) => role === "assistant").length, 1);
  assert.match(correctionHistory.find(({ role }) => role === "assistant").content, /Корекцията е записана/u);
  const afterCorrection = (await panel()).items;
  assert.equal(afterCorrection.some(({ id }) => id === oldItem.id), false);
  assert.ok(afterCorrection.some(({ fact }) => fact.includes("ИЗГРЕВ-888")));
  assert.ok(afterCorrection.some(({ id }) => id === item.id));
  const repeated = await send("correction-repeat", correction);
  assert.match(repeated.text, /"autoMemoryCount":0/u);
  assert.match(repeated.text, /вече е записана/u);
  await send("correction-fresh-chat", "Кое правило за отговора помниш?");
  assert.match(JSON.stringify(calls.at(-1).body), /ИЗГРЕВ-888/u);
  const unknown = await send("correction-unknown", correction.replace("ЗОРА-527", "НЕПОЗНАТ-123"));
  assert.match(unknown.text, /"autoMemoryCount":0/u);
  assert.match(unknown.text, /Корекцията не е записана/u);

  process.env.AI_CORE_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  delete process.env.OPENAI_API_KEY;
  const second = await send("avatar-topic-recall", "Коя беше примамката?");
  assert.match(second.text, /"provider":"gemini"/u);
  assert.equal(calls.at(-1).host, "generativelanguage.googleapis.com");
  assert.match(JSON.stringify(calls.at(-1).body), /ЛИЧНА СПРАВКА.*червената примамка/u);
  await send("avatar-topic-continuation", "Продължи");
  assert.match(
    JSON.stringify(calls.at(-1).body),
    /ПОСЛЕДНО ПОТВЪРДЕНО РЕШЕНИЕ И ЧАКАЩО[\s\S]*червената примамка/u,
  );
  assert.match(
    JSON.stringify(calls.at(-1).body),
    /синята примамка[\s\S]*чака потвърждение/u,
  );
  const unrelated = await send("avatar-topic-unrelated", "Какво решихме за фотография?");
  assert.match(unrelated.text, /"provider":"gemini"/u);
  assert.doesNotMatch(JSON.stringify(calls.at(-1).body), /ЛИЧНА СПРАВКА ОТ ПРЕДИШНИ/iu);

  assert.equal(await deleteProfileMemory(item.id, who), true);
  await send("avatar-topic-after-delete", "Коя беше примамката?");
  assert.doesNotMatch(JSON.stringify(calls.at(-1).body), /червената примамка/iu);
  await saveWorkspaceState(who, { preferences: { memoryMode: "disabled" } });
  await send("avatar-topic-disabled", "Коя беше примамката?");
  assert.doesNotMatch(JSON.stringify(calls.at(-1).body), /NOVARIUM_TOPIC_MEMORY/u);
  await send("avatar-topic-disabled-continuation", "Продължи");
  assert.doesNotMatch(
    JSON.stringify(calls.at(-1).body),
    /червената примамка/u,
  );
});

test("without a model marker only exact known communication preferences are remembered", async (t) => {
  setMemorySuggestionStoreForTests(memorySuggestionStore());
  t.after(() => setMemorySuggestionStoreForTests(null));
  const provider = process.env.AI_CORE_PROVIDER;
  process.env.AI_CORE_PROVIDER = "openai";
  process.env.OPENAI_API_KEY = "test-openai-key";
  t.after(() => { process.env.AI_CORE_PROVIDER = provider; });

  const chatAs = (identity) => {
    const local = express();
    local.use(express.json());
    local.use("/chat", (req, _res, next) => { req.owner = identity; next(); },
      createPublicAiBudgetContext({ reserve: async () => "reservation", refund: async () => true }),
      chatRouter);
    return local;
  };
  const people = {
    owner: { id: "owner", login: "owner", role: "owner", memoryOwnerId: "decision-owner" },
    member: { id: "decision-member", role: "member", authProvider: "identity-platform",
      memoryOwnerId: "identity-platform:decision-member" },
  };
  const apps = { owner: chatAs(people.owner), member: chatAs(people.member) };

  let marker = "";
  let fail = false;
  let lastBody = "";
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(new URL(url).hostname, "api.openai.com");
    lastBody = String(options.body);
    if (fail) return Response.json({ error: { message: "Synthetic failure" } }, { status: 500 });
    return Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: "Разбрах." + marker }] }] });
  });
  let turn = 0;
  const send = async (who, message) => (await request(apps[who]).post("/chat/chat")
    .send({ sessionId: `${who}-decision-${++turn}`, message }).expect(200)).text;
  const stored = async (who) => (await findAutomaticAvatarMemories(
    people[who].memoryOwnerId, "Какви отговори предпочитам?")).map(({ fact }) => fact).sort();
  const noted = (note) => `\n[[NOVARIUM_TOPIC_MEMORY]]${note}[[/NOVARIUM_TOPIC_MEMORY]]`;
  const short = "Предпочитам кратки отговори";

  // Confirm-only (the default) and disabled never write.
  assert.match(await send("member", "Отговаряй ми кратко."), /"autoMemoryCount":0/u);
  await saveWorkspaceState(people.member.memoryOwnerId, { preferences: { memoryMode: "disabled" } });
  assert.match(await send("member", "Отговаряй ми кратко."), /"autoMemoryCount":0/u);
  assert.deepEqual(await stored("member"), []);

  for (const who of ["owner", "member"]) {
    await saveWorkspaceState(people[who].memoryOwnerId, { preferences: { memoryMode: "automatic" } });
  }

  // Unknown, compound, quoted, negated, opted out or merely similar text:
  // nothing is stored and no suggestion holds it.
  const refused = [
    "По принцип предпочитам да ползвам метадон.",
    "По принцип предпочитам кратки отговори имам рак.",
    "Предпочитам кратки отговори, защото имам рак.",
    "Предпочитам кратки отговори и това не искам в паметта.",
    "Не предпочитам кратки отговори.",
    "Предпочитам „кратки отговори“.",
    "> Предпочитам кратки отговори.",
    "Той каза: предпочитам кратки отговори.",
    "Предпочитам кратки отговори?",
    "Предпочитам кратки отговори. Не го запомняй.",
    "Решихме за проекта да ползваме Firestore.",
    "Предпочитам да рестартираш сървъра на проекта.",
  ];
  for (const message of refused) {
    assert.match(await send("member", message), /"autoMemoryCount":0/u, message);
  }
  assert.deepEqual(await stored("member"), []);
  const inbox = async (who) => (await listMemorySuggestions(people[who].memoryOwnerId))
    .filter(({ kind }) => kind === "conflict");
  assert.deepEqual(await inbox("member"), []);

  // A failed conversation stores nothing.
  fail = true;
  assert.doesNotMatch(await send("member", "Отговаряй ми кратко."), /"autoMemoryCount":1/u);
  fail = false;
  assert.deepEqual(await stored("member"), []);

  // The canonical fact is stored, once, with its source; wording is not kept.
  assert.match(await send("member", "Отговаряй ми кратко!"), /"autoMemoryCount":1/u);
  assert.match(await send("member", "Предпочитам кратките отговори."), /"autoMemoryCount":0/u);
  assert.deepEqual(await stored("member"), [short]);
  const [record] = await findAutomaticAvatarMemories(people.member.memoryOwnerId, short);
  assert.equal(record.sourceRefs[0].type, "conversation");
  assert.match(record.sourceRefs[0].id, /^member-decision-\d+$/u);
  assert.deepEqual(await stored("owner"), []);

  // Another value of the same slot waits for the person's choice.
  assert.match(await send("member", "Предпочитам подробни отговори."), /"autoMemoryCount":0/u);
  assert.deepEqual(await stored("member"), [short]);
  assert.equal((await inbox("member")).length, 1);

  assert.match(await send("owner", "По принцип предпочитам да ми отговаряш на английски."), /"autoMemoryCount":1/u);
  await send("owner", "Какви отговори предпочитам?");
  assert.match(lastBody, /ЛИЧНА СПРАВКА.*на английски език/u);
  assert.doesNotMatch(lastBody, /кратки отговори/u);
  await send("member", "Какви отговори предпочитам?");
  assert.match(lastBody, /ЛИЧНА СПРАВКА.*кратки отговори/u);
  assert.doesNotMatch(lastBody, /на английски език/u);

  // The validated model note still stores free decisions; opting out wins.
  const decision = "Реших за фотографията да снимам само с обектив 35 мм.";
  marker = noted(decision);
  assert.match(await send("owner", decision), /"autoMemoryCount":1/u);
  for (const message of [
    "Отговаряй ми ясно, не искам това в паметта.",
    "Предпочитам това да не се записва в паметта.",
    "Предпочитам да не споделям, че имам ХИВ.",
  ]) {
    marker = noted(message);
    assert.match(await send("member", message), /"autoMemoryCount":0/u, `marker: ${message}`);
  }
  // A broken marker does not hide an exact preference.
  marker = "\n[[NOVARIUM_TOPIC_MEMORY]]незавършен";
  assert.match(await send("member", "Предпочитам директни отговори."), /"autoMemoryCount":1/u);
});
