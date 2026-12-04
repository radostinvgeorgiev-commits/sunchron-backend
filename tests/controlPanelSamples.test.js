import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import request from "supertest";

process.env.NODE_ENV = "test";
process.env.GITHUB_REPOSITORY = "radostinvgeorgiev-commits/sunchron-backend";
process.env.GITHUB_SESSION_ENCRYPTION_KEY = "control-panel-samples-test-key";

// Nothing here may leave the machine. A service keeps the fetch it was made
// with, so the guard is in place before the server loads, and each test
// that sends to the server checks at its start and at its end that nothing
// tried to go out.
const outside = [];
globalThis.fetch = async (url) => {
  outside.push(String(url));
  throw new Error("no network in this test");
};

const { default: app } = await import("../server.js");
const { createGitHubSession } = await import("../src/services/githubOAuthService.js");
const { resetLocalDocumentStoreForTests } = await import("../src/services/localDocumentStore.js");
const { resetConfirmationsForTests } = await import("../src/services/confirmationService.js");

function readPublic(name) {
  return readFileSync(resolve("public", name), "utf8");
}

// Every sample on the panel, as "METHOD path" -> body, read the way a
// person sees it: click the button and read the console.
async function panelSamples(t) {
  const { JSDOM } = await import("jsdom");
  const { window } = new JSDOM(readPublic("panel.html"), {
    runScripts: "outside-only",
    url: "https://novariumai.com/panel",
  });
  t.after(() => window.close());
  window.fetch = () => Promise.resolve({ ok: true, status: 200, statusText: "OK", text: async () => "{}" });
  window.confirm = () => false;
  window.eval(readPublic("panel.js"));
  await new Promise((done) => setTimeout(done, 0));
  const doc = window.document;
  const samples = new Map();
  for (const button of doc.querySelectorAll(".endpoint-button")) {
    const method = button.querySelector(".endpoint-method").textContent;
    const path = button.textContent.slice(method.length);
    if (/\/(?:start|connect)$/u.test(path)) continue;
    button.click();
    const body = doc.getElementById("requestBody").value;
    if (body) samples.set(`${method} ${path}`, JSON.parse(body));
  }
  return samples;
}

// Every sample body on the panel and the exact field names it carries. Each
// name is one its route reads; the place is named where it is not the
// router of the path itself. A new or changed sample is added here too.
const SAMPLE_FIELDS = {
  "POST /api/auth/login": ["email", "password"], // userAuthService.signInUser
  "POST /api/auth/logout": [],
  "POST /api/auth/password-reset": ["email"], // src/routes/userAuthRouter.js
  "POST /api/early-access": ["consent", "email"],
  "POST /api/google/disconnect": [],
  "POST /api/github/disconnect": [],
  "POST /api/connections/revoke": ["grantId"], // src/routes/connectionsRouter.js
  "POST /chat/chat": ["message", "sessionId"], // src/routes/chat.js
  "POST /chat/search": ["message", "sessionId"], // src/routes/chat.js createWebSearchChatHandler
  "POST /chat/compare": ["message"], // src/routes/chat.js
  "POST /api/images": ["prompt"],
  "POST /api/videos": ["prompt"],
  "POST /api/voice/transcribe": ["audio", "language", "mimeType"], // voiceTranscriptionService.parseAudioPayload
  "POST /api/claude-work": ["task"],
  "POST /search/ai": ["query"], // src/routes/webSearchRouter.js
  "POST /memory/profile": ["fact", "sessionId"],
  "POST /memory/knowledge/preview": ["text"],
  "POST /api/knowledge-files": ["name", "text"],
  "POST /api/share": ["sessionId"], // src/routes/shareRouter.js
  "POST /api/todos": ["text"],
  "POST /api/todos/from-note": ["note"],
  "POST /api/routines": ["prompt", "title"],
  "POST /api/tasks": ["note", "title"],
  "POST /api/reminders": ["dueAt", "idempotencyKey", "title"],
  "POST /api/daily-plan": ["note", "period"], // src/routes/dailyPlanRouter.js
  "POST /api/books/{bookId}/suggest": ["chapter", "text"], // bookMemoryService.suggestFacts
  "POST /api/books/{bookId}/check": ["chapter", "text"], // bookMemoryService.checkChapter
  "POST /api/community": ["body", "category", "title"],
  "POST /api/causes": ["description", "title"],
  "POST /api/media": ["title", "videoUrl"], // src/routes/mediaRouter.js
  "POST /api/dm": ["body", "to"], // src/routes/directMessageRouter.js
  "POST /api/avatar-link/share": ["fact", "shared"],
  "POST /api/tools/report": ["items"], // server.js
  "PUT /api/tools/switches/{toolId}": ["on"],
  "PUT /api/ai-spend/limit": ["limitUsd"], // src/routes/aiSpendRouter.js
  "POST /api/code-workspace/prepare": ["message", "repository"], // src/routes/codeWorkspaceRouter.js
  "POST /api/code-workspace/confirm": ["confirmationId"], // src/routes/codeWorkspaceRouter.js
};

