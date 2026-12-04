import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  ADDON_CATALOG_COLLECTION,
  ADDON_CATALOG_ID,
  ADDON_COLLECTION,
  authorKey,
  createAddonService,
} from "../src/services/addonService.js";
import { executeAvatarDriveCommand, exportAvatarDriveFolder } from "../src/services/avatarDriveCommands.js";
import {
  AVATAR_LINK_COLLECTION,
  createAvatarLinkService,
  isAvatarLinkToken,
} from "../src/services/avatarLinkService.js";
import { CLAUDE_WORK_COLLECTION, createClaudeWorkService } from "../src/services/claudeWorkService.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import { createPersonalTodoService } from "../src/services/personalTodoService.js";
import { createToolSwitchService } from "../src/services/toolSwitchService.js";

// The data copy (accountDataService.js) reads these six stores. Each read
// gives only the asked person's data, as plain JSON, with no token and no
// internal key. Every test has two people, and only one person's data comes.

const NOW = 1_764_000_000_000;
const plain = (value) => JSON.parse(JSON.stringify(value));
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const GREETING = "function run(input) { return `Здравей, ${input}!`; }";

test("personal todos: the copy has every item of that person, open and done, with its fields", async () => {
  const store = createLocalDocumentStore();
  let next = 0;
  const todos = createPersonalTodoService({ store, now: () => NOW, createId: () => `t${(next += 1)}` });
  await todos.add("maria", [{ text: "Плати тока", due: "2026-12-05" }, "Купи хляб"]);
  await todos.add("ivan", "Обади се на мама");
  await todos.setDone("maria", "t2", true);

  const copy = await todos.list("maria");
  assert.deepEqual(copy, [
    { id: "t1", text: "Плати тока", due: "2026-12-05", done: false, createdAt: NOW },
    { id: "t2", text: "Купи хляб", done: true, createdAt: NOW, doneAt: NOW },
  ]);
  assert.deepEqual(plain(copy), copy);
  assert.equal(JSON.stringify(copy).includes("Обади се на мама"), false);
  assert.deepEqual(await todos.list("nobody"), []);
});

test("add-ons: the copy has the person's own add-ons and their store copies, never the author key", async () => {
  const store = createLocalDocumentStore();
  let next = 0;
  const addons = createAddonService({ store, now: () => NOW, createId: () => `a${(next += 1)}` });
  const { item: greeting } = await addons.save("maria", {
    name: "Поздрав",
    description: "Казва здравей",
    code: GREETING,
    dataUrl: "https://example.com/data?q={input}",
  });
  const { item: letters } = await addons.save("maria", {
    kind: "skill",
    name: "Писма",
    description: "Учтиви писма",
    instructions: "Пиши учтиво.",
  });
  await addons.save("maria", { kind: "connector", name: "Времето", mcpUrl: "https://weather.example.com/mcp" });
  await addons.submit("maria", greeting.id);
  await addons.approve(greeting.id, "Добре е.");
  await addons.submit("maria", letters.id);
  const { item: other } = await addons.save("ivan", { name: "Чужда", code: GREETING });
  await addons.submit("ivan", other.id);
  // A store copy is the person's only by the exact author key: not by a key
  // that starts the same, and not by an id alone.
  const catalog = (await store.get(ADDON_CATALOG_COLLECTION, ADDON_CATALOG_ID)).data;
  await store.set(ADDON_CATALOG_COLLECTION, ADDON_CATALOG_ID, {
    ...catalog,
    pending: [
      ...catalog.pending,
      { id: "near", authorKey: authorKey("maria").slice(0, 40), name: "Близък ключ" },
      { id: "a1", name: "Без ключ" },
    ],
  });
  const before = [
    await store.get(ADDON_COLLECTION, authorKey("maria")),
    await store.get(ADDON_CATALOG_COLLECTION, ADDON_CATALOG_ID),
  ];

  const copy = await addons.exportAll("maria");
  const empty = { code: "", dataUrl: "", instructions: "", mcpUrl: "" };
  const greetingContent = {
    ...empty,
    id: "a1",
    kind: "code",
    name: "Поздрав",
    description: "Казва здравей",
    code: GREETING,
    dataUrl: "https://example.com/data?q={input}",
  };
  const lettersContent = {
    ...empty,
    id: "a2",
    kind: "skill",
    name: "Писма",
    description: "Учтиви писма",
    instructions: "Пиши учтиво.",
  };
  assert.deepEqual(copy, {
    addons: [
      {
        ...empty,
        id: "a3",
        kind: "connector",
        name: "Времето",
        description: "",
        mcpUrl: "https://weather.example.com/mcp",
        status: "draft",
        published: false,
        reviewNote: "",
        createdAt: NOW,
        updatedAt: NOW,
      },
      { ...lettersContent, status: "pending", published: false, reviewNote: "", createdAt: NOW, updatedAt: NOW },
      { ...greetingContent, status: "public", published: true, reviewNote: "Добре е.", createdAt: NOW, updatedAt: NOW },
    ],
    submitted: [
      { ...lettersContent, status: "pending", submittedAt: NOW, approvedAt: null, updatedAt: null },
      { ...greetingContent, status: "public", submittedAt: null, approvedAt: NOW, updatedAt: NOW },
    ],
  });
  assert.deepEqual(plain(copy), copy);
  const text = JSON.stringify(copy);
  assert.equal(text.includes(authorKey("maria").slice(0, 40)), false);
  assert.equal(text.includes("authorKey"), false);
  for (const foreign of ["Чужда", "Близък ключ", "Без ключ"]) assert.equal(text.includes(foreign), false, foreign);
  // Reading changes nothing.
  assert.deepEqual(
    [await store.get(ADDON_COLLECTION, authorKey("maria")), await store.get(ADDON_CATALOG_COLLECTION, ADDON_CATALOG_ID)],
    before,
  );

  const ivan = await addons.exportAll("ivan");
  assert.deepEqual(ivan.addons.map((row) => [row.id, row.status]), [["a4", "pending"]]);
  assert.deepEqual(ivan.submitted.map((row) => [row.id, row.status]), [["a4", "pending"]]);
  assert.deepEqual(await addons.exportAll("nobody"), { addons: [], submitted: [] });
});

