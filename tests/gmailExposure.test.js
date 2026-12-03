import assert from "node:assert/strict";
import test from "node:test";

import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import {
  GMAIL_EXPOSURE_COLLECTION,
  GmailExposureError,
  createGmailExposureService,
  gmailExposureDocumentId,
} from "../src/services/gmailExposureService.js";
import {
  GMAIL_RETENTION_MS,
  carryGmailData,
  markGmailDataRead,
  runInGmailTurnScope,
  withGmailTurnScope,
} from "../src/services/gmailRetentionService.js";
import {
  listConversationMessages,
  saveConversationTurn,
  saveImportedConversation,
} from "../src/services/memoryService.js";
import { createMcpRequestHandler } from "../src/services/mcpReadService.js";

// Another app (Claude, ChatGPT) keeps what it is shown of the person's mail
// in its own conversation and may send it back later: for 30 days after such
// a call, what it saves here ends with that mail (gmailExposureService.js).

const HOUR = 60 * 60 * 1000;
const START = Date.UTC(2026, 11, 5, 10, 0);

function clock(at = START) {
  const time = { now: at };
  return Object.assign(() => time.now, { set: (value) => (time.now = value) });
}

test("the ends are kept per person, rounded down to the hour, earliest first, and dropped when passed", async () => {
  const store = createLocalDocumentStore();
  const now = clock();
  const exposure = createGmailExposureService({ store, now });

  const freshEnd = START + GMAIL_RETENTION_MS;
  await exposure.record("owner-a", freshEnd + 17 * 60 * 1000);
  assert.equal(await exposure.earliestLiveEnd("owner-a"), freshEnd, "10:47 is kept as 10:00, never later");
  assert.equal(await exposure.earliestLiveEnd("owner-b"), null);

  // A saved reply shown again ends sooner: it comes first.
  const replyEnd = START + 3 * 24 * HOUR;
  await exposure.record("owner-a", replyEnd);
  await exposure.record("owner-a", replyEnd);
  assert.equal(await exposure.earliestLiveEnd("owner-a"), replyEnd);
  // An end that has passed is not kept.
  await exposure.record("owner-a", START - 1);

  now.set(replyEnd + 1);
  assert.equal(await exposure.earliestLiveEnd("owner-a"), freshEnd);
  // The next write drops the passed end.
  await exposure.record("owner-a", now() + 2 * HOUR);
  const row = await store.get(GMAIL_EXPOSURE_COLLECTION, gmailExposureDocumentId("owner-a"));
  assert.deepEqual(
    row.data.ends.map((end) => new Date(end).getTime()),
    [Math.floor((now() + 2 * HOUR) / HOUR) * HOUR, freshEnd],
  );
  assert.equal(new Date(row.data.expiresAt).getTime(), freshEnd);

  // An end within the hour that is already here is kept as it is.
  const soon = now() + 60 * 1000;
  await exposure.record("owner-c", soon);
  assert.equal(await exposure.earliestLiveEnd("owner-c"), soon);

  assert.deepEqual(await exposure.exportAll("owner-a"), {
    ends: [
      new Date(Math.floor((now() + 2 * HOUR) / HOUR) * HOUR).toISOString(),
      new Date(freshEnd).toISOString(),
    ],
  });
  await exposure.forget("owner-a");
  await exposure.forget("owner-a");
  assert.equal(await store.get(GMAIL_EXPOSURE_COLLECTION, gmailExposureDocumentId("owner-a")), null);
  assert.equal(await exposure.earliestLiveEnd("owner-a"), null);
});

test("two calls at once both keep their end", async () => {
  const store = createLocalDocumentStore();
  const exposure = createGmailExposureService({ store, now: clock() });
  const ends = [START + 5 * 24 * HOUR, START + 9 * 24 * HOUR, START + 30 * 24 * HOUR];
  await Promise.all(ends.map((end) => exposure.record("owner-a", end)));
  assert.deepEqual((await exposure.exportAll("owner-a")).ends, ends.map((end) => new Date(end).toISOString()));
});

