import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";

process.env.NODE_ENV = "test";
process.env.AI_CORE_PROVIDER = "claude";
process.env.ANTHROPIC_API_KEY = "test-anthropic-key";
process.env.OPENAI_API_KEY = "test-openai-key";
process.env.GEMINI_API_KEY = "test-gemini-key";
process.env.VERTEX_AI_ENABLED = "true";
process.env.VERTEX_AI_PROJECT_ID = "novarium-test";
delete process.env.ANTHROPIC_MODEL;

const { default: chatRouter, loadChatMemoryContext, pageTurnsKnownToServer } = await import(
  "../src/routes/chat.js"
);
const { createChatGptMcpRouter } = await import("../src/routes/chatGptMcpRouter.js");
const { createPublicAiBudgetContext } = await import("../src/services/publicAiBudget.js");
const { createFirestoreMemoryStore } = await import("../src/services/firestoreMemoryStore.js");
const {
  gmailCarryUnknownThisTurn,
  gmailDataInThisTurn,
  markGmailCarryUnknown,
  markGmailDataRead,
  runInGmailTurnScope,
} = await import("../src/services/gmailRetentionService.js");
const {
  listConversationMessages,
  saveConversationTurn,
  setFirestoreMemoryStoreForTests,
} = await import("../src/services/memoryService.js");
const { getImageGenerationService } = await import("../src/services/imageGenerationService.js");
const { getVideoGenerationService } = await import("../src/services/videoGenerationService.js");
const { getProductPlansService } = await import("../src/services/productPlansService.js");

const owner = { id: "owner", login: "owner", displayName: "Радко", role: "owner", memoryOwnerId: "page-owner" };
const MAIL_REPLY = "Писмо от Иван: договорът е 12 000 лв, подпис до петък.";
const QUESTION = { role: "user", content: "покажи пощата ми" };
const DAY = 24 * 60 * 60 * 1000;

// A small in-memory stand-in for the Firestore document store.
function fakeDocumentStore() {
  const rows = new Map();
  return {
    rows,
    async queryEqual(_collection, field, value, limit, { startAfterId } = {}) {
      const all = [...rows.values()]
        .filter((document) => document.data?.[field] === value)
        .sort((left, right) => left.id.localeCompare(right.id));
      const start = startAfterId ? all.findIndex(({ id }) => id === startAfterId) + 1 : 0;
      return all.slice(start, start + limit);
    },
    async query() {
      return [];
    },
    async get() {
      return null;
    },
    async commitOperations(operations) {
      for (const operation of operations) {
        if (operation.type === "delete") rows.delete(operation.id);
        else rows.set(operation.id, { id: operation.id, data: operation.data });
      }
    },
  };
}

function withMemoryStore(t) {
  const documents = fakeDocumentStore();
  const store = createFirestoreMemoryStore({ documentStore: documents });
  setFirestoreMemoryStoreForTests(store);
  t.after(() => setFirestoreMemoryStoreForTests(null));
  return { documents, store };
}

const replies = (documents, sessionId) =>
  [...documents.rows.values()]
    .map(({ data }) => data)
    .filter((data) => data.sessionId === sessionId && data.role === "assistant")
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));

// The chat route as server.js mounts it, for the owner.
function chatApp() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use(
    "/chat",
    (req, _res, next) => {
      req.owner = owner;
      next();
    },
    createPublicAiBudgetContext({ reserve: async () => "reservation", refund: async () => true }),
    chatRouter,
  );
  return app;
}

// Claude answers; every call to it is kept. The plain-words readers find no
// command; pictures and video are never made by the chat itself.
function stubClaude(t, reply = "Сумата е 12 000 лв.") {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const body = JSON.parse(options.body || "{}");
    if (String(url) === "https://api.openai.com/v1/responses") {
      return Response.json({ output_text: JSON.stringify({ action: "none" }) });
    }
    if (new URL(String(url)).hostname === "generativelanguage.googleapis.com") {
      const prompt = body.contents?.[0]?.parts?.map((part) => part.text || "").join("\n") || "";
      const text = prompt.includes("You read one message a person wrote")
        ? JSON.stringify({ action: "none" })
        : '{"calls":[]}';
      return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
    }
    assert.equal(String(url), "https://api.anthropic.com/v1/messages");
    calls.push(body);
    return Response.json({
      model: body.model,
      content: [{ type: "text", text: reply }],
      stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 10 },
    });
  });
  t.mock.method(getImageGenerationService(), "generate", async () => {
    throw new Error("the chat must not draw");
  });
  t.mock.method(getVideoGenerationService(), "generate", async () => {
    throw new Error("the chat must not make video");
  });
  const plans = getProductPlansService();
  t.mock.method(plans, "useFreeChat", async () => false);
  t.mock.method(plans, "usage", async () => ({ remaining: 10_000 }));
  return calls;
}