test("„Питай моя аватар“: the copy has the card, shared lines, state and the day's count, never the token", async () => {
  const store = createLocalDocumentStore();
  const TOKEN = "T".repeat(32);
  const tokens = [TOKEN, "I".repeat(32)];
  const links = createAvatarLinkService({
    store,
    newToken: () => tokens.shift(),
    askAi: async () => "От 9 до 17 ч.",
    now: () => Date.parse("2026-12-03T10:00:00Z"),
  });
  await links.save("maria", { name: "Мария", intro: "счетоводител", knowledge: "Работя от 9 до 17 ч." });
  await links.share("maria", { fact: "Обичам котки" });
  await links.save("ivan", { name: "Иван", knowledge: "Пишете ми по имейл." });
  await links.ask(TOKEN, { question: "Кога работиш?" });

  const copy = await links.exportAll("maria");
  assert.deepEqual(copy, {
    name: "Мария",
    intro: "счетоводител",
    knowledge: "Работя от 9 до 17 ч.\n• Обичам котки",
    sharedLines: ["• Обичам котки"],
    active: true,
    createdAt: "2026-12-03T10:00:00.000Z",
    visitorQuestions: { day: "2026-12-03", count: 1 },
  });
  assert.deepEqual(plain(copy), copy);
  const text = JSON.stringify(copy);
  assert.equal(text.includes(TOKEN), false);
  assert.doesNotMatch(text, /owner-[0-9a-f]{40}/u);
  assert.equal(text.includes("Иван"), false);

  // A stopped link: its text stays in the copy; the link and its count do not.
  await links.stop("maria");
  assert.deepEqual(await links.exportAll("maria"), { ...copy, active: false, visitorQuestions: null });
  assert.equal((await links.exportAll("ivan")).name, "Иван");
  assert.equal((await links.exportAll("ivan")).visitorQuestions, null);
  assert.equal(await links.exportAll("nobody"), null);
  await links.forget("maria");
  assert.equal(await links.exportAll("maria"), null);
});