// The panel's write samples that change only the person's own things (their
// lists, posts, causes, avatar card, tool switches and memory), with the
// empty values filled in as a person would, and what each answer must show.
// Each is sent to its real route: a wrong name for a needed field is
// refused, and a wrong name for an optional one, which a route drops for its
// default, is caught by what the answer shows. So each value sent differs
// from its route's default: a post's category is "tip" (the default is
// "idea"), a tool is switched off (each starts on), and a shared fact is
// also taken back with shared: false (the default shares it).
const FILLED = {
  "POST /api/todos": {
    fill: {},
    shows: (body) => body.items.some((item) => item.text === "Нова задача"),
  },
  "POST /api/routines": {
    fill: { prompt: "Подготви ми кратък план за днес." },
    shows: (body) =>
      body.items.some((item) => item.title === "Сутрешна рутина" && item.prompt === "Подготви ми кратък план за днес."),
  },
  "POST /api/tasks": {
    fill: { note: "Бележка към задачата." },
    shows: (body) => body.task.title === "Нова задача" && body.task.notes.some((note) => note.text === "Бележка към задачата."),
  },
  "POST /api/reminders": {
    fill: { dueAt: "2030-01-01T09:00:00.000Z", idempotencyKey: "panel-sample-1" },
    shows: (body) => body.item.title === "Напомняне" && body.item.dueAt === "2030-01-01T09:00:00.000Z",
  },
  "POST /api/knowledge-files": {
    fill: { text: "Кратка бележка за проверка на таблото." },
    shows: (body) => body.file.name === "Бележка",
  },
  "POST /api/community": {
    fill: { category: "tip", title: "Идея", body: "Първа публикация от таблото." },
    shows: (body) => body.posts.some((post) => post.category === "tip" && post.title === "Идея"),
  },
  "POST /api/causes": {
    fill: { title: "Чист парк", description: "Почистване на парка в неделя сутрин." },
    shows: (body) =>
      body.causes.some((cause) => cause.title === "Чист парк" && cause.description === "Почистване на парка в неделя сутрин."),
  },
  "POST /api/avatar-link/share": {
    fill: { fact: "Обичам планините." },
    shows: (body) => body.card.knowledge.includes("Обичам планините."),
  },
  "PUT /api/tools/switches/{toolId}": {
    fill: { on: false },
    shows: (body, ids) => body.tools.some((tool) => tool.id === ids.toolId && tool.on === false),
  },
  // A memory is written only after its one-time confirmation.
  "POST /memory/profile": {
    fill: { fact: "Обичам планините." },
    status: 409,
    shows: (body) =>
      body.code === "MEMORY_WRITE_CONFIRMATION_REQUIRED" && body.items.some((item) => item.fact === "Обичам планините"),
  },
};

// Samples whose words, time, recording, amount or id are left for the
// person to fill in. Sent exactly as loaded, each is refused (400, or 413
// for an empty recording) before any AI or outside service is used and
// before anything is stored, so pressing „Изпълни“ and the yes without
// filling it in costs nothing and changes nothing. The day plan is not
// here: its note may stay empty, and as loaded it makes the plan (one paid
// AI request, after the yes it asks). A new todo or task is not here
// either: as loaded it stores its sample title „Нова задача“.
const REFUSED_AS_LOADED = [
  "POST /chat/chat",
  "POST /chat/search",
  "POST /chat/compare",
  "POST /api/images",
  "POST /api/videos",
  "POST /api/voice/transcribe",
  "POST /api/claude-work",
  "POST /search/ai",
  "POST /api/knowledge-files",
  "POST /api/todos/from-note",
  "POST /api/routines",
  "POST /api/reminders",
  "POST /api/books/{bookId}/suggest",
  "POST /api/books/{bookId}/check",
  "POST /memory/profile",
  "POST /api/community",
  "POST /api/causes",
  "POST /api/media",
  "POST /api/dm",
  "POST /api/avatar-link/share",
  "PUT /api/ai-spend/limit",
  "POST /api/connections/revoke",
  "POST /api/code-workspace/prepare",
  "POST /api/code-workspace/confirm",
];

