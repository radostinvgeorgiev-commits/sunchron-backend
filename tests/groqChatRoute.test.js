// The real /chat route with a free-only Groq pick. Every outgoing request is
// stubbed and recorded: nothing leaves the process and nothing is paid.
import assert from "node:assert/strict";
import test from "node:test";
import request from "supertest";

process.env.NODE_ENV = "test";
process.env.GROQ_API_KEY = "stub-groq-key";
// Paid engines are all configured, so a backup would have something to use.
process.env.AI_CORE_PROVIDER = "gemini";
process.env.GEMINI_API_KEY = "stub-gemini-key";
process.env.OPENAI_API_KEY = "stub-openai-key";
process.env.GROK_API_KEY = "stub-grok-key";
process.env.ANTHROPIC_API_KEY = "stub-claude-key";
process.env.VERTEX_AI_ENABLED = "true";
process.env.VERTEX_AI_PROJECT_ID = "stub-project";
process.env.VERTEX_AI_LOCATION = "us-central1";
process.env.GITHUB_REPOSITORY = "radostinvgeorgiev-commits/sunchron-backend";

const { default: app } = await import("../server.js");
const { createGitHubSession } = await import("../src/services/githubOAuthService.js");
const { isFreeOnlyTurn, runFreeOnly } = await import("../src/services/freeOnlyTurn.js");
const { requestAiResponse } = await import("../src/services/novariumService.js");
const ownerSession = await createGitHubSession(
  { access_token: "test-owner-token" },
  async () => new Response(JSON.stringify({ login: "radostinvgeorgiev-commits" }), { status: 200 }),
);
const COOKIE = `synchron_github_session=${ownerSession.id}`;
const PICK = "groq-gpt-oss-20b";
const PAID = /googleapis\.com|openai\.com|anthropic\.com|x\.ai/u;

function stubNetwork(t, groq) {
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const address = new URL(String(url?.url || url));
    sent.push({ host: address.hostname, body: typeof options.body === "string" ? options.body : "" });
    if (address.hostname === "api.groq.com") return groq(JSON.parse(options.body));
    return new Response("{}", { status: 503 });
  });
  return sent;
}
const groqAnswer = (content) => () =>
  Response.json({
    model: "openai/gpt-oss-20b",
    choices: [{ message: { content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 5, completion_tokens: 3 },
  });
const inChat = { model: PICK };
const inWork = { mode: "work", workContext: { agent: { name: "Помощник", role: "general", model: PICK } } };
const ask = (sessionId, extra, message = "Добър ден") =>
  request(app).post("/chat/chat").set("Cookie", COOKIE).send({ sessionId, message, ...extra });
const hosts = (sent) => sent.map(({ host }) => host);
const event = (text, name) =>
  JSON.parse(new RegExp(`^event: ${name}\\ndata: (.+)$`, "mu").exec(text)?.[1] || "null");

for (const [where, extra] of [["chat", inChat], ["work", inWork]]) {
  test(`${where}: the picked Groq model answers, and the reply names it`, async (t) => {
    const sent = stubNetwork(t, groqAnswer("Здравей от Groq."));
    const response = await ask(`groq-ok-${where}`, extra).expect(200);
    assert.deepEqual(hosts(sent).filter((host) => PAID.test(host)), []);
    assert.equal(hosts(sent).filter((host) => host === "api.groq.com").length, 1);
    assert.match(response.text, /Здравей от Groq\./u);
    assert.doesNotMatch(response.text, /резервен|резервният|event: error/u);
    const done = event(response.text, "done");
    assert.equal(done.ok, true);
    assert.equal(done.provider, "groq");
    assert.equal(done.model, "openai/gpt-oss-20b");
  });

  test(`${where}: a 429 is said plainly and no other model is asked`, async (t) => {
    const sent = stubNetwork(t, () => new Response("{}", { status: 429 }));
    const response = await ask(`groq-429-${where}`, extra).expect(200);
    assert.deepEqual(hosts(sent).filter((host) => PAID.test(host)), []);
    assert.equal(hosts(sent).filter((host) => host === "api.groq.com").length, 1);
    const error = event(response.text, "error");
    assert.equal(error.code, "GROQ_UPSTREAM_ERROR");
    assert.equal(error.upstreamStatus, 429);
    assert.match(error.message, /429.*Не пуснах друг модел/u);
    assert.doesNotMatch(response.text, /event: done/u);
  });

  test(`${where}: without a key it refuses and nothing is sent anywhere`, async (t) => {
    const key = process.env.GROQ_API_KEY;
    delete process.env.GROQ_API_KEY;
    t.after(() => { process.env.GROQ_API_KEY = key; });
    const sent = stubNetwork(t, assert.fail);
    const response = await ask(`groq-nokey-${where}`, extra).expect(200);
    const error = event(response.text, "error");
    assert.equal(error.code, "GROQ_NOT_CONFIGURED");
    assert.match(error.message, /Не пуснах друг модел/u);
    assert.deepEqual(sent, []);
  });
}

test("the Council and pictures are refused for the free-only pick", async (t) => {
  const sent = stubNetwork(t, assert.fail);
  const response = await ask("groq-council", { ...inChat, council: true }).expect(200);
  assert.equal(event(response.text, "error").code, "GROQ_TEXT_ONLY");
  assert.deepEqual(sent, []);
});

test("chat: Groq plans, the real tool runs and no paid model is asked", async (t) => {
  const plan = JSON.stringify({ calls: [{ capability: "system.integrations.status", request: "Кои връзки работят?" }] });
  const sent = stubNetwork(t, groqAnswer(plan));
  const response = await ask("groq-tool", inChat, "Провери кои връзки работят при мен").expect(200);
  assert.deepEqual(hosts(sent).filter((host) => PAID.test(host)), []);
  assert.equal(hosts(sent).filter((host) => host === "api.groq.com").length, 1);
  const done = event(response.text, "done");
  assert.deepEqual(done.capabilities, ["system.integrations.status"]);
  assert.equal(done.task.verified, true);
  assert.equal(done.task.steps[0].tool, "synchron-integrations-status");
  // The one Groq request was the plan itself.
  assert.equal(JSON.parse(sent.find(({ host }) => host === "api.groq.com").body).response_format.type, "json_object");
});

test("a picture order under the free-only pick reaches no paid model", async (t) => {
  const sent = stubNetwork(t, groqAnswer("Само текст."));
  await ask("groq-picture", inChat, "Нарисувай ми котка");
  assert.deepEqual(hosts(sent).filter((host) => PAID.test(host)), []);
});

test("paid adapters refuse inside a free-only turn and work outside it", async (t) => {
  const sent = stubNetwork(t, assert.fail);
  const input = [{ role: "user", content: "x" }];
  for (const provider of ["openai", "gemini", "grok", "claude", "vertex-gemini", "vertex-open"]) {
    await assert.rejects(runFreeOnly(() => requestAiResponse({ provider, input })), {
      code: "FREE_ONLY_BLOCKED",
    });
  }
  assert.deepEqual(sent, []);
  assert.equal(isFreeOnlyTurn(), false);
  await assert.rejects(requestAiResponse({ provider: "openai", input }), { code: "OPENAI_UPSTREAM_ERROR" });
  assert.deepEqual(hosts(sent), ["api.openai.com"]);
});

test("another explicit pick keeps its usual backup", async (t) => {
  const sent = stubNetwork(t, assert.fail);
  await ask("grok-unchanged", { model: "grok" }).expect(200);
  assert.ok(hosts(sent).includes("api.x.ai"));
  assert.ok(hosts(sent).some((host) => host !== "api.x.ai" && PAID.test(host)));
});