test("after a call shows mail, what the app saves ends with it, its own messages too; another person's saves are not marked", async () => {
  const store = createLocalDocumentStore();
  const exposure = createGmailExposureService({ store, now: () => Date.now() });
  const before = Date.now();

  // search_gmail (or any call that reads the mail) shows it to the app.
  await withGmailTurnScope(() => exposure.guardCall("exposure-owner", async () => markGmailDataRead()));
  const end = await exposure.earliestLiveEnd("exposure-owner");
  assert.ok(end > before + GMAIL_RETENTION_MS - HOUR && end <= Date.now() + GMAIL_RETENTION_MS);

  // save_conversation: every message the app saves ends with that mail.
  const saved = await withGmailTurnScope(() =>
    exposure.guardCall("exposure-owner", () =>
      saveImportedConversation(
        {
          source: "claude",
          messages: [
            { role: "user", content: "Намери писмото от банката." },
            { role: "assistant", content: "Банката пише, че картата изтича." },
          ],
        },
        "exposure-owner",
      ),
    ),
  );
  assert.equal(saved.keptUntil, new Date(end).toISOString());
  const imported = await listConversationMessages(saved.sessionId, 20, "exposure-owner", { carryGmail: false });
  assert.equal(imported.length, 2);
  for (const message of imported) {
    assert.equal(message.gmailDerived, true, message.role);
    assert.equal(message.gmailExpiresAt, new Date(end).toISOString());
  }

  // A message the app sends to the assistant, and the reply, end with it too.
  await withGmailTurnScope(() =>
    exposure.guardCall("exposure-owner", () =>
      saveConversationTurn("mcp-exposure", "Банката пише, че картата изтича. Запиши задача.", "Записах задачата.", "exposure-owner"),
    ),
  );
  const turn = await listConversationMessages("mcp-exposure", 20, "exposure-owner", { carryGmail: false });
  assert.deepEqual(
    turn.map(({ role, gmailDerived, gmailExpiresAt }) => ({ role, gmailDerived, gmailExpiresAt })),
    [
      { role: "user", gmailDerived: true, gmailExpiresAt: new Date(end).toISOString() },
      { role: "assistant", gmailDerived: true, gmailExpiresAt: new Date(end).toISOString() },
    ],
  );

  // Another person, and a call outside any connector: nothing is marked.
  const other = await withGmailTurnScope(() =>
    exposure.guardCall("exposure-other", () =>
      saveImportedConversation({ source: "claude", messages: [{ role: "assistant", content: "Без поща." }] }, "exposure-other"),
    ),
  );
  assert.equal(other.keptUntil, undefined);
  const plain = await listConversationMessages(other.sessionId, 20, "exposure-other", { carryGmail: false });
  assert.equal(plain[0].gmailDerived, undefined);
  await runInGmailTurnScope(() =>
    saveConversationTurn("site-chat", "Здравей", "Здравей!", "exposure-owner"),
  );
  const site = await listConversationMessages("site-chat", 20, "exposure-owner", { carryGmail: false });
  assert.deepEqual(site.map(({ gmailDerived }) => gmailDerived), [undefined, undefined]);
});

test("a saved reply from Gmail that a call shows again is recorded with its own end", async () => {
  const store = createLocalDocumentStore();
  const exposure = createGmailExposureService({ store, now: () => Date.now() });
  // A chat reply made from Gmail ten days ago: twenty days are left.
  let replyEnd;
  await runInGmailTurnScope(async () => {
    markGmailDataRead();
    await saveConversationTurn("site-mail", "Какво ми писа Иван?", "Иван пита за срещата.", "readback-owner");
  });
  const [, reply] = await listConversationMessages("site-mail", 20, "readback-owner", { carryGmail: false });
  replyEnd = Date.parse(reply.gmailExpiresAt);

  // read_history through the connector shows it to the app.
  await withGmailTurnScope(() =>
    exposure.guardCall("readback-owner", () => listConversationMessages("site-mail", undefined, "readback-owner")),
  );
  assert.equal(await exposure.earliestLiveEnd("readback-owner"), Math.floor(replyEnd / HOUR) * HOUR);
});