async function signedIn() {
  resetLocalDocumentStoreForTests();
  resetConfirmationsForTests();
  // Nothing went outside since the server loaded or the last test ended.
  assert.deepEqual(outside, []);
  const session = await createGitHubSession(
    { access_token: "panel-samples-owner-token" },
    async () => new Response(JSON.stringify({ login: "radostinvgeorgiev-commits" }), { status: 200 }),
  );
  return `synchron_github_session=${session.id}`;
}

function send(key, cookie, body, ids = {}) {
  const [method, path] = key.split(" ");
  const url = path.replace(/\{(\w+)\}/gu, (_whole, name) => encodeURIComponent(ids[name] ?? "missing"));
  return request(app)[method.toLowerCase()](url).set("Cookie", cookie).send(body);
}

test("every sample on the panel carries exactly the field names its route reads", async (t) => {
  const samples = await panelSamples(t);
  assert.deepEqual([...samples.keys()].sort(), Object.keys(SAMPLE_FIELDS).sort());
  for (const [key, fields] of Object.entries(SAMPLE_FIELDS)) {
    assert.deepEqual(Object.keys(samples.get(key)).sort(), fields, key);
  }
});

test("the panel's write samples reach their routes with the fields the routes read", async (t) => {
  const cookie = await signedIn();
  const samples = await panelSamples(t);
  const tools = await request(app).get("/api/tools/switches").set("Cookie", cookie).expect(200);
  const ids = { toolId: tools.body.tools[0].id };

  const answers = {};
  for (const [key, { fill, status, shows }] of Object.entries(FILLED)) {
    assert.ok(samples.has(key), `${key} is on the panel`);
    const sample = samples.get(key);
    for (const field of Object.keys(fill)) {
      assert.ok(Object.hasOwn(sample, field), `${key} has the field ${field}`);
    }
    const body = { ...sample, ...fill };
    const response = await send(key, cookie, body, ids);
    if (status) assert.equal(response.status, status, `${key}: ${response.text}`);
    else assert.ok(response.status >= 200 && response.status < 300, `${key}: ${response.status} ${response.text}`);
    assert.ok(shows(response.body, ids), `${key} shows what was sent: ${response.text.slice(0, 400)}`);
    answers[key] = { body, response };
  }
  // The same idempotency key keeps one reminder, so the key's name is read.
  const reminder = answers["POST /api/reminders"];
  const again = await send("POST /api/reminders", cookie, reminder.body, ids);
  assert.equal(again.body.item?.id, reminder.response.body.item.id, again.text);
  // shared: false takes the fact back, so the name "shared" is read too.
  const shared = answers["POST /api/avatar-link/share"];
  const back = await send("POST /api/avatar-link/share", cookie, { ...shared.body, shared: false }, ids);
  assert.equal(back.status, 200, back.text);
  assert.ok(!back.body.card.knowledge.includes("Обичам планините."), back.text.slice(0, 400));
  assert.deepEqual(outside, []);
});

test("a sample sent as loaded, before the person fills it in, is refused and uses nothing", async (t) => {
  const cookie = await signedIn();
  const samples = await panelSamples(t);
  const book = await request(app).post("/api/books").set("Cookie", cookie).send({ title: "Проба" }).expect(201);
  const ids = { bookId: book.body.book.id };

  for (const key of REFUSED_AS_LOADED) {
    assert.ok(samples.has(key), `${key} is on the panel`);
    const response = await send(key, cookie, samples.get(key), ids);
    // Refused for what is left empty (an empty recording is "too short or
    // too long", 413), not for a missing sign-in, route or limit.
    assert.ok([400, 413].includes(response.status), `${key}: ${response.status} ${response.text}`);
  }
  assert.deepEqual(outside, []);
});