test("„Питай моя аватар“: a person's own record never opens as a link, after „Спри“ or with only „Сподели“", async () => {
  const store = createLocalDocumentStore();
  const TOKEN = "T".repeat(32);
  const asked = [];
  const links = createAvatarLinkService({
    store,
    newToken: () => TOKEN,
    askAi: async ({ input }) => {
      asked.push(input);
      return "От 9 до 17 ч.";
    },
    now: () => Date.parse("2026-12-03T10:00:00Z"),
  });
  // The id of a person's own record in the same collection: "owner-" and 40
  // hex digits, which the old token check let through.
  const record = (ownerId) => `owner-${sha256(ownerId).slice(0, 40)}`;
  const shut = async (id) => {
    assert.equal(isAvatarLinkToken(id), false, id);
    assert.equal(await links.card(id), null, id);
    assert.equal(await links.ask(id, { question: "Какъв е телефонът ти?" }), null, id);
  };

  await links.save("primary-user", { name: "Радко", intro: "основател", knowledge: "Работя от 9 до 17 ч." });
  assert.equal(isAvatarLinkToken(TOKEN), true);
  assert.deepEqual(await links.card(TOKEN), { name: "Радко", intro: "основател" });
  assert.deepEqual(await links.ask(TOKEN, { question: "Кога работиш?" }), { answer: "От 9 до 17 ч." });
  await shut(record("primary-user"));
  // „Спри“: the link stops at once, and the text kept for next time stays shut.
  await links.stop("primary-user");
  assert.equal(await links.card(TOKEN), null);
  assert.equal(await links.ask(TOKEN, { question: "Кога работиш?" }), null);
  await shut(record("primary-user"));
  // A line shared from memory with no link at all reaches no one.
  await links.share("ivan", { fact: "Телефонът ми е 0888 123 456" });
  assert.equal((await links.status("ivan")).active, false);
  await shut(record("ivan"));
  assert.equal(asked.length, 1);
  for (const ownerId of ["primary-user", "ivan"]) {
    const { data } = await store.get(AVATAR_LINK_COLLECTION, record(ownerId));
    assert.equal(Object.hasOwn(data, "day") || Object.hasOwn(data, "count"), false, ownerId);
  }

  // A count that asking by a record's id left on the record before is in
  // the copy, until the record is next written.
  await store.set(AVATAR_LINK_COLLECTION, record("petar"), {
    name: "Петър",
    intro: "",
    knowledge: "Пиша книги.",
    sharedLines: [],
    createdAt: "2026-12-01T08:00:00.000Z",
    day: "2026-12-02",
    count: 2,
  });
  assert.deepEqual(await links.exportAll("petar"), {
    name: "Петър",
    intro: "",
    knowledge: "Пиша книги.",
    sharedLines: [],
    active: false,
    createdAt: "2026-12-01T08:00:00.000Z",
    visitorQuestions: { day: "2026-12-02", count: 2 },
  });
  await links.stop("petar");
  assert.equal((await links.exportAll("petar")).visitorQuestions, null);
});

test("Claude work: the copy lists the person's file names, types, sizes and times, not Anthropic's ids", async () => {
  const store = createLocalDocumentStore();
  const key = (ownerId) => sha256(`claude-work:${ownerId}`).slice(0, 48);
  const deck = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  await store.set(CLAUDE_WORK_COLLECTION, key("maria"), {
    files: [
      { id: "file_maria_1", name: "reklama.pptx", mimeType: deck, size: 52_000, createdAt: NOW },
      { id: "file_maria_2", name: "otchet.pdf", mimeType: "application/pdf", size: 9_000, createdAt: NOW - 60_000 },
    ],
    updatedAt: NOW,
  });
  await store.set(CLAUDE_WORK_COLLECTION, key("ivan"), {
    files: [{ id: "file_ivan_1", name: "ivan.docx", mimeType: "application/msword", size: 1_000, createdAt: NOW }],
    updatedAt: NOW,
  });
  const calls = [];
  const work = createClaudeWorkService({
    store,
    fetchImpl: async (url) => {
      calls.push(String(url));
      throw new Error("no network in tests");
    },
  });

  const copy = await work.exportAll("maria");
  assert.deepEqual(copy, [
    { name: "reklama.pptx", mimeType: deck, size: 52_000, createdAt: NOW },
    { name: "otchet.pdf", mimeType: "application/pdf", size: 9_000, createdAt: NOW - 60_000 },
  ]);
  assert.deepEqual(plain(copy), copy);
  assert.equal(JSON.stringify(copy).includes("file_"), false);
  assert.equal(JSON.stringify(copy).includes("ivan"), false);
  // The same files the person sees in „Работа с Claude“, and no call to Anthropic.
  assert.deepEqual((await work.listFiles("maria")).map((file) => file.name), ["reklama.pptx", "otchet.pdf"]);
  assert.deepEqual(calls, []);
  assert.deepEqual(await work.exportAll("nobody"), []);
});