function doneEvent(text) {
  const match = text.match(/event: done\ndata: (.+)\n\n/u);
  assert.ok(match, text);
  return JSON.parse(match[1]);
}

// The person read their mail in this chat: the reply was saved with its end.
async function mailReplySaved(sessionId, reply = MAIL_REPLY) {
  await runInGmailTurnScope(async () => {
    markGmailDataRead();
    await saveConversationTurn(sessionId, QUESTION.content, reply, owner.memoryOwnerId);
  });
}

async function followUp(sessionId, recentHistory, message = "колко е сумата?") {
  return request(chatApp())
    .post("/chat/chat")
    .send({ sessionId, message, recentHistory })
    .expect(200);
}

test("only the page's answers that the chat's saved turns hold are vouched for", () => {
  const saved = [
    { role: "user", content: "a" },
    { role: "assistant", content: "  Отговор едно.  " },
  ];
  const page = [
    { role: "user", content: "a" },
    { role: "assistant", content: "Отговор едно." },
    { role: "user", content: "b" },
    { role: "assistant", content: "Отговор от писмо, което вече го няма." },
    { role: "assistant", content: "🎨 Направих картинка: кафе", page: true },
    { role: "system", content: "x" },
  ];
  // The picture line made from the answer that is gone goes with it.
  assert.deepEqual(pageTurnsKnownToServer(page, saved), [
    { role: "user", content: "a" },
    { role: "assistant", content: "Отговор едно." },
    { role: "user", content: "b" },
    { role: "system", content: "x" },
  ]);
  // A page line that is not one (several lines) is an answer like any other.
  assert.deepEqual(
    pageTurnsKnownToServer([{ role: "assistant", content: "🎨 ред\nвтори ред", page: true }], saved),
    [],
  );
  assert.deepEqual(pageTurnsKnownToServer(page.slice(0, 4), []), [page[0], page[2]]);
  assert.deepEqual(pageTurnsKnownToServer(undefined, saved), []);
});

