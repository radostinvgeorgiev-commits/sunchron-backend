import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import request from "supertest";

process.env.NODE_ENV = "test";
process.env.GITHUB_REPOSITORY = "radostinvgeorgiev-commits/sunchron-backend";
process.env.GITHUB_SESSION_ENCRYPTION_KEY = "control-panel-samples-test-key";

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

// The panel's write samples that only store the person's own data, with
// the empty values filled in as a person would. Each is sent to the real
// route; a wrong field name would make the route refuse it.
const FILLED = {
  "POST /api/todos": {},
  "POST /api/routines": { prompt: "Подготви ми кратък план за днес." },
  "POST /api/tasks": { note: "Бележка към задачата." },
  "POST /api/reminders": { dueAt: "2030-01-01T09:00:00.000Z", idempotencyKey: "panel-sample-1" },
  "POST /api/knowledge-files": { text: "Кратка бележка за проверка на таблото." },
  "POST /api/community": { title: "Идея", body: "Първа публикация от таблото." },
  "POST /api/causes": { title: "Чист парк", description: "Почистване на парка в неделя сутрин." },
  "POST /api/avatar-link/share": { fact: "Обичам планините." },
  "PUT /api/tools/switches/{toolId}": {},
  "POST /memory/profile": { fact: "Обичам планините." },
};

// Samples for routes that call AI or another service, or need Firestore,
// are not sent here.
// Their fields must still be the ones the route reads.
const READ_FIELDS = {
  "POST /chat/search": ["message", "sessionId"], // src/routes/chat.js createWebSearchChatHandler
  "POST /api/task-runs": ["steps", "title"], // src/routes/taskRunsRouter.js (needs Firestore)
  "POST /api/voice/transcribe": ["audio", "language", "mimeType"], // voiceTranscriptionService.parseAudioPayload
  "POST /api/daily-plan": ["note", "period"], // src/routes/dailyPlanRouter.js
  "POST /api/books/{bookId}/suggest": ["chapter", "text"], // bookMemoryService.suggestFacts
  "POST /api/books/{bookId}/check": ["chapter", "text"], // bookMemoryService.checkChapter
  "POST /api/media": ["title", "videoUrl"], // src/routes/mediaRouter.js
  "POST /api/dm": ["body", "to"], // src/routes/directMessageRouter.js
  "POST /api/code-workspace/prepare": ["message", "repository"], // src/routes/codeWorkspaceRouter.js
  "POST /api/code-workspace/confirm": ["confirmationId"], // src/routes/codeWorkspaceRouter.js
};

test("the panel's write samples reach their routes with the fields the routes read", async (t) => {
  resetLocalDocumentStoreForTests();
  resetConfirmationsForTests();
  const session = await createGitHubSession(
    { access_token: "panel-samples-owner-token" },
    async () => new Response(JSON.stringify({ login: "radostinvgeorgiev-commits" }), { status: 200 }),
  );
  const cookie = `synchron_github_session=${session.id}`;
  // Nothing here may leave the machine.
  const realFetch = globalThis.fetch;
  const outside = [];
  globalThis.fetch = async (url) => {
    outside.push(String(url));
    throw new Error("no network in this test");
  };
  t.after(() => {
    globalThis.fetch = realFetch;
  });

  const samples = await panelSamples(t);
  const tools = await request(app).get("/api/tools/switches").set("Cookie", cookie).expect(200);
  const toolId = tools.body.tools[0].id;

  for (const [key, filled] of Object.entries(FILLED)) {
    assert.ok(samples.has(key), `${key} is on the panel`);
    const sample = samples.get(key);
    for (const field of Object.keys(filled)) {
      assert.ok(Object.hasOwn(sample, field), `${key} has the field ${field}`);
    }
    const [method, path] = key.split(" ");
    const response = await request(app)
      [method.toLowerCase()](path.replace("{toolId}", encodeURIComponent(toolId)))
      .set("Cookie", cookie)
      .send({ ...sample, ...filled });
    if (key === "POST /memory/profile") {
      // A memory is written only after its one-time confirmation.
      assert.equal(response.status, 409, `${key}: ${response.text}`);
      assert.equal(response.body.code, "MEMORY_WRITE_CONFIRMATION_REQUIRED", key);
      continue;
    }
    assert.ok(response.status >= 200 && response.status < 300, `${key}: ${response.status} ${response.text}`);
  }
  assert.deepEqual(outside, []);

  for (const [key, fields] of Object.entries(READ_FIELDS)) {
    assert.ok(samples.has(key), `${key} is on the panel`);
    assert.deepEqual(Object.keys(samples.get(key)).sort(), fields, key);
  }
});
