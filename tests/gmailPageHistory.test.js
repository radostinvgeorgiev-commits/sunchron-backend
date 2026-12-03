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
    if (String(url).includes("generativelanguage.googleapis.com")) {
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
  assert.deepEqual(pageTurnsKnownToServer(page, saved), [
    { role: "user", content: "a" },
    { role: "assistant", content: "Отговор едно." },
    { role: "user", content: "b" },
    { role: "assistant", content: "🎨 Направих картинка: кафе", page: true },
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

test("when the chat's saved turns cannot be read, the page's turns are used and nothing is saved", async (t) => {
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
  // The chat goes on with what the page shows, as before the read.
  assert.ok(JSON.stringify(claude[0].messages).includes("Иван"));
  // The writes still work, yet nothing of this turn was saved.
  assert.equal(documents.rows.size, 0);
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