test("every end a call shows is kept, not only the earliest: a fresh read next to read-back replies, and replies with different ends", async () => {
  const store = createLocalDocumentStore();
  const exposure = createGmailExposureService({ store, now: () => Date.now() });
  const owner = "many-ends-owner";
  const hour = (end) => Math.floor(end / HOUR) * HOUR;
  // One call reads back two saved replies made from Gmail, ending in 2 and
  // in 9 days (and one already over, which is not shown), and reads new mail.
  const replyEnds = [2, 9].map((days) => Date.now() + days * 24 * HOUR);
  const before = Date.now();
  await withGmailTurnScope(() =>
    exposure.guardCall(owner, async () => {
      carryGmailData([
        { role: "assistant", gmailDerived: true, gmailExpiresAt: new Date(replyEnds[1]) },
        { role: "assistant", gmailDerived: true, gmailExpiresAt: new Date(replyEnds[0]).toISOString() },
        { role: "assistant", gmailDerived: true, gmailExpiresAt: new Date(before - HOUR) },
        { role: "user", content: "без поща" },
      ]);
      markGmailDataRead();
    }),
  );
  const kept = (await exposure.exportAll(owner)).ends.map((end) => Date.parse(end));
  assert.deepEqual(kept.slice(0, 2), replyEnds.map(hour));
  assert.equal(kept.length, 3);
  assert.ok(kept[2] >= hour(before + GMAIL_RETENTION_MS) && kept[2] <= Date.now() + GMAIL_RETENTION_MS);
  // What the app saves now ends with the earliest of them; once that one has
  // passed, with the next, and so on.
  assert.equal(await exposure.earliestLiveEnd(owner), kept[0]);
  const later = createGmailExposureService({ store, now: () => kept[0] + 1 });
  assert.equal(await later.earliestLiveEnd(owner), kept[1]);
  const latest = createGmailExposureService({ store, now: () => kept[1] + 1 });
  assert.equal(await latest.earliestLiveEnd(owner), kept[2]);
});

test("a list of ends is kept in one write, without repeats or passed ones", async () => {
  const store = createLocalDocumentStore();
  const writes = [];
  const counting = { ...store, set: async (...args) => (writes.push(args), store.set(...args)) };
  const exposure = createGmailExposureService({ store: counting, now: clock() });
  const ends = [START + 3 * 24 * HOUR, START + 30 * 24 * HOUR, START + 3 * 24 * HOUR + 60 * 1000, START - 1];
  await exposure.record("list-owner", ends);
  assert.equal(writes.length, 1);
  assert.deepEqual((await exposure.exportAll("list-owner")).ends, [
    new Date(START + 3 * 24 * HOUR).toISOString(),
    new Date(START + 30 * 24 * HOUR).toISOString(),
  ]);
  await exposure.record("list-owner", [START + 30 * 24 * HOUR]);
  assert.equal(writes.length, 1, "nothing new, no write");
  await exposure.record("list-owner", []);
  assert.equal(writes.length, 1);
});

test("when the record cannot be read, the call saves nothing; when it cannot be kept, the mail is not handed over", async () => {
  const down = async () => {
    throw Object.assign(new Error("Firestore down"), { status: 503 });
  };
  const base = createLocalDocumentStore();
  const broken = { ...base, get: down };
  const exposure = createGmailExposureService({ store: broken, now: () => Date.now() });
  await assert.rejects(
    withGmailTurnScope(() =>
      exposure.guardCall("broken-owner", () =>
        saveImportedConversation({ source: "claude", messages: [{ role: "assistant", content: "Писмото." }] }, "broken-owner"),
      ),
    ),
    (error) => error.code === "CONVERSATION_HISTORY_UNREAD",
  );
  await assert.rejects(
    withGmailTurnScope(() =>
      exposure.guardCall("broken-owner", () => saveConversationTurn("mcp-broken", "Здравей", "Здравей!", "broken-owner")),
    ),
    (error) => error.code === "CONVERSATION_HISTORY_UNREAD",
  );
  // A call that saves nothing still answers.
  assert.equal(
    await withGmailTurnScope(() => exposure.guardCall("broken-owner", async () => "отговор")),
    "отговор",
  );

  const unwritable = { ...createLocalDocumentStore(), set: down };
  const keeper = createGmailExposureService({ store: unwritable, now: () => Date.now() });
  await assert.rejects(
    withGmailTurnScope(() =>
      keeper.guardCall("unwritable-owner", async () => {
        markGmailDataRead();
        return "писмата";
      }),
    ),
    GmailExposureError,
  );
});