const workKey = (ownerId) => sha256(`claude-work:${ownerId}`).slice(0, 48);
const WORK_ENV = { ANTHROPIC_API_KEY: "test-key" };
async function seedWork(store) {
  await store.set(CLAUDE_WORK_COLLECTION, workKey("maria"), {
    files: [
      { id: "file_maria_1", name: "reklama.pptx", size: 52_000, createdAt: NOW },
      { id: "file_maria_2", name: "otchet.pdf", size: 9_000, createdAt: NOW },
      { id: "file_maria_1", name: "reklama.pptx" },
      { name: "без номер" },
      null,
    ],
    updatedAt: NOW,
  });
  await store.set(CLAUDE_WORK_COLLECTION, workKey("ivan"), {
    files: [{ id: "file_ivan_1", name: "ivan.docx", size: 1_000, createdAt: NOW }],
    updatedAt: NOW,
  });
}

test("Claude work: account deletion deletes the person's files at Anthropic first, then only their list", async () => {
  const store = createLocalDocumentStore();
  await seedWork(store);
  const calls = [];
  const work = createClaudeWorkService({
    store,
    env: WORK_ENV,
    fetchImpl: async (url, options) => {
      calls.push([options.method, String(url), options.headers["x-api-key"], options.signal instanceof AbortSignal]);
      // The second file is already gone at Anthropic.
      return new Response("{}", { status: String(url).endsWith("/file_maria_2") ? 404 : 200 });
    },
  });

  await work.clear("maria");
  assert.deepEqual(calls, [
    ["DELETE", "https://api.anthropic.com/v1/files/file_maria_1", "test-key", true],
    ["DELETE", "https://api.anthropic.com/v1/files/file_maria_2", "test-key", true],
  ]);
  assert.equal(await store.get(CLAUDE_WORK_COLLECTION, workKey("maria")), null);
  assert.deepEqual(
    (await store.get(CLAUDE_WORK_COLLECTION, workKey("ivan"))).data.files.map((file) => file.id),
    ["file_ivan_1"],
  );
  // Nothing is left: no call, and no failure.
  await work.clear("maria");
  assert.equal(calls.length, 2);
  await assert.rejects(work.clear(""), { code: "CLAUDE_WORK_OWNER_REQUIRED", status: 401 });
});

const PENDING_ID = "pending-file-deletes";
const pendingIds = async (store) =>
  (await store.get(CLAUDE_WORK_COLLECTION, PENDING_ID))?.data?.fileIds ?? null;