test("a picture or clip line stays only when a saved answer still offers its description, or the person typed it", () => {
  const long = `Покана за рождения ден на Иван в събота от 18:00, ${"с торта и балони ".repeat(20)}край.`;
  const brief = `${Array.from(long.replace(/\s+/gu, " ").trim()).slice(0, 199).join("").trimEnd()}…`;
  const offer = [
    "Ето идеи:",
    "",
    "**Картинка 1:** Чаша кафе на   прозорец, утро",
    "",
    `**Видео:** ${long}`,
    "",
    "Следва: напиши „да“ и правя картинката и видеото.",
  ].join("\n");
  const saved = [
    { role: "user", content: "идеи" },
    { role: "assistant", content: offer },
  ];
  const card = [
    { role: "user", content: "🎨 Чаша кафе на прозорец, утро", page: true },
    { role: "assistant", content: "🎨 Нарисувах картинка: Чаша кафе на прозорец, утро", page: true },
    { role: "assistant", content: "🎨 Image dessinée : Чаша кафе на прозорец, утро", page: true },
    { role: "user", content: `🎬 ${brief}`, page: true },
    { role: "assistant", content: `🎬 Направих видео: ${brief}`, page: true },
  ];
  assert.deepEqual(pageTurnsKnownToServer(card, saved), card);
  // Once that answer is gone (Google disconnected, its 30 days over), so are
  // the lines made from it, and with no saved turn read none of them stays.
  assert.deepEqual(pageTurnsKnownToServer(card, saved.slice(0, 1)), []);
  assert.deepEqual(pageTurnsKnownToServer(card, []), []);
  // A description no answer wrote, or one changed on the way, is not vouched for.
  const other = [
    { role: "user", content: "🎨 Чаша чай на прозорец, утро", page: true },
    { role: "assistant", content: "🎨 Чаша кафе на прозорец, утро", page: true },
    { role: "assistant", content: `🎨 ${"Дълги думи без двоеточие ".repeat(3)}: Чаша кафе на прозорец, утро`, page: true },
  ];
  assert.deepEqual(pageTurnsKnownToServer(other, saved), []);
  // What the person typed in the box stays: their own words.
  const typed = [
    { role: "user", content: "🎨 Залез над морето", page: true, typed: true },
    { role: "assistant", content: "🎨 Нарисувах картинка: Залез над морето", page: true, typed: true },
  ];
  assert.deepEqual(pageTurnsKnownToServer(typed, []), typed);
  // A picture the server started itself from the person's words is vouched
  // for by the saved reply that started it (its mediaStarted).
  const started = [
    { role: "user", content: "🎨 Рижа котка на прозорец, акварел", page: true },
    { role: "assistant", content: "🎨 Нарисувах картинка: Рижа котка на прозорец, акварел", page: true },
  ];
  const startedBy = [
    { role: "user", content: "нарисувай ми котка" },
    { role: "assistant", content: "Правя картинката. Отнема до половин минута.", mediaStarted: ["Рижа котка на прозорец, акварел"] },
  ];
  assert.deepEqual(pageTurnsKnownToServer(started, startedBy), started);
  assert.deepEqual(pageTurnsKnownToServer(started, startedBy.slice(0, 1)), []);
  // Counted as the page counts its brief: a description of 250 emoji is cut
  // to 200 characters and its lines are still page lines, so they need the
  // answer that offered them; a line marked as the page's that is not shaped
  // like one is left out, unless the person typed it.
  const emoji = Array.from({ length: 250 }, () => "😀").join("");
  const emojiBrief = `${Array.from(emoji).slice(0, 199).join("")}…`;
  const emojiLines = [
    { role: "user", content: `🎨 ${emojiBrief}`, page: true },
    { role: "assistant", content: `🎨 Нарисувах картинка: ${emojiBrief}`, page: true },
  ];
  assert.deepEqual(pageTurnsKnownToServer(emojiLines, []), []);
  assert.deepEqual(
    pageTurnsKnownToServer(emojiLines, [{ role: "assistant", content: `**Картинка 1:** ${emoji}` }]),
    emojiLines,
  );
  const odd = [
    { role: "user", content: "🎨 два\nреда", page: true },
    { role: "user", content: `🎨 ${"а".repeat(500)}`, page: true },
    { role: "user", content: "без знак", page: true },
  ];
  assert.deepEqual(pageTurnsKnownToServer(odd, saved), []);
  assert.deepEqual(
    pageTurnsKnownToServer(odd.map((line) => ({ ...line, typed: true })), []),
    odd.map((line) => ({ ...line, typed: true })),
  );
});

test("a Gmail reply deleted when Google was disconnected, still on the page, is not sent to the model again", async (t) => {
  const { documents, store } = withMemoryStore(t);
  const claude = stubClaude(t);
  await mailReplySaved("page-disconnect");
  assert.equal((await store.deleteGmailConversationDocuments(owner.memoryOwnerId)).deleted, 1);

  const response = await followUp("page-disconnect", [QUESTION, { role: "assistant", content: MAIL_REPLY }]);
  assert.equal(doneEvent(response.text).ok, true);
  assert.equal(claude.length, 1);
  assert.equal(JSON.stringify(claude[0]).includes("Иван"), false, "the mail is not sent again");
  // The person's own question stays.
  assert.ok(JSON.stringify(claude[0].messages).includes(QUESTION.content));
  const [saved] = replies(documents, "page-disconnect");
  assert.equal(saved.content, "Сумата е 12 000 лв.");
  assert.equal(saved.gmailDerived, undefined, "not made from mail");
});

