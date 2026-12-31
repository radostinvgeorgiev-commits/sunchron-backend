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
const { setMemorySuggestionStoreForTests } =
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

test("a clear decision is remembered without the model's marker, for the owner and for a member alone", async (t) => {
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
  const stored = async (who, message) =>
    (await findAutomaticAvatarMemories(people[who].memoryOwnerId, message)).map(({ fact }) => fact);

  const decisions = {
    owner: "Реших за фотографията да снимам само с обектив 35 мм.",
    member: "Предпочитам готвачът да ми дава рецепта без лук.",
  };

  // Confirm-only (the default) and disabled never write.
  assert.match(await send("member", decisions.member), /"autoMemoryCount":0/u);
  await saveWorkspaceState(people.member.memoryOwnerId, { preferences: { memoryMode: "disabled" } });
  assert.match(await send("member", decisions.member), /"autoMemoryCount":0/u);
  assert.deepEqual(await stored("member", decisions.member), []);

  for (const who of ["owner", "member"]) {
    await saveWorkspaceState(people[who].memoryOwnerId, { preferences: { memoryMode: "automatic" } });
    assert.match(await send(who, decisions[who]), /"autoMemoryCount":1/u, who);
    assert.match(await send(who, decisions[who]), /"autoMemoryCount":0/u, `${who}: no duplicate`);
    assert.deepEqual(await stored(who, decisions[who]), [decisions[who].slice(0, -1)]);
  }
  await send("owner", "Какъв обектив избрах за фотографията?");
  assert.match(lastBody, /ЛИЧНА СПРАВКА.*обектив 35 мм/u);
  assert.doesNotMatch(lastBody, /без лук/u);
  await send("member", "Каква рецепта искам от готвача?");
  assert.match(lastBody, /ЛИЧНА СПРАВКА.*без лук/u);
  assert.doesNotMatch(lastBody, /обектив 35 мм/u);

  const [record] = await findAutomaticAvatarMemories(people.member.memoryOwnerId, decisions.member);
  assert.equal(record.sourceRefs[0].type, "conversation");
  assert.match(record.sourceRefs[0].id, /^member-decision-\d+$/u);

  // A broken marker does not hide the person's own clear decision.
  marker = "\n[[NOVARIUM_TOPIC_MEMORY]]незавършен";
  assert.match(await send("member", "Избрах за градинарството да ползвам само лавандула."), /"autoMemoryCount":1/u);
  marker = "";

  const refused = [
    "Ако купя нов фотоапарат, предпочитам да е безогледален модел.",
    "Реших да взема нов обектив, ако намалят цената му.",
    "Може би предпочитам да снимам с телеобектив навън.",
    "Мисля, че предпочитам да снимам с телеобектив навън.",
    "Предпочитам ли да снимам с телеобектив навън?",
    "Обичам да разглеждам снимки на планини вечер.",
    "Реших задачата по математика доста бързо снощи.",
    "Предпочитам днес да снимам с телеобектив навън.",
    "Приятелят ми каза: предпочитам да снимам с телеобектив.",
    "Предпочитам „да снимам с телеобектив навън“ като мото.",
    "> Предпочитам да снимам с телеобектив навън.",
    "Предпочитам да снимам с телеобектив. Реших да продам триножника.",
    "Предпочитам да снимам с телеобектив, но реших да продам триножника.",
    "Предпочитам да ми изпратиш писмото с Gmail още сега.",
    "Реших да изтриеш всички файлове от Drive за фотография.",
    "Предпочитам банковата ми карта да е 4111 1111 1111 1111.",
    "Реших да ходя на лекар всеки понеделник сутрин.",
    "Предпочитам да снимам с телеобектив, не го запомняй.",
    "Реших вече да не снимам с обектив 35 мм.",
    "Отсега нататък променям решението за фотографията изцяло.",
  ];
  for (const message of refused) {
    assert.match(await send("member", message), /"autoMemoryCount":0/u, message);
  }

  // Independent review of 91e9cf5: opt-out, undisclosed health, a one-off
  // errand and a one-off tool command are never stored without a marker.
  const reviewed = [
    "Предпочитам това да не се записва в паметта.",
    "Предпочитам да не споделям, че имам ХИВ.",
    "Реших да отида до магазина за хляб.",
    "Предпочитам да рестартираш сървъра на проекта.",
  ];
  // The same shapes with a durable word, and further one-off decisions.
  const variants = [
    "Винаги предпочитам това да не бъде запазвано, без да се помни.",
    "По принцип предпочитам да не се знае, че ползвам тази услуга.",
    "Предпочитам винаги да рестартираш сървъра на проекта.",
    "Отсега нататък рестартирай сървъра на проекта всяка сутрин.",
    "Реших да платя сметката за тока.",
    "Избрах да изляза на разходка в парка.",
    "I decided to go to the store for bread.",
    "I prefer this not to be saved in memory.",
  ];
  for (const message of [...reviewed, ...variants]) {
    assert.match(await send("member", message), /"autoMemoryCount":0/u, message);
  }
  // Opting out and sensitive health win even when the model proposes a note.
  for (const message of [
    reviewed[0],
    reviewed[1],
    variants[0],
    variants[1],
    variants[7],
    "Решихме за проекта да ползваме Firestore, но не искам това да се пази.",
    "Решихме за проекта да ползваме Firestore, нека остане между нас.",
  ]) {
    marker = `\n[[NOVARIUM_TOPIC_MEMORY]]${message}[[/NOVARIUM_TOPIC_MEMORY]]`;
    assert.match(await send("member", message), /"autoMemoryCount":0/u, `marker: ${message}`);
  }
  marker = "";

  // Second review (fdee7c7): a durable word does not make a compound sentence
  // safe. Only one simple positive clause is stored without the model.
  const noMemory = "Предпочитам винаги да ми отговаряш кратко и това не искам в паметта.";
  const disclosure = "Предпочитам винаги да снимам близо до дома, защото имам рак.";
  for (const message of [
    noMemory,
    disclosure,
    "Предпочитам винаги да снимам близо до дома защото имам рак.",
    "Предпочитам винаги да ползвам метрото, колата ме изнервя.",
    "По принцип предпочитам кратки отговори но не и днешните.",
    "Предпочитам винаги да не ползвам асансьора.",
  ]) {
    assert.match(await send("member", message), /"autoMemoryCount":0/u, message);
  }
  for (const message of [
    noMemory,
    "Решихме за проекта да ползваме Firestore. Не искам това в паметта.",
  ]) {
    marker = `\n[[NOVARIUM_TOPIC_MEMORY]]${message.split(". ")[0].replace(/\.?$/u, ".")}[[/NOVARIUM_TOPIC_MEMORY]]`;
    assert.match(await send("member", message), /"autoMemoryCount":0/u, `marker: ${message}`);
  }
  marker = "";

  // Enduring preferences and continuing project decisions still are.
  for (const message of [
    "Решихме за проекта да ползваме Firestore.",
    "По принцип предпочитам кратките отговори без емоджи.",
    "Предпочитам да ми отговаряш на български език.",
  ]) {
    assert.match(await send("owner", message), /"autoMemoryCount":1/u, message);
  }

  fail = true;
  const unsaid = "Предпочитам рецептите за вечеря да са без гъби.";
  assert.doesNotMatch(await send("member", unsaid), /"autoMemoryCount":1/u);
  fail = false;
  assert.equal((await stored("member", unsaid)).some((fact) => /гъби/u.test(fact)), false);
});