test("Claude work: a delete Anthropic does not confirm does not stop the account deletion; only the file ids wait", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const answer = (status) => async () => new Response("{}", { status });
  const both = ["file_maria_1", "file_maria_2"];
  const cases = [
    ["no key", {}, answer(200), { name: "Error", code: "CLAUDE_WORK_NO_KEY" }, 0, both],
    ["401", WORK_ENV, answer(401), { name: "Error", status: 401 }, 1, both],
    ["429", WORK_ENV, answer(429), { name: "Error", status: 429 }, 1, both],
    ["500", WORK_ENV, answer(500), { name: "Error", status: 500 }, 1, both],
    [
      "500 on the second file",
      WORK_ENV,
      async (url) => new Response("{}", { status: String(url).endsWith("/file_maria_2") ? 500 : 200 }),
      { name: "Error", status: 500 },
      2,
      ["file_maria_2"],
    ],
    [
      "no answer",
      WORK_ENV,
      async () => {
        throw new TypeError("fetch failed");
      },
      { name: "TypeError" },
      1,
      both,
    ],
    [
      "timeout",
      WORK_ENV,
      async () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      },
      { name: "TimeoutError" },
      1,
      both,
    ],
  ];
  for (const [label, env, reply, metadata, callCount, waiting] of cases) {
    const store = createLocalDocumentStore();
    await seedWork(store);
    // Another person's file already waits from before.
    await store.set(CLAUDE_WORK_COLLECTION, PENDING_ID, { fileIds: ["file_old_1"], updatedAt: NOW });
    let calls = 0;
    const work = createClaudeWorkService({
      store,
      env,
      now: () => NOW,
      fetchImpl: async (...args) => {
        calls += 1;
        return reply(...args);
      },
    });
    const lines = logged.mock.callCount();
    assert.deepEqual(
      await work.clear("maria"),
      { deleted: 2 - waiting.length, waiting: waiting.length },
      label,
    );
    // The person's list is gone; the ids wait, with nothing else about them.
    assert.equal(await store.get(CLAUDE_WORK_COLLECTION, workKey("maria")), null, label);
    assert.deepEqual(
      (await store.get(CLAUDE_WORK_COLLECTION, PENDING_ID)).data,
      { fileIds: ["file_old_1", ...waiting], updatedAt: NOW },
      label,
    );
    assert.deepEqual(
      (await store.get(CLAUDE_WORK_COLLECTION, workKey("ivan"))).data.files.map((file) => file.id),
      ["file_ivan_1"],
      label,
    );
    assert.equal(calls, callCount, label);
    // One line, with a status or an error's kind only.
    assert.equal(logged.mock.callCount(), lines + 1, label);
    assert.deepEqual(logged.mock.calls.at(-1).arguments, ["[Claude work] File delete failed", metadata], label);
  }
  const text = JSON.stringify(logged.mock.calls.map((call) => call.arguments));
  for (const secret of ["file_maria", "test-key"]) assert.equal(text.includes(secret), false, secret);
});

test("Claude work: the list stays when the waiting ids cannot be written, and a write race is read again", async (t) => {
  t.mock.method(console, "error", () => {});
  const down = async () => new Response("{}", { status: 503 });

  // A failed write deletes nothing: the person's list and the waiting list
  // are written together.
  const store = createLocalDocumentStore();
  await seedWork(store);
  const before = await store.get(CLAUDE_WORK_COLLECTION, workKey("maria"));
  const broken = createClaudeWorkService({
    store: {
      get: (...args) => store.get(...args),
      commitOperations: async () => {
        throw Object.assign(new Error("store down"), { status: 503 });
      },
    },
    env: WORK_ENV,
    fetchImpl: down,
  });
  await assert.rejects(broken.clear("maria"), /store down/u);
  assert.deepEqual(await store.get(CLAUDE_WORK_COLLECTION, workKey("maria")), before);
  assert.equal(await pendingIds(store), null);

  // Another write to the waiting list in the same moment: read again, keep both.
  let raced = false;
  const racing = createClaudeWorkService({
    store: {
      get: (...args) => store.get(...args),
      commitOperations: async (operations) => {
        if (!raced) {
          raced = true;
          await store.set(CLAUDE_WORK_COLLECTION, PENDING_ID, { fileIds: ["file_other_1"], updatedAt: NOW });
        }
        return store.commitOperations(operations);
      },
    },
    env: WORK_ENV,
    fetchImpl: down,
  });
  await racing.clear("maria");
  assert.deepEqual(await pendingIds(store), ["file_other_1", "file_maria_1", "file_maria_2"]);
  assert.equal(await store.get(CLAUDE_WORK_COLLECTION, workKey("maria")), null);

  // A list that cannot be read is not taken as empty.
  let deletes = 0;
  const unreadable = createClaudeWorkService({
    store: {
      get: async () => {
        throw Object.assign(new Error("store down"), { status: 503 });
      },
      commitOperations: async () => {
        deletes += 1;
      },
    },
    env: WORK_ENV,
    fetchImpl: async () => {
      deletes += 1;
      return new Response("{}", { status: 200 });
    },
  });
  await assert.rejects(unreadable.clear("maria"), /store down/u);
  assert.equal(deletes, 0);
});