test("an expired Gmail reply, or one never saved, still on the page is not sent to the model", async (t) => {
  const { documents } = withMemoryStore(t);
  const claude = stubClaude(t);
  await mailReplySaved("page-expired");
  for (const row of documents.rows.values()) {
    if (row.data.gmailDerived) row.data.gmailExpiresAt = new Date(Date.now() - 1_000);
  }
  await followUp("page-expired", [QUESTION, { role: "assistant", content: MAIL_REPLY }]);
  // The save of the mail reply failed: the page shows it, the chat has none.
  await followUp("page-unsaved", [QUESTION, { role: "assistant", content: MAIL_REPLY }]);
  assert.equal(claude.length, 2);
  for (const call of claude) assert.equal(JSON.stringify(call).includes("Иван"), false);
  assert.deepEqual(
    [...replies(documents, "page-expired"), ...replies(documents, "page-unsaved")].map(({ gmailDerived }) => gmailDerived),
    [undefined, undefined],
  );
});

test("picture lines made from a Gmail reply go with it: deleted on disconnect or over their end, they reach no model", async (t) => {
  const { documents, store } = withMemoryStore(t);
  const claude = stubClaude(t);
  const offer = [
    "Писмо от Иван: покана за събота.",
    "",
    "**Картинка 1:** Покана от Иван Петров, ул. Шипка 5, събота 18:00",
    "",
    "Следва: напиши „да“ и правя картинката.",
  ].join("\n");
  const lines = [
    QUESTION,
    { role: "assistant", content: offer },
    { role: "user", content: "🎨 Покана от Иван Петров, ул. Шипка 5, събота 18:00", page: true },
    { role: "assistant", content: "🎨 Нарисувах картинка: Покана от Иван Петров, ул. Шипка 5, събота 18:00", page: true },
  ];

  // While the reply is saved, its lines are the chat's context and the next
  // reply ends with it.
  await mailReplySaved("page-card-live", offer);
  await followUp("page-card-live", lines, "какво направихме досега?");
  assert.ok(JSON.stringify(claude[0].messages).includes("Шипка 5"));
  const [liveMail, liveNext] = replies(documents, "page-card-live");
  assert.equal(liveNext.gmailDerived, true);
  assert.equal(liveNext.gmailExpiresAt.getTime(), liveMail.gmailExpiresAt.getTime());

  // Google disconnected: the reply is deleted, and its picture lines on the
  // page are not sent either.
  await mailReplySaved("page-card-gone", offer);
  assert.equal((await store.deleteGmailConversationDocuments(owner.memoryOwnerId)).deleted, 3);
  await followUp("page-card-gone", lines, "какво направихме досега?");
  assert.equal(JSON.stringify(claude[1]).includes("Шипка"), false, "the mail is not sent again");
  assert.ok(JSON.stringify(claude[1].messages).includes("какво направихме досега?"));
  const [gone] = replies(documents, "page-card-gone");
  assert.equal(gone.gmailDerived, undefined, "not made from mail");

  // Over its end, the same.
  await mailReplySaved("page-card-old", offer);
  for (const row of documents.rows.values()) {
    if (row.data.sessionId === "page-card-old" && row.data.gmailDerived) {
      row.data.gmailExpiresAt = new Date(Date.now() - 1_000);
    }
  }
  await followUp("page-card-old", lines, "какво направихме досега?");
  assert.equal(JSON.stringify(claude[2]).includes("Шипка"), false);

  // What the person typed in the box stays theirs.
  await followUp("page-card-typed", [
    { role: "user", content: "🎨 Залез над морето", page: true, typed: true },
    { role: "assistant", content: "🎨 Нарисувах картинка: Залез над морето", page: true, typed: true },
  ], "и още една");
  assert.ok(JSON.stringify(claude[3].messages).includes("Залез над морето"));
});