test("through the connector: when the record cannot be kept after a call used the mail, the app is told an action may already be done", async () => {
  const unwritable = {
    ...createLocalDocumentStore(),
    set: async () => {
      throw Object.assign(new Error("Firestore down"), { status: 503 });
    },
  };
  const exposure = createGmailExposureService({ store: unwritable, now: () => Date.now() });
  const handle = createMcpRequestHandler({
    audit: async () => {},
    toolState: async () => "on",
    gmailExposure: () => exposure,
    // A confirmed send (googleDriveService.js marks any Gmail call).
    runAgentConversation: async () => {
      markGmailDataRead();
      return { sessionId: "mcp-agent", response: "Потвърдената NovariumAI задача е изпълнена: 1 операции." };
    },
  });
  const reply = await handle(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "talk_to_novarium", arguments: { message: "Потвърждавам" } } },
    "unwritable-owner",
    { role: "owner" },
  );
  assert.equal(reply.result, undefined);
  assert.equal(reply.error.code, -32000);
  assert.equal(reply.error.data.code, "GMAIL_EXPOSURE_UNAVAILABLE");
  assert.match(reply.error.message, /провери дали вече е направено, преди да го повториш/u);
  assert.doesNotMatch(reply.error.message, /временно не може/u);
});

test("through the connector: a call that reads the mail, then save_conversation, keeps the saved chat only until that mail's end", async () => {
  const store = createLocalDocumentStore();
  const exposure = createGmailExposureService({ store, now: () => Date.now() });
  const handle = createMcpRequestHandler({
    audit: async () => {},
    toolState: async () => "on",
    gmailExposure: () => exposure,
    // talk_to_novarium whose agent reads the mail (googleDriveService.js
    // marks the request the same way).
    runAgentConversation: async () => {
      markGmailDataRead();
      return { sessionId: "mcp-agent", response: "Банката пише, че картата изтича." };
    },
  });
  const call = (id, name, args) =>
    handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }, "connector-owner", {
      role: "owner",
    });

  const read = await call(1, "talk_to_novarium", { message: "Какво пише банката?" });
  assert.equal(read.error, undefined);
  const end = await exposure.earliestLiveEnd("connector-owner");
  assert.ok(Number.isFinite(end));

  const saved = await call(2, "save_conversation", {
    source: "claude",
    messages: [
      { role: "user", content: "Запиши разговора." },
      { role: "assistant", content: "Банката пише, че картата изтича." },
    ],
  });
  assert.equal(saved.error, undefined);
  const result = saved.result.structuredContent;
  assert.equal(result.keptUntil, new Date(end).toISOString());
  assert.match(saved.result.content[0].text, /Пази се до \d{4}-\d{2}-\d{2}/u);
  const messages = await listConversationMessages(result.sessionId, 20, "connector-owner", { carryGmail: false });
  assert.deepEqual(
    messages.map(({ gmailDerived, gmailExpiresAt }) => ({ gmailDerived, gmailExpiresAt })),
    [
      { gmailDerived: true, gmailExpiresAt: new Date(end).toISOString() },
      { gmailDerived: true, gmailExpiresAt: new Date(end).toISOString() },
    ],
  );
});

test("the cleanup removes a record once its last end has passed, and keeps one that just got a new end", async () => {
  const store = createLocalDocumentStore();
  const now = clock();
  const exposure = createGmailExposureService({ store, now });
  await exposure.record("ended-a", START + 2 * HOUR);
  await exposure.record("ended-b", START + 3 * HOUR);
  await exposure.record("live-c", START + 30 * 24 * HOUR);

  now.set(START + 4 * HOUR);
  assert.equal(await exposure.removeEnded({ limit: 1 }), 2, "two rounds of one");
  assert.equal(await store.get(GMAIL_EXPOSURE_COLLECTION, gmailExposureDocumentId("ended-a")), null);
  assert.equal(await store.get(GMAIL_EXPOSURE_COLLECTION, gmailExposureDocumentId("ended-b")), null);
  assert.notEqual(await store.get(GMAIL_EXPOSURE_COLLECTION, gmailExposureDocumentId("live-c")), null);
  assert.equal(await exposure.removeEnded(), 0);
});