test("Claude work: the cleanup deletes waiting files 20 at a time and keeps the ones Anthropic does not confirm", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const store = createLocalDocumentStore();
  const ids = Array.from({ length: 25 }, (_, index) => `file_wait_${String(index).padStart(2, "0")}`);
  await store.set(CLAUDE_WORK_COLLECTION, PENDING_ID, { fileIds: ids, updatedAt: NOW });

  // Without the key nothing is tried and the list waits as it is.
  let calls = 0;
  const noKey = createClaudeWorkService({
    store,
    env: {},
    fetchImpl: async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(await noKey.retryPendingDeletes(), 0);
  assert.equal(calls, 0);
  assert.deepEqual(await pendingIds(store), ids);

  // Anthropic not answering: the one file tried moves to the end, and the
  // ones not tried keep their place, so the next run starts with them.
  const failing = createClaudeWorkService({
    store,
    env: WORK_ENV,
    fetchImpl: async () => {
      calls += 1;
      return new Response("{}", { status: 503 });
    },
  });
  const lines = logged.mock.callCount();
  assert.equal(await failing.retryPendingDeletes(), 0);
  assert.equal(calls, 1);
  assert.equal(logged.mock.callCount(), lines + 1);
  assert.deepEqual(logged.mock.calls.at(-1).arguments, ["[Claude work] Pending file delete failed", { name: "Error", status: 503 }]);
  assert.deepEqual(await pendingIds(store), [...ids.slice(1), ids[0]]);

  // Anthropic answering: 20 go (one was already gone there), the rest next time.
  const deleted = [];
  const working = createClaudeWorkService({
    store,
    env: WORK_ENV,
    now: () => NOW,
    fetchImpl: async (url, options) => {
      assert.equal(options.method, "DELETE");
      const id = decodeURIComponent(String(url).split("/").pop());
      deleted.push(id);
      return new Response("{}", { status: id === "file_wait_21" ? 404 : 200 });
    },
  });
  assert.equal(await working.retryPendingDeletes(), 20);
  assert.deepEqual(deleted, ids.slice(1, 21));
  assert.deepEqual(await pendingIds(store), [...ids.slice(21), ids[0]]);
  assert.equal(await working.retryPendingDeletes(), 5);
  assert.equal(await store.get(CLAUDE_WORK_COLLECTION, PENDING_ID), null);
  assert.equal(await working.retryPendingDeletes(), 0);
  assert.equal(deleted.length, 25);
  const text = JSON.stringify(logged.mock.calls.map((call) => call.arguments));
  for (const secret of ["file_wait", "test-key"]) assert.equal(text.includes(secret), false, secret);
});

test("Claude work: one waiting file that keeps failing never holds up the others", async (t) => {
  t.mock.method(console, "error", () => {});
  const store = createLocalDocumentStore();
  const ids = ["file_w_0", "file_w_1", "file_w_2", "file_w_3", "file_w_4"];
  await store.set(CLAUDE_WORK_COLLECTION, PENDING_ID, { fileIds: ids, updatedAt: NOW });
  const tried = [];
  const work = createClaudeWorkService({
    store,
    env: WORK_ENV,
    now: () => NOW,
    fetchImpl: async (url) => {
      const id = decodeURIComponent(String(url).split("/").pop());
      tried.push(id);
      return new Response("{}", { status: id === "file_w_0" ? 400 : 200 });
    },
  });
  // The first run stops at the bad file and moves it to the end.
  assert.equal(await work.retryPendingDeletes(), 0);
  assert.deepEqual(tried, ["file_w_0"]);
  assert.deepEqual(await pendingIds(store), [...ids.slice(1), "file_w_0"]);
  // The next run deletes every other file; only the bad one waits.
  assert.equal(await work.retryPendingDeletes(), 4);
  assert.deepEqual(await pendingIds(store), ["file_w_0"]);
  // Alone, it is tried every run and the list stays as it is.
  assert.equal(await work.retryPendingDeletes(), 0);
  assert.deepEqual(await pendingIds(store), ["file_w_0"]);
  assert.deepEqual(tried, ["file_w_0", "file_w_1", "file_w_2", "file_w_3", "file_w_4", "file_w_0", "file_w_0"]);
});

test("tool switches: the copy says which tools the person turned off; an unreadable store fails the copy", async () => {
  const store = createLocalDocumentStore();
  const switches = createToolSwitchService({ store, now: () => NOW });
  const member = (memoryOwnerId) => ({ role: "member", memoryOwnerId });
  await switches.set("maria", member("maria"), "gmail-read", false);
  await switches.set("maria", member("maria"), "google-contacts", false);
  await switches.set("ivan", member("ivan"), "google-calendar-read", false);

  const copy = await switches.exportAll("maria");
  assert.deepEqual(copy, { off: ["gmail-read", "google-contacts"], updatedAt: NOW });
  assert.deepEqual(plain(copy), copy);
  assert.deepEqual(copy.off, await switches.toolsOff("maria"));
  assert.deepEqual(await switches.exportAll("nobody"), { off: [], updatedAt: null });

  const down = createToolSwitchService({
    store: {
      get: async () => {
        throw Object.assign(new Error("down"), { status: 503 });
      },
    },
  });
  await assert.rejects(down.exportAll("maria"), { code: "TOOL_SWITCH_UNAVAILABLE", status: 503 });
});

test("Drive folder: the copy has the folder id the person bound, by their exact key", async () => {
  const store = createLocalDocumentStore();
  const COLLECTION = "novarium-avatar-drive-folder-v1";
  await store.set(COLLECTION, sha256("maria"), { rootId: "maria_root_123" });
  await store.set(COLLECTION, sha256("ivan"), { rootId: "ivan_root_456" });

  const copy = await exportAvatarDriveFolder("maria", { store });
  assert.deepEqual(copy, { folderId: "maria_root_123" });
  assert.deepEqual(plain(copy), copy);
  assert.equal(await exportAvatarDriveFolder("nobody", { store }), null);
});

test("Drive folder: what „Свържи папка Drive“ saves is what the copy reads, and „Разкачи“ removes it", async (t) => {
  // The module keeps its own store; with the local backend it is the
  // in-process one.
  const previous = process.env.PERSISTENCE_BACKEND;
  process.env.PERSISTENCE_BACKEND = "local";
  t.after(() => {
    if (previous === undefined) delete process.env.PERSISTENCE_BACKEND;
    else process.env.PERSISTENCE_BACKEND = previous;
  });
  const deps = {
    readSession: async () => "read-only",
    folderSession: async () => "file-only",
    root: async (id, rootId) => ({ id: rootId }),
  };
  const run = (ownerId, command) =>
    executeAvatarDriveCommand({ command, ownerId, googleSessionId: "main", history: [] }, deps);

  assert.match(await run("maria-drive", { action: "bind", rootId: "maria_root_789" }), /Избрах/u);
  assert.match(await run("ivan-drive", { action: "bind", rootId: "ivan_root_789" }), /Избрах/u);
  assert.deepEqual(await exportAvatarDriveFolder("maria-drive"), { folderId: "maria_root_789" });
  assert.match(await run("maria-drive", { action: "unbind" }), /Разкачих/u);
  assert.equal(await exportAvatarDriveFolder("maria-drive"), null);
  assert.deepEqual(await exportAvatarDriveFolder("ivan-drive"), { folderId: "ivan_root_789" });
  await run("ivan-drive", { action: "unbind" });
});

test("no reader can be asked for a person without an id", async () => {
  const store = createLocalDocumentStore();
  const readers = [
    [(owner) => createPersonalTodoService({ store }).list(owner), "TODO_OWNER_REQUIRED"],
    [(owner) => createAddonService({ store }).exportAll(owner), "ADDON_OWNER_REQUIRED"],
    [(owner) => createAvatarLinkService({ store }).exportAll(owner), "AVATAR_LINK_OWNER_REQUIRED"],
    [(owner) => createClaudeWorkService({ store }).exportAll(owner), "CLAUDE_WORK_OWNER_REQUIRED"],
    [(owner) => createToolSwitchService({ store }).exportAll(owner), "TOOL_SWITCH_OWNER_REQUIRED"],
    [(owner) => exportAvatarDriveFolder(owner, { store }), "DRIVE_OWNER_REQUIRED"],
  ];
  for (const [read, code] of readers) {
    for (const owner of ["", "   ", undefined]) {
      await assert.rejects(read(owner), { code, status: 401 }, `${code} ${JSON.stringify(owner)}`);
    }
  }
});