// „Нарисувай ми котка“: the server starts the picture from the person's
// words; its description is kept with that reply, so the page's lines for it
// are the chat's context while the reply is kept, and go with it.
test("a picture started from the person's words keeps its page lines while the reply that started it is kept", async (t) => {
  const { documents } = withMemoryStore(t);
  const PICTURE = "Рижа котка на прозорец, акварел, топла светлина";
  const blank = {
    action: "none", recipient: "", recipientName: "", subject: "", body: "", title: "", date: "", time: "",
    query: "", contactName: "", contactEmail: "", contactPhone: "", taskText: "", taskDate: "", picture: "",
    durationMinutes: 0,
  };
  const claude = [];
  const reader = [];
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const body = JSON.parse(options.body || "{}");
    if (String(url) === "https://api.openai.com/v1/responses") {
      return Response.json({ output_text: JSON.stringify({ action: "none" }) });
    }
    if (new URL(String(url)).hostname === "generativelanguage.googleapis.com") {
      const prompt = body.contents?.[0]?.parts?.map((part) => part.text || "").join("\n") || "";
      if (prompt.includes("You read one message a person wrote") && body.generationConfig?.responseMimeType) {
        reader.push(prompt);
        const answer = prompt.includes("нарисувай ми котка") && reader.length === 1
          ? { ...blank, action: "image.make", picture: PICTURE }
          : blank;
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] });
      }
      return Response.json({ candidates: [{ content: { parts: [{ text: '{"calls":[]}' }] } }] });
    }
    assert.equal(String(url), "https://api.anthropic.com/v1/messages");
    claude.push(body);
    return Response.json({
      model: body.model,
      content: [{ type: "text", text: "Радвам се, че ти харесва." }],
      stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 10 },
    });
  });
  const plans = getProductPlansService();
  t.mock.method(plans, "useFreeChat", async () => false);
  t.mock.method(plans, "usage", async () => ({ remaining: 10_000 }));

  const first = await request(chatApp())
    .post("/chat/chat")
    .send({ sessionId: "page-started", message: "нарисувай ми котка", recentHistory: [] })
    .expect(200);
  const done = doneEvent(first.text);
  assert.equal(done.mode, "plain-words-media");
  assert.equal(done.media.items[0].prompt, PICTURE);
  const [startedReply] = replies(documents, "page-started");
  assert.deepEqual(startedReply.mediaStarted, [PICTURE]);
  const [, listed] = await listConversationMessages("page-started", undefined, owner.memoryOwnerId);
  assert.deepEqual(listed.mediaStarted, [PICTURE]);

  const lines = [
    { role: "user", content: "нарисувай ми котка" },
    { role: "assistant", content: startedReply.content },
    { role: "user", content: `🎨 ${PICTURE}`, page: true },
    { role: "assistant", content: `🎨 Нарисувах картинка: ${PICTURE}`, page: true },
  ];
  await followUp("page-started", lines, "благодаря, хубава е");
  assert.ok(JSON.stringify(claude.at(-1).messages).includes(PICTURE), "the model knows what was drawn");
  // The words reader reads only a message with words of an action.
  const readBefore = reader.length;
  await followUp("page-started", lines, "нарисувай я пак, но по-ярка");
  assert.equal(reader.length, readBefore + 1);
  assert.ok(reader.at(-1).includes(PICTURE), "the words reader knows it too");

  // Once the reply that started it is gone, its lines go too.
  for (const [id, row] of documents.rows) {
    if (row.data.sessionId === "page-started") documents.rows.delete(id);
  }
  await followUp("page-started", lines, "благодаря, хубава е");
  assert.equal(JSON.stringify(claude.at(-1).messages).includes(PICTURE), false);
  await followUp("page-started", lines, "нарисувай я пак, но по-ярка");
  assert.equal(reader.at(-1).includes(PICTURE), false);
});

test("a saved Gmail reply on the page is sent, and the reply after it ends with it, never later", async (t) => {
  const { documents } = withMemoryStore(t);
  const claude = stubClaude(t);
  await mailReplySaved("page-kept");
  const [mail] = replies(documents, "page-kept");
  // An older end than a fresh 30 days, as for a reply read days ago.
  mail.gmailExpiresAt = new Date(Date.now() + 3 * DAY);

  await followUp("page-kept", [QUESTION, { role: "assistant", content: MAIL_REPLY }]);
  assert.ok(JSON.stringify(claude[0].messages).includes("Иван"), "the saved mail reply is the chat's context");
  const [, next] = replies(documents, "page-kept");
  assert.equal(next.gmailDerived, true);
  assert.equal(next.gmailExpiresAt.getTime(), mail.gmailExpiresAt.getTime());
});

