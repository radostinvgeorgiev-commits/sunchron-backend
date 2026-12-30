import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";

process.env.NODE_ENV = "test";
process.env.MEMORY_BACKEND = "local";
process.env.PERSISTENCE_BACKEND = "local";
process.env.GITHUB_API_URL = "https://github.test";
process.env.GITHUB_REPOSITORY = "fixture-owner/fixture-repo";
process.env.GOOGLE_CLOUD_PROJECT = "fixture-project";
process.env.K_SERVICE = "fixture-service";
process.env.K_REVISION = "fixture-revision";
process.env.VERTEX_AI_ENABLED = "false";
process.env.APP_COMMIT_SHA = "b".repeat(40);
// Only mocked, synthetic provider responses are allowed in these fixtures.
process.env.OPENAI_API_KEY = "fixture-only";
const { default: router, detectExplicitOwnerReadRequests } = await import("../src/routes/chat.js");
const { saveConversationTurn, listConversationMessages } = await import("../src/services/memoryService.js");
const { answerGitHubReadRequest } = await import("../src/services/githubService.js");
const { RUNTIME_LOG_CAPABILITY } = await import("../src/services/runtimeLogService.js");

const fullSha = "a".repeat(40);
const mergeSha = "c".repeat(40);
const merged = { number: 913, title: "Synthetic merge", base: { ref: "main" }, merged_at: "2026-12-27T13:00:00Z", updated_at: "2026-12-27T13:00:00Z", merge_commit_sha: mergeSha };
const prompt = "Провери GitHub и кажи последния слят PR и SHA на main.";
function api(role = "owner") {
  return request(express().use(express.json(), (req, res, next) => {
    if (!role) return res.status(401).end();
    req.owner = { role, memoryOwnerId: `fixture-direct-${role}` };
    next();
  }, router));
}
const post = (host, text, sessionId, role = "owner", extras = {}) =>
  api(role).post("/chat").set("Host", host).send({ message: text, sessionId, primaryAvatar: true, ...extras });