test("when the chat's saved turns cannot be read, only the person's own words of the page are used and nothing is saved", async (t) => {
  const documents = fakeDocumentStore();
  const store = createFirestoreMemoryStore({ documentStore: documents });
  setFirestoreMemoryStoreForTests({
    ...store,
    listConversationSessionDocuments: async () => {
      throw new Error("Firestore read down");
    },
  });
  t.after(() => setFirestoreMemoryStoreForTests(null));
  const claude = stubClaude(t);
  const originalError = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = originalError;
  });

  const response = await followUp("page-unread", [QUESTION, { role: "assistant", content: MAIL_REPLY }]);
  const done = doneEvent(response.text);
  assert.equal(done.memoryAvailable, false);
  assert.equal(done.conversationPersisted, false);
  assert.equal(done.warningCode, "CONVERSATION_NOT_SAVED");
  // The chat goes on with the person's own words; the page's answers cannot
  // be vouched for, so none of them is sent.
  assert.ok(JSON.stringify(claude[0].messages).includes(QUESTION.content));
  assert.equal(JSON.stringify(claude[0]).includes("Иван"), false);
  // The writes still work, yet nothing of this turn was saved.
  assert.equal(documents.rows.size, 0);
});

test("when only profile memory cannot be read, the turn is saved and the page is still checked against the saved turns", async (t) => {
  const documents = fakeDocumentStore();
  const store = createFirestoreMemoryStore({ documentStore: documents });
  setFirestoreMemoryStoreForTests({
    ...store,
    listProfileDocuments: async () => {
      throw new Error("Firestore profile read down");
    },
  });
  t.after(() => setFirestoreMemoryStoreForTests(null));
  const claude = stubClaude(t);
  const originalError = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = originalError;
  });

  // An ordinary chat: saved as usual.
  const plain = doneEvent((await followUp("profile-down", [], "как върви?")).text);
  assert.equal(plain.memoryAvailable, false);
  assert.equal(plain.conversationPersisted, true);
  assert.equal(replies(documents, "profile-down").length, 1);

  // A Gmail reply that is gone is still not sent from the page.
  await followUp("profile-down-gone", [QUESTION, { role: "assistant", content: MAIL_REPLY }]);
  assert.equal(JSON.stringify(claude[1]).includes("Иван"), false);

  // A live Gmail reply is the context, and the reply after it ends with it.
  await mailReplySaved("profile-down-live");
  const [mail] = replies(documents, "profile-down-live");
  mail.gmailExpiresAt = new Date(Date.now() + 3 * DAY);
  await followUp("profile-down-live", [QUESTION, { role: "assistant", content: MAIL_REPLY }]);
  assert.ok(JSON.stringify(claude[2].messages).includes("Иван"));
  const [, next] = replies(documents, "profile-down-live");
  assert.equal(next.gmailDerived, true);
  assert.equal(next.gmailExpiresAt.getTime(), mail.gmailExpiresAt.getTime());
});

test("the mark for an unread chat refuses the save and closes the note gates, only in its own request", async () => {
  await runInGmailTurnScope(async () => {
    assert.equal(gmailCarryUnknownThisTurn(), false);
    assert.equal(gmailDataInThisTurn(), false);
    markGmailCarryUnknown();
    assert.equal(gmailCarryUnknownThisTurn(), true);
    assert.equal(gmailDataInThisTurn(), true, "no lasting note");
    await assert.rejects(
      saveConversationTurn("s-unknown", "въпрос", "отговор", "owner-unknown"),
      { code: "CONVERSATION_HISTORY_UNREAD" },
    );
  });
  // Outside a request nothing is marked.
  markGmailCarryUnknown();
  assert.equal(gmailCarryUnknownThisTurn(), false);
  await runInGmailTurnScope(async () => {
    assert.equal(gmailCarryUnknownThisTurn(), false, "a new request starts clean");
  });
});

// An offer of pictures and video, in a reply made from the person's mail.
const MAIL_OFFER = [
  "Иван пита за реклама на кафенето.",
  "",
  "**Картинка 1:** Чаша кафе на дървена маса, сутрешна светлина, квадратен формат",
  "",
  "Следва: напиши „да“ и правя картинката.",
].join("\n");

test("a short yes to pictures offered in a reply made from Gmail is saved with that reply's end", async (t) => {
  const { documents } = withMemoryStore(t);
  const claude = stubClaude(t);
  await mailReplySaved("page-mail-offer", MAIL_OFFER);
  const [mail] = replies(documents, "page-mail-offer");
  mail.gmailExpiresAt = new Date(Date.now() + 5 * DAY);

  const response = await request(chatApp())
    .post("/chat/chat")
    .send({
      sessionId: "page-mail-offer",
      message: "да",
      recentHistory: [QUESTION, { role: "assistant", content: MAIL_OFFER }],
      mediaCard: { made: [] },
    })
    .expect(200);
  assert.equal(doneEvent(response.text).mode, "media-yes");
  assert.equal(claude.length, 0);
  const [, yesReply] = replies(documents, "page-mail-offer");
  assert.equal(yesReply.gmailDerived, true);
  assert.equal(yesReply.gmailExpiresAt.getTime(), mail.gmailExpiresAt.getTime());
});

test("an offer only on the page, its reply deleted on disconnect, starts nothing", async (t) => {
  const { documents, store } = withMemoryStore(t);
  const claude = stubClaude(t, "Кое да направя?");
  await mailReplySaved("page-gone-offer", MAIL_OFFER);
  await store.deleteGmailConversationDocuments(owner.memoryOwnerId);

  const response = await request(chatApp())
    .post("/chat/chat")
    .send({
      sessionId: "page-gone-offer",
      message: "да",
      recentHistory: [QUESTION, { role: "assistant", content: MAIL_OFFER }],
      mediaCard: { made: [] },
    })
    .expect(200);
  const done = doneEvent(response.text);
  assert.notEqual(done.mode, "media-yes");
  assert.equal("media" in done, false);
  assert.equal(claude.length, 1);
  assert.equal(JSON.stringify(claude[0]).includes("Чаша кафе"), false);
  assert.equal(replies(documents, "page-gone-offer")[0].gmailDerived, undefined);
});

test("„Съвет“ never gets the chat's turns, so it does not carry a Gmail reply's end", async (t) => {
  withMemoryStore(t);
  await mailReplySaved("council-chat");
  await runInGmailTurnScope(async () => {
    const { history } = await loadChatMemoryContext({
      explicitMemoryIntent: false,
      sessionId: "council-chat",
      ownerId: owner.memoryOwnerId,
      listMemories: async () => [],
      // What the route passes for a Council request.
      listMessages: (id, limit, ownerId) => listConversationMessages(id, limit, ownerId, { carryGmail: false }),
    });
    assert.equal(history.length, 2);
    assert.equal(gmailDataInThisTurn(), false);
  });
});

test("the route reads a Council request's chat without carrying the Gmail end", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../src/routes/chat.js", import.meta.url), "utf8");
  assert.match(
    source,
    /: councilRequested\s*\?\s*\{[\s\S]{0,200}listMessages: \(id, limit, owner\) =>\s*listConversationMessages\(id, limit, owner, \{ carryGmail: false \}\)/u,
  );
});

test("the ChatGPT connector's answer after a saved Gmail reply ends with that reply", async (t) => {
  const { documents } = withMemoryStore(t);
  const sessionId = "chatgpt-12345678-1234-1234-1234-123456789abc";
  await mailReplySaved(sessionId);
  const [mail] = replies(documents, sessionId);
  const app = express();
  app.use(express.json());
  // Mounted without a request scope of its own: the tool makes one.
  app.use(
    "/mcp/chatgpt",
    createChatGptMcpRouter({
      env: { ...process.env, AI_CORE_PROVIDER: "openai", OPENAI_API_KEY: "fixture-openai-not-a-secret", VERTEX_AI_ENABLED: "false" },
      verify: () => ({ id: "m", memoryOwnerId: owner.memoryOwnerId, role: "member" }),
      assertGrant: async () => {},
      budget: (_req, _res, next) => next(),
      ask: async () => "Иван чака 12 000 лв до петък.",
    }),
  );
  await request(app)
    .post("/mcp/chatgpt")
    .set("Authorization", "Bearer stand-in")
    .send({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "ask_novarium", arguments: { question: "колко?", sessionId } },
    })
    .expect(200);
  const [, answer] = replies(documents, sessionId);
  assert.equal(answer.content, "Иван чака 12 000 лв до петък.");
  assert.equal(answer.gmailDerived, true);
  assert.equal(answer.gmailExpiresAt.getTime(), mail.gmailExpiresAt.getTime());
  assert.equal(gmailDataInThisTurn(), false, "nothing leaks out of the call");
});