function fake(t, overrides = {}) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const u = new URL(url);
    calls.push({ host: u.hostname, path: u.pathname + u.search, method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
    if (u.hostname === "api.openai.com") {
      const plan = overrides.plan?.(calls.at(-1).body) || '{"calls":[{"capability":"code.read","request":"Покажи SHA на последния commit в main."}]}';
      if (overrides.enableCouncilAfterPlan) process.env.VERTEX_AI_ENABLED = "true";
      return Response.json({
        model: overrides.reportedModel || "gpt-fixture-reported",
        output: [{ type: "message", content: [{ type: "output_text", text: plan }] }],
      });
    }
    if (u.hostname === "generativelanguage.googleapis.com") {
      return Response.json({
        candidates: [{ content: { parts: [{ text: "Синтетичен отговор на Съвета." }] } }],
      });
    }
    if (u.hostname === "github.test") {
      assert.equal(options.method || "GET", "GET");
      if (u.pathname.endsWith("/commits") && u.searchParams.get("sha") === "main")
        return Response.json([{ sha: fullSha, commit: { message: "Synthetic head" } }]);
      if (u.pathname.endsWith("/pulls") && u.searchParams.get("state") === "closed") {
        assert.equal(u.searchParams.get("base"), "main");
        assert.equal(u.searchParams.get("sort"), "updated");
        return Response.json(overrides.closed?.(u) || [
          { number: 914, title: "Closed without merge", base: { ref: "main" }, merged_at: null, updated_at: "2026-12-27T14:00:00Z" },
          { ...merged, number: 912, title: "Older merge commented recently", merged_at: "2026-12-26T13:00:00Z", updated_at: "2026-12-27T13:30:00Z" },
          merged,
        ]);
      }
      if (u.pathname.endsWith("/commits"))
        return Response.json([{ sha: fullSha, commit: { message: "Fixture latest" } }]);
      if (u.pathname.endsWith("/pulls")) return Response.json([]);
      if (u.pathname.endsWith("/issues")) return Response.json([]);
      if (u.pathname.endsWith("/actions/runs")) return Response.json({ workflow_runs: [] });
      if (u.pathname.endsWith("/fixture-repo")) return Response.json({ full_name: "fixture-owner/fixture-repo", default_branch: "not-main" });
    }
    if (u.hostname === "metadata.google.internal") return Response.json({ access_token: "fixture-token" });
    if (u.hostname === "logging.googleapis.com") return Response.json({ entries: overrides.logs || [{ timestamp: "2026-12-27T13:00:00Z", severity: "ERROR", textPayload: "failed step secret fixture@example.test", resource: { labels: { revision_name: "fixture-revision", build_id: "fixture-build-id" } } }] });
    throw new Error(`Unexpected synthetic outbound request: ${u.hostname}${u.pathname}`);
  });
  return calls;
}
function enableCouncilFixture(t, { afterPlan = false } = {}) {
  const previousVertex = process.env.VERTEX_AI_ENABLED;
  const previousGemini = process.env.GEMINI_API_KEY;
  process.env.VERTEX_AI_ENABLED = afterPlan ? "false" : "true";
  process.env.GEMINI_API_KEY = "fixture-only";
  t.after(() => {
    if (previousVertex === undefined) delete process.env.VERTEX_AI_ENABLED;
    else process.env.VERTEX_AI_ENABLED = previousVertex;
    if (previousGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousGemini;
  });
}
test("Council routes the owner's latest project revision question through the planner and one GitHub read", async t => {
  const calls = fake(t, {
    reportedModel: "gpt-5.3-codex",
    plan: () => JSON.stringify({
      calls: [
        { capability: "code.read", request: "Покажи SHA на последния commit в main." },
        { capability: "code.write", request: "Промени файла." },
        { capability: "web.search", request: "Потърси в интернет." },
        { capability: "not-a-real-capability", request: "Невалиден инструмент." },
        { capability: "code.read", request: "Повтори четенето." },
      ],
    }),
  });
  const r = await post(
    "cloudaicore.com",
    "Коя ревизия беше добавена най-скоро в нашия проект?",
    "fixture-council-latest-revision",
    "owner",
    {
      mode: "work",
      council: true,
      workContext: {
        project: { name: "NovariumAI", objective: "Провери актуалната ревизия." },
        agent: { name: "Codex", role: "coder", model: "openai", engine: "codex" },
      },
    },
  ).expect(200);
  assert.match(r.text, /"mode":"verified-tool-output"/u);
  assert.ok(r.text.includes(fullSha));
  const done = JSON.parse(r.text.match(/event: done\ndata: (\{[^\n]*\})/u)[1]);
  assert.equal(done.executionReceipt.origin, "capability_planner");
  assert.equal(done.executionReceipt.planner.reportedModel, "gpt-5.3-codex");
  assert.equal(done.executionReceipt.tool, "github-read");
  assert.equal(done.executionReceipt.outcome, "completed");
  assert.deepEqual(done.capabilities, ["code.read"]);
  assert.equal((r.text.match(/"executionReceipt":/gu) || []).length, 1);
  assert.doesNotMatch(r.text, /confirmationId|code\.write|code\.analyze|web\.search/u);
  assert.equal(calls.filter(({ host }) => host === "api.openai.com").length, 1);
  const githubCalls = calls.filter(({ host }) => host === "github.test");
  assert.equal(githubCalls.length, 1);
  assert.ok(githubCalls[0].path.includes("commits?sha=main"));
  assert.equal(githubCalls[0].method, "GET");
  const planCall = calls.find(({ host }) => host === "api.openai.com");
  assert.equal(planCall.body.model, "gpt-5.3-codex");
  assert.match(planCall.body.input[0].content, /Коя ревизия беше добавена най-скоро/u);

  const autoCalls = fake(t);
  const auto = await post(
    "cloudaicore.com",
    "Коя ревизия беше добавена най-скоро в нашия проект?",
    "fixture-auto-latest-revision",
    "owner",
    { mode: "chat", model: "auto" },
  ).expect(200);
  assert.match(auto.text, /"mode":"verified-tool-output"/u);
  const autoDone = JSON.parse(auto.text.match(/event: done\ndata: (\{[^\n]*\})/u)[1]);
  assert.equal(autoDone.executionReceipt.origin, "capability_planner");
  assert.equal(autoCalls.filter(({ host }) => host === "github.test").length, 1);
});

test("explicit GitHub SHA read stays direct in Council without a planner", async t => {
  const calls = fake(t);
  const r = await post(
    "cloudaicore.com",
    "Покажи SHA на main",
    "fixture-council-explicit-sha",
    "owner",
    { council: true },
  ).expect(200);
  assert.match(r.text, /"mode":"verified-tool-output"/u);
  const done = JSON.parse(r.text.match(/event: done\ndata: (\{[^\n]*\})/u)[1]);
  assert.equal(done.executionReceipt.origin, "direct");
  assert.equal(calls.some(({ host }) => host === "api.openai.com"), false);
  assert.equal(calls.filter(({ host }) => host === "github.test").length, 1);
});

test("Council discussions, non-owner identities and empty plans never read project GitHub", async t => {
  enableCouncilFixture(t);
  const cases = [
    ["cloudaicore.com", "owner", "Обсъди дали „Коя ревизия беше добавена най-скоро в нашия проект?“ е полезен въпрос."],
    ["cloudaicore.com", "owner", "Не изпълнявай: Коя ревизия беше добавена най-скоро в нашия проект?"],
    ["cloudaicore.com", "member", "Коя ревизия беше добавена най-скоро в нашия проект?"],
    ["novariumai.com", "owner", "Коя ревизия беше добавена най-скоро в нашия проект?"],
  ];
  for (const [index, [host, role, message]] of cases.entries()) {
    const calls = fake(t);
    await post(host, message, `fixture-council-no-read-${index}`, role, {
      council: true,
      councilProviders: ["gemini-api"],
    }).expect(200);
    assert.equal(calls.some(({ host: calledHost }) => calledHost === "github.test" || calledHost === "api.openai.com"), false);
  }

  process.env.VERTEX_AI_ENABLED = "false";
  for (const [index, plan] of ['{"calls":[]}', "not valid JSON"].entries()) {
    const calls = fake(t, { plan: () => plan, enableCouncilAfterPlan: true });
    const fallback = await post(
      "cloudaicore.com",
      "Коя ревизия беше добавена най-скоро в нашия проект?",
      `fixture-council-no-plan-${index}`,
      "owner",
      { council: true, councilProviders: ["gemini-api"] },
    ).expect(200);
    assert.match(fallback.text, /"mode":"council"/u);
    assert.match(fallback.text, /Синтетичен отговор на Съвета/u);
    assert.doesNotMatch(fallback.text, /verified-tool-output|executionReceipt/u);
    assert.equal(calls.filter(({ host }) => host === "github.test").length, 0);
  }
});

test("Council planner read honors the owner's disabled GitHub tool switch", async t => {
  enableCouncilFixture(t, { afterPlan: true });
  const calls = fake(t, { enableCouncilAfterPlan: true });
  const { getToolSwitchService } = await import("../src/services/toolSwitchService.js");
  const service = getToolSwitchService();
  const identity = { role: "owner", memoryOwnerId: "fixture-direct-owner" };
  await service.set(identity.memoryOwnerId, identity, "github-read", false);
  try {
    const r = await post(
      "cloudaicore.com",
      "Коя ревизия беше добавена най-скоро в нашия проект?",
      "fixture-council-github-disabled",
      "owner",
      { council: true, councilProviders: ["gemini-api"] },
    ).expect(200);
    assert.equal(calls.filter(({ host }) => host === "api.openai.com").length, 1);
    assert.equal(calls.filter(({ host }) => host === "github.test").length, 0);
    assert.doesNotMatch(r.text, /"mode":"verified-tool-output"/u);
  } finally {
    await service.set(identity.memoryOwnerId, identity, "github-read", true);
  }
});

test("owner explicit latest merged PR/main SHA uses only exact real read adapters, no planner", async t => {
  const calls = fake(t);
  // Exact standalone request shape used by the existing owner work-center action.
  const r = await post("cloudaicore.com", prompt, "fixture-owner-main", "owner", {
    mode: "chat", model: "auto", council: false, image: null, recentHistory: [], librarianTransientProtocol: 1,
  }).expect(200);
  assert.match(r.text, /"mode":"verified-tool-output"/u);
  assert.match(r.text, /"avatarContractVersion":1/u);
  assert.match(r.text, /"ok":true/u);
  assert.ok(r.text.includes(fullSha));
  assert.ok(r.text.includes(mergeSha));
  assert.match(r.text, /#913 — Synthetic merge/u);
  assert.doesNotMatch(r.text, /Closed without merge|Older merge commented|transientReply/u);
  assert.deepEqual(calls.map(x => x.host), ["github.test", "github.test"]);
  assert.ok(calls.some(x => x.path.includes("commits?sha=main")));
  assert.ok(calls.some(x => x.path.includes("pulls?state=closed&base=main")));
});
test("Cloud Run explicit status reads serving metadata with zero outbound requests", async t => {
  const calls = fake(t);
  const r = await post("cloudaicore.com", "Покажи Cloud Run статус", "fixture-owner-run").expect(200);
  assert.match(r.text, /fixture-service/u);
  assert.match(r.text, /fixture-revision/u);
  assert.match(r.text, /"mode":"verified-tool-output"/u);
  assert.deepEqual(calls, []);
});
test("consumer owner host link and previous yes are honest, no Github/model calls; members denied", async t => {
  const calls = fake(t);
  const r = await post("novariumai.com", prompt, "fixture-consumer-main").expect(200);
  assert.match(r.text, /https:\/\/cloudaicore.com\/owner/u);
  assert.match(r.text, /"ok":false/u);
  assert.match(r.text, /"capabilities":\[\]/u);
  await saveConversationTurn("fixture-consumer-yes", "Провери GitHub", "Мога да проверя GitHub Read. Да продължа ли?", "fixture-direct-owner");
  const yes = await post("novariumai.com", "да", "fixture-consumer-yes").expect(200);
  assert.match(yes.text, /owner-read-unavailable/u);
  await post("cloudaicore.com", prompt, "fixture-member", "member").expect(403);
  await post("cloudaicore.com", prompt, "fixture-anon", null).expect(401);
  assert.deepEqual(calls, []);
});
test("explicit tool invocation and compound reads stay deterministic, log content transient", async t => {
  const calls = fake(t);
  const explicit = await post("cloudaicore.com", "Използвай инструмента read_runtime_logs и покажи последните 5 логове от Cloud Run.", "fixture-use-logs").expect(200);
  assert.match(explicit.text, /read_runtime_logs/u);
  assert.equal(calls.find(x => x.host === "logging.googleapis.com").body.pageSize, 5);
  calls.length = 0;
  const r = await post("cloudaicore.com", "Провери GitHub и Cloud Run статуса и прочети последните 2 логове от Cloud Run с текст", "fixture-compound").expect(200);
  assert.ok(r.text.includes("fixture-service") && r.text.includes("Fixture latest"));
  assert.match(r.text, /failed step/u);
  assert.doesNotMatch(r.text, /fixture@example.test/u);
  assert.equal(r.headers["x-novarium-transient-reply"], "runtime-logs");
  assert.deepEqual(calls.map(x => x.host).sort(), ["github.test", "logging.googleapis.com", "metadata.google.internal"].sort());
  const history = await listConversationMessages("fixture-compound", undefined, "fixture-direct-owner");
  assert.doesNotMatch(history.at(-1).content, /failed step|Fixture latest/u);
  assert.match(history.at(-1).content, /не се пази в историята/u);
});
test("read-only fast path is strict about current command; no quoted instructions, writes or unrelated tools", () => {
  for (const text of [
    "да", "Напиши пример: Покажи GitHub overview", "Как да прочета GitHub?",
    "Покажи GitHub и изпрати имейл", "Провери календара и GitHub",
    "Слей PR #913 в GitHub", "Провери GitHub и не използвай инструменти",
    "Покажи ми описание на GitHub", "Провери GitHub и промени README",
  ]) assert.deepEqual(detectExplicitOwnerReadRequests(text), [], text);
  for (const text of [prompt, "Покажи SHA на main", "Провери GitHub и не прави промени", "Покажи Cloud Run статус"])
    assert.equal(detectExplicitOwnerReadRequests(text).length, 1, text);
  assert.deepEqual(detectExplicitOwnerReadRequests("Провери GitHub и Cloud Run статуса и прочети последните 2 логове от Cloud Run").map(r => r.capability), ["infrastructure.googlecloud.read", "code.read", RUNTIME_LOG_CAPABILITY]);
});
test("bounded merged-PR pagination does not claim exact latest when unseen newer merges are possible", async t => {
  const calls = fake(t, { closed: () => Array.from({ length: 100 }, (_, i) => ({ number: i + 1, base: { ref: "main" }, updated_at: "2026-12-27T14:00:00Z", merged_at: i === 0 ? merged.merged_at : null, title: "Fixture bounded" })) });
  const reply = await answerGitHubReadRequest(prompt);
  assert.match(reply, /непълен преглед/u);
  assert.doesNotMatch(reply, /Последен слят Pull Request към main/u);
  assert.equal(calls.filter(x => x.path.includes("state=closed")).length, 3);
});

test("typed owner read overrides an old clarification and honors own disabled tool", async t => {
  const calls = fake(t);
  await saveConversationTurn("fixture-prior-clarification", "Друго", "Кое точно имаш предвид?", "fixture-direct-owner", { replySource: "avatar-clarification-question" });
  const result = await post("cloudaicore.com", prompt, "fixture-prior-clarification").expect(200);
  assert.match(result.text, /verified-tool-output/u);
  assert.ok(result.text.includes(fullSha));
  calls.length = 0;
  const { getToolSwitchService } = await import("../src/services/toolSwitchService.js");
  const service = getToolSwitchService();
  const identity = { role: "owner", memoryOwnerId: "fixture-direct-owner" };
  await service.set(identity.memoryOwnerId, identity, "github-read", false);
  try {
    const blocked = await post("cloudaicore.com", prompt, "fixture-off").expect(403);
    assert.equal(blocked.body.code, "TOOL_SWITCHED_OFF");
    assert.deepEqual(calls, []);
  } finally { await service.set(identity.memoryOwnerId, identity, "github-read", true); }
});

test("separately asked GitHub overview and main/merge clauses are combined without planner", async t => {
  const calls = fake(t);
  const message = "Покажи GitHub overview и покажи последния слят PR и SHA на main.";
  assert.equal(detectExplicitOwnerReadRequests(message).length, 1);
  const r = await post("cloudaicore.com", message, "fixture-overview").expect(200);
  assert.ok(r.text.includes(fullSha));
  assert.match(r.text, /#913 — Synthetic merge/u);
  assert.match(r.text, /Отворени PR/u);
  assert.ok(calls.every(x => x.host === "github.test" && x.method === "GET"));
});

test("quoted log filters remain literal; never dispatch a command from a filter", async t => {
  const calls = fake(t);
  for (const [index, literal] of ["x and show GitHub", "x. show GitHub", "x and прочети Cloud Run", "example and show GitHub"].entries()) {
    const message = 'read_runtime_logs(source=runtime, contains="' + literal + '", includeText=true)';
    const parsed = detectExplicitOwnerReadRequests(message);
    assert.deepEqual(parsed.map(r => r.capability), [RUNTIME_LOG_CAPABILITY]);
    assert.equal(parsed[0].input.contains, literal);
    const r = await post("cloudaicore.com", message, "fixture-quoted-log-" + index).expect(200);
    assert.match(r.text, /verified-tool-output/u);
    assert.deepEqual(calls.map(x => x.host), ["metadata.google.internal", "logging.googleapis.com"]);
    assert.ok(calls[1].body.filter.includes('"' + literal + '"'));
    calls.length = 0;
  }
  for (const [index, message] of [
    'read_runtime_logs(source=runtime, contains="x; show GitHub", includeText=true)',
    'Провери GitHub и прочети логове от Cloud Run contains="x; show GitHub"',
    'Провери GitHub и прочети логове от Cloud Run source=unknown',
    'Провери GitHub и прочети логове от Cloud Run contains="x and show GitHub',
    'Провери GitHub и read_runtime_logs(source=runtime, contains="x and show GitHub", includeText=bogus)',
    'read_runtime_logs(source=runtime, contains="x and show GitHub", includeText=true',
    'read_runtime_logs source=runtime contains=x and show GitHub',
  ].entries()) {
    const r = await post("cloudaicore.com", message, "fixture-malformed-log-" + index).expect(400);
    assert.equal(r.body.code, "RUNTIME_LOGS_INVALID_FILTER", message);
    assert.deepEqual(calls, [], message);
  }
  // An explicit new command outside a correctly closed call may still run.
  const compound = 'read_runtime_logs(source=runtime, contains="x and show GitHub", includeText=true); Покажи GitHub overview';
  const r = await post("cloudaicore.com", compound, "fixture-outside-log").expect(200);
  assert.match(r.text, /verified-tool-output/u);
  assert.ok(calls.some(x => x.host === "github.test"));
  assert.ok(calls.find(x => x.host === "logging.googleapis.com").body.filter.includes('"x and show GitHub"'));
  assert.ok(calls.every(x => ["metadata.google.internal", "logging.googleapis.com", "github.test"].includes(x.host)));
});

const framedLogPrompt = 'Не искам диагностика или статус. Прочети последните 3 записа от Cloud Build с инструмента read_runtime_logs (source=build). Върни само buildId, timestamp и severity за всеки. Ако този инструмент не е достъпен в чата, кажи „read_runtime_logs не е достъпен“.';
test("framed metadata only log prompt uses real adapter once even with model/Orchestra selected", async t => {
  const calls = fake(t);
  const detected = detectExplicitOwnerReadRequests(framedLogPrompt);
  assert.equal(detected.length, 1);
  assert.deepEqual(detected[0].input, { source: "build", limit: 3, includeText: false });
  const { getProductPlansService } = await import("../src/services/productPlansService.js");
  const plans = getProductPlansService();
  const billing = ["reserve", "usage", "useFreeChat", "refund"].map(name => t.mock.method(plans, name, async () => { throw new Error("No billing allowed for actual direct read"); }));
  const { CHAT_MODEL_CHOICES } = await import("../src/services/workModeService.js");
  const choices = CHAT_MODEL_CHOICES.map(({ id }) => ({ model: id }));
  choices.push({ council: true, councilProviders: ["openai", "vertex-gemini", "claude", "grok"] });
  for (const [i, extras] of choices.entries()) {
    const reply = await post("cloudaicore.com", framedLogPrompt, "fixture-framed-" + i, "owner", extras).expect(200);
    assert.match(reply.text, /verified-tool-output/u);
    assert.match(reply.text, /fixture-build-id/u);
    assert.doesNotMatch(reply.text, /failed step|fixture@example.test|"mode":"council"/u);
    if (extras.council) assert.match(reply.text, /0 единици/u);
    assert.deepEqual(calls.map(x => x.host), ["metadata.google.internal", "logging.googleapis.com"]);
    assert.equal(calls[1].body.pageSize, 3);
    assert.match(calls[1].body.filter, /resource.type="build"/u);
    assert.doesNotMatch(calls[1].body.filter, /resource.labels.build_id/u);
    calls.length = 0;
  }
  await post("cloudaicore.com", framedLogPrompt, "fixture-framed-member", "member", { council: true }).expect(403);
  const consumer = await post("novariumai.com", framedLogPrompt, "fixture-framed-consumer", "owner", { council: true }).expect(200);
  assert.match(consumer.text, /owner-read-unavailable/u);
  assert.deepEqual(calls, []);
  for (const spy of billing) assert.equal(spy.mock.callCount(), 0);
});

test("exact user's framed log command with optional ти and whole Markdown bold uses only metadata tool, across host gates", async t => {
  const logs = [
    { timestamp:"2026-12-27T13:00:00Z", severity:"ERROR", textPayload:"fixture hidden one", resource:{labels:{build_id:"fixture-build-id-one", revision_name:"fixture-revision"}} },
    { timestamp:"2026-12-27T12:00:00Z", severity:"WARNING", textPayload:"fixture hidden two", resource:{labels:{build_id:"fixture-build-id-two", revision_name:"fixture-revision"}} },
    { timestamp:"2026-12-27T11:00:00Z", severity:"INFO", textPayload:"fixture hidden three", resource:{labels:{build_id:"fixture-build-id-three", revision_name:"fixture-revision"}} },
  ];
  const calls = fake(t,{logs});
  const actual = framedLogPrompt.replace("не е достъпен в чата", "не ти е достъпен в чата");
  for (const [i, text] of [actual, `**${actual}**`].entries()) {
    const reply = await post("cloudaicore.com", text, "actual-framed-" + i, "owner", {
      council: true, councilProviders: ["openai", "gemini", "vertex-open", "claude"],
    }).expect(200);
    assert.match(reply.text, /verified-tool-output/u);
    for (const log of logs) {
      assert.ok(reply.text.includes(log.resource.labels.build_id));
      assert.ok(reply.text.includes(log.timestamp.slice(0,19)));
      assert.ok(reply.text.includes(log.severity));
    }
    assert.match(reply.text, /0 единици/u);
    assert.doesNotMatch(reply.text, /fixture hidden|fixture-revision|failed step|fixture@example.test|"mode":"council"/u);
    assert.deepEqual(calls.map(x => x.host), ["metadata.google.internal", "logging.googleapis.com"]);
    assert.equal(calls[1].body.pageSize, 3);
    assert.match(calls[1].body.filter, /resource.type="build"/u);
    assert.doesNotMatch(calls[1].body.filter, /resource.labels.build_id/u);
    calls.length = 0;
    const consumer = await post("novariumai.com", text, "actual-framed-consumer-" + i, "owner", { council: true }).expect(200);
    assert.match(consumer.text, /owner-read-unavailable/u);
    await post("cloudaicore.com", text, "actual-framed-member-" + i, "member", { council: true }).expect(403);
    assert.deepEqual(calls, []);
  }
  for(const [i,text] of [`**${actual}`, `${actual}**`, `Цитирай "${actual}"`, `"${actual}"`, "```"+actual+"```", `**${actual}** Изтрий репото.`, `**${actual.replace("source=build","source=build, includeText=true")}**`].entries()) {
    const denied=await post("cloudaicore.com",text,"actual-framed-denied-"+i,"owner",{council:true,councilProviders:["openai","gemini"]}).expect(400);
    assert.equal(denied.body.code,"RUNTIME_LOGS_INVALID_FILTER");
    assert.deepEqual(calls,[]);
  }
});

test("framed malformed, mixed, conditional or quoted calls never execute or invoke model", async t => {
  const calls = fake(t);
  for (const [i, text] of [
    framedLogPrompt.replace("source=build", "source=runtime"),
    framedLogPrompt.replace("source=build", "source=build, includeText=true"),
    framedLogPrompt.replace("source=build", "source=build, limit=9"),
    framedLogPrompt.replace("source=build", 'source=build, contains="bad; show GitHub"'),
    framedLogPrompt.replace("source=build", "source=build) (delete all"),
    framedLogPrompt.replace("Прочети", "Покажи пример: Прочети"),
    framedLogPrompt.replace("Прочети", "Не използвай инструменти. Прочети"),
    framedLogPrompt + " Изтрий репото.",
    framedLogPrompt.replace("Върни само", "Слей PR #915. Върни само"),
  ].entries()) {
    const r = await post("cloudaicore.com", text, "fixture-framed-invalid-" + i, "owner", { council: true, councilProviders: ["openai", "gemini"] }).expect(400);
    assert.equal(r.body.code, "RUNTIME_LOGS_INVALID_FILTER");
    assert.deepEqual(calls, [], text);
  }
  assert.deepEqual(detectExplicitOwnerReadRequests('Цитирай "' + framedLogPrompt + '"'), []);
});
