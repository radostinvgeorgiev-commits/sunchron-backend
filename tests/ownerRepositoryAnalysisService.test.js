import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeOwnerRepositoryFile, isOwnerRepositoryAnalysisIntent, parseOwnerRepositoryAnalysis,
} from "../src/services/ownerRepositoryAnalysisService.js";
import request from "supertest";
import express from "express";
import { readFile } from "node:fs/promises";

const repository = "radostinvgeorgiev-commits/sunchron-backend";
const path = "src/example.js";
const sha = "a".repeat(40);
const blob = "b".repeat(40);
const token = "github-owner-test-token";
const source = 'export const ok = true;\nconst apiKey = "a-fake-key-123456";\n// ' + token;
const fileSize = Buffer.byteLength(source);
const command = `Анализирай GitHub файл ${path} с избрания модел`;
const baseInput = {
  message: command, identity: { role: "owner" }, githubSessionId: "owner-session", modelChoice: "grok", capabilitiesOff: new Set(),
  env: { GROK_API_KEY: "test-grok-model-key", VERTEX_AI_ENABLED: "true", VERTEX_AI_PROJECT_ID: "novarium-test-12345", VERTEX_AI_LOCATION: "global" },
};

function fixtures() {
  const calls = [];
  const deps = {
    resolveSession: async (id) => {
      calls.push("session");
      assert.equal(id, "owner-session");
      return { login: "radostinvgeorgiev-commits", accessToken: token, expiresAt: Date.now() + 60_000 };
    },
    getBase: async (repo, options) => {
      calls.push("base");
      assert.equal(repo, repository);
      assert.equal(options.requireAuthenticated, true);
      assert.equal(options.accessToken, token);
      return sha;
    },
    getTree: async (repo, ref) => {
      calls.push("tree");
      assert.equal(repo, repository);
      assert.equal(ref, sha);
      return [
        { path, sha: blob, size: fileSize, type: "blob", mode: "100644" },
        { path: "src/other.js", sha: blob, size: 12, type: "blob", mode: "100644" },
      ];
    },
    getFile: async (name, repo, ref, options) => {
      calls.push("file");
      assert.equal(name, path);
      assert.equal(repo, repository);
      assert.equal(ref, sha);
      assert.equal(options.requireAuthenticated, true);
      return { path, sha: blob, content: source };
    },
    request: async (options) => {
      calls.push([options.provider, options.model]);
      const prompt = JSON.stringify(options.input);
      assert.match(prompt, /export const ok = true/u);
      assert.match(prompt, /REDACTED_SECRET/u);
      assert.match(prompt, new RegExp(sha, "u"));
      assert.doesNotMatch(prompt, /a-fake-key-123456|github-owner-test-token|src\/other\.js|test-grok-model-key/u);
      assert.equal(Object.hasOwn(options, "accessToken"), false);
      return { provider: options.provider, model: options.model, reportedModel: options.model, text: "Проверка на синтетичен файл." };
    },
  };
  return { calls, deps };
}

test("explicit owner command allows only one safe path and no extra instructions", () => {
  assert.deepEqual(parseOwnerRepositoryAnalysis(command), { path });
  assert.deepEqual(parseOwnerRepositoryAnalysis("Analyze GitHub file `src/example.js` with the selected model."), { path });
  for (const bad of [
    "Анализирай GitHub", "Анализирай GitHub файл src/example.js src/other.js с избрания модел",
    "Анализирай GitHub файл ../.env с избрания модел",
    "Анализирай GitHub файл src/credentials.js с избрания модел",
    "Анализирай GitHub файл .github/workflows/test.yml с избрания модел",
    command + " и публикувай",
  ]) {
    assert.equal(isOwnerRepositoryAnalysisIntent(bad), true);
    assert.equal(parseOwnerRepositoryAnalysis(bad), null);
  }
  assert.equal(isOwnerRepositoryAnalysisIntent("Кажи дали моделът може да анализира GitHub"), false);
});

test("Grok and DeepSeek get the same authenticated pinned source, not a connection token", async () => {
  for (const [modelChoice, expectedProvider, expectedModel] of [
    ["grok", "grok", "grok-4.5"],
    ["vertex-deepseek-v4.1-flash", "vertex-open", "deepseek-ai/deepseek-v4.1-flash-maas"],
  ]) {
    const {calls, deps} = fixtures();
    const result = await analyzeOwnerRepositoryFile({...baseInput, modelChoice}, deps);
    assert.deepEqual(calls, ["session", "base", "tree", "file", "session", [expectedProvider, expectedModel]]);
    assert.equal(result.sha, sha);
    assert.equal(result.provider, expectedProvider);
    assert.equal(result.model, expectedModel);
    assert.match(result.output, /само четене/u);
    assert.match(result.output, /Не са изпълнявани тестове, запис/u);
    assert.match(result.output, new RegExp(expectedModel, "u"));
    assert.doesNotMatch(result.output, /Claude провери/u);
  }
});

test("refuses member, missing scope/model, disabled or unreadable tools and unavailable engines before reads or AI", async () => {
  for (const [overrides, code] of [
    [{identity: {role: "member"}}, "REPO_ANALYSIS_OWNER_REQUIRED"],
    [{message: "Анализирай GitHub"}, "REPO_ANALYSIS_SCOPE_REQUIRED"],
    [{modelChoice: "auto"}, "REPO_ANALYSIS_MODEL_REQUIRED"],
    [{modelChoice: "grok-4.5"}, "REPO_ANALYSIS_MODEL_REQUIRED"],
    [{capabilitiesOff: new Set(["code.read"])}, "REPO_ANALYSIS_DISABLED"],
    [{capabilitiesOff: new Set(["code.analyze"])}, "REPO_ANALYSIS_DISABLED"],
    [{capabilitiesOff: Object.assign(new Set(), {unavailable: true})}, "REPO_ANALYSIS_DISABLED"],
    [{env: {...baseInput.env, CODEX_AGENT_ENABLED: "false"}}, "REPO_ANALYSIS_DISABLED"],
    [{env: {}}, "REPO_ANALYSIS_PROVIDER_UNAVAILABLE"],
  ]) {
    const {calls, deps} = fixtures();
    await assert.rejects(() => analyzeOwnerRepositoryFile({...baseInput, ...overrides}, deps), {code});
    assert.deepEqual(calls, []);
  }
});

test("revoked session or upstream error, symlink, large or mismatching file prevents any model call", async () => {
  for (const [overrides, code] of [
    [{resolveSession: async () => null}, "REPO_ANALYSIS_GITHUB_REQUIRED"],
    [{resolveSession: async () => ({login: "another-user", accessToken: token, expiresAt: Date.now() + 100_000})}, "REPO_ANALYSIS_GITHUB_REQUIRED"],
    [{getBase: async () => { throw Object.assign(new Error("revoked"), {code: "GITHUB_API_ERROR"}); }}, "GITHUB_API_ERROR"],
    [{getTree: async () => [{ path, sha: blob, size: fileSize, type: "blob", mode: "120000" }]}, "REPO_ANALYSIS_FILE_NOT_ALLOWED"],
    [{getTree: async () => [{ path, sha: blob, size: 64001, type: "blob", mode: "100644" }]}, "REPO_ANALYSIS_FILE_NOT_ALLOWED"],
    [{getFile: async () => ({ path, sha: "c".repeat(40), content: source })}, "REPO_ANALYSIS_FILE_MISMATCH"],
  ]) {
    const {calls, deps} = fixtures();
    await assert.rejects(() => analyzeOwnerRepositoryFile(baseInput, {...deps, ...overrides}), {code});
    assert.equal(calls.some(Array.isArray), false);
  }
});

test("disconnect while reading source blocks disclosure", async () => {
  const {calls, deps} = fixtures();
  let resolutions = 0;
  await assert.rejects(() => analyzeOwnerRepositoryFile(baseInput, {
    ...deps,
    resolveSession: async (id) => ++resolutions === 1 ? deps.resolveSession(id) : null,
  }), {code: "REPO_ANALYSIS_GITHUB_REQUIRED"});
  assert.equal(calls.some(Array.isArray), false);
  const second = fixtures();
  await assert.rejects(() => analyzeOwnerRepositoryFile({
    ...baseInput, readCapabilitiesOff: async () => new Set(["code.read"]),
  }, second.deps), {code: "REPO_ANALYSIS_DISABLED"});
  assert.equal(second.calls.some(Array.isArray), false);
});

test("actual provider failure never retries a different model", async () => {
  const {calls, deps} = fixtures();
  let requests = 0;
  await assert.rejects(() => analyzeOwnerRepositoryFile(baseInput, {...deps, request: async () => {
    requests += 1;
    return { provider: "vertex-gemini", model: "gemini", text: "wrong provider" };
  }}), {code: "REPO_ANALYSIS_PROVIDER_RESULT_INVALID"});
  assert.deepEqual(calls, ["session", "base", "tree", "file", "session"]);
  assert.equal(requests, 1);
});

test("real chat entry uses GitHub GET and the selected Grok model exactly once with transient response", async (t) => {
  Object.assign(process.env, {NODE_ENV: "test", GROK_API_KEY: "fake-api-key", GITHUB_REPOSITORY: repository});
  const { default: app } = await import("../server.js");
  const { createGitHubSession } = await import("../src/services/githubOAuthService.js");
  const { setToolSwitchServiceForTests } = await import("../src/services/toolSwitchService.js");
  const session = await createGitHubSession({ access_token: token }, async () => Response.json({ login: "radostinvgeorgiev-commits" }));
  setToolSwitchServiceForTests({ capabilitiesOff: async () => new Set() });
  t.after(() => setToolSwitchServiceForTests(null));
  const upstream = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const u = new URL(url);
    upstream.push(u.hostname + u.pathname);
    if (u.hostname === "api.github.com") {
      assert.equal(options.method || "GET", "GET");
      assert.equal(options.headers.Authorization, "Bearer " + token);
      if (u.pathname.endsWith("/git/ref/heads/main")) return Response.json({object: {sha}});
      if (u.pathname.endsWith("/git/trees/" + sha)) return Response.json({tree: [{path, sha: blob, size: fileSize, mode: "100644", type: "blob"}]});
      if (u.pathname.endsWith("/contents/" + path)) {
        assert.equal(u.searchParams.get("ref"), sha);
        return Response.json({type: "file", path, sha: blob, size: fileSize, content: Buffer.from(source).toString("base64")});
      }
    }
    if (u.hostname === "api.x.ai") {
      const body = JSON.parse(options.body);
      assert.equal(body.model, "grok-4.5");
      assert.equal(body.max_completion_tokens, 2000);
      assert.equal(Object.hasOwn(body, "max_tokens"), false);
      assert.doesNotMatch(options.body, /github-owner-test-token|a-fake-key-123456/u);
      assert.match(options.body, /export const ok = true/u);
      return Response.json({model: "grok-4.5", choices: [{message: {content: "Проверката е само на файл."}}]});
    }
    throw new Error("unexpected upstream " + u.hostname);
  });
  const noConsent = await request(app).post("/chat/chat")
    .set("Cookie", `synchron_github_session=${session.id}`).send({
      sessionId: "owner-scoped-unconfirmed", message: command, mode: "work",
      workContext: {project: {name: "NovariumAI"}, agent: {model: "grok", engine: "codex"}},
    }).expect(200);
  assert.match(noConsent.text, /REPO_ANALYSIS_CONSENT_REQUIRED/u);
  assert.deepEqual(upstream, []);
  const result = await request(app).post("/chat/chat")
    .set("Cookie", `synchron_github_session=${session.id}`).send({
      sessionId: "owner-scoped-repo", message: command, mode: "work", ownerRepositoryAnalysisConsent: true,
      workContext: {project: {name: "NovariumAI"}, agent: {model: "grok", engine: "codex"}},
    }).expect(200);
  assert.match(result.text, /owner-repository-analysis/u);
  assert.match(result.text, /"contextExcluded":true/u);
  assert.match(result.text, /"conversationPersisted":false/u);
  assert.match(result.text, /"provider":"grok","model":"grok-4.5"/u);
  assert.equal(upstream.length, 4);
  // Revoked access must not retry the same GitHub endpoint anonymously.
  upstream.length = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    upstream.push(new URL(url).hostname);
    return new Response("", {status: 401});
  });
  const denied = await request(app).post("/chat/chat")
    .set("Cookie", `synchron_github_session=${session.id}`).send({
      sessionId: "owner-scoped-revoked", message: command, mode: "work", ownerRepositoryAnalysisConsent: true,
      workContext: {project: {name: "NovariumAI"}, agent: {model: "grok", engine: "codex"}},
    }).expect(200);
  assert.match(denied.text, /"ok":false/u);
  assert.deepEqual(upstream, ["api.github.com"]);
});

test("member is denied at the chat entry before GitHub or AI network calls", async (t) => {
  const { default: router } = await import("../src/routes/chat.js");
  const memberApp = express();
  memberApp.use(express.json(), (req, _res, next) => {
    req.owner = { role: "member", memoryOwnerId: "test-member" };
    next();
  });
  memberApp.use("/chat", router);
  const fetchMock = t.mock.method(globalThis, "fetch", async () => { throw new Error("no upstream permitted"); });
  const result = await request(memberApp).post("/chat/chat").send({
    sessionId: "member-scoped-denied", message: command, mode: "work", ownerRepositoryAnalysisConsent: true,
    workContext: {project: {name: "NovariumAI"}, agent: {model: "grok", engine: "codex"}},
  }).expect(200);
  assert.match(result.text, /Само собственикът/u);
  assert.match(result.text, /"ok":false/u);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("browser does not add the private analysis or its partial results to subsequent model history", async () => {
  const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /const sentEntry = privateRepositoryTurn \? null : rememberConversationMessage\("user", messageText\)/u);
  assert.match(app, /if \(!privateRepositoryTurn\) rememberConversationMessage\("assistant", fullText\)/u);
  assert.match(app, /if \(!transientRuntimeLogs && !privateRepositoryTurn\) rememberConversationMessage\("assistant", partial\)/u);
  assert.match(app, /if \(!privateRepositoryTurn\) \{\s*talkReply = transientRuntimeLogs \? "" : fullText/u);
  assert.match(app, /if \(privateRepositoryTurn\) continue;\s*showAnswerSources/u);
});

function fixtureSource(content) {
  const part = fixtures();
  return {
    ...part,
    deps: {
      ...part.deps,
      getTree: async () => [{ path, sha: blob, size: Buffer.byteLength(content), type: "blob", mode: "100644" }],
      getFile: async () => ({ path, sha: blob, content }),
    },
  };
}

test("provider payload and returned text never contain recognized synthetic credentials", async () => {
  const fakeValues = [
    "ya29.synthetic_fake_google_oauth_token_001",
    "AKIAABCDEFGHIJKLMNOP",
    "fake-db-password",
    "synthetic-basic-credential",
    "fake password with multiple words",
    "xoxb-fake-slack-token-001",
    "sk-ant-fakeanthropickey123456",
    "github_pat_fakesyntheticgithubtoken001",
    "GOCSPX-fake_google_client_001",
    "fake cookie words with space",
    "fake API key with spaces",
  ];
  const sample = [
    "export const ok = true;",
    "// Bearer " + fakeValues[0],
    'AWS_ACCESS_KEY_ID="' + fakeValues[1] + '"',
    'const url = "postgresql://account:' + fakeValues[2] + '@example.test:5432/db";',
    'const headers = { "Authorization": "Basic ' + fakeValues[3] + '" };',
    'const SERVICE_PASSWORD = "' + fakeValues[4] + '";',
    'const slack = "' + fakeValues[5] + '";',
    'const fake = "' + fakeValues[6] + '";',
    'const alternate = "' + fakeValues[7] + '";',
    'const app = "' + fakeValues[8] + '";',
    'const options = { "Cookie": "' + fakeValues[9] + '" };',
    '// API Key: "' + fakeValues[10] + '"',
  ].join("\n");
  const { deps } = fixtureSource(sample);
  let calls = 0;
  const result = await analyzeOwnerRepositoryFile(baseInput, {
    ...deps,
    request: async (options) => {
      calls++;
      const payload = JSON.stringify(options.input);
      for (const value of fakeValues) assert.equal(payload.includes(value), false, "credential disclosed in synthetic prompt");
      assert.match(payload, /export const ok = true/u);
      assert.match(payload, /REDACTED_SECRET/u);
      assert.equal(options.requireReportedModel, true);
      // A mock malicious response tries to reintroduce the values. Its
      // output receives the same filtering before returning to browser.
      return { provider: options.provider, model: options.model, reportedModel: options.model, text: sample };
    },
  });
  assert.equal(calls, 1);
  for (const value of fakeValues) assert.equal(result.output.includes(value), false, "credential disclosed in synthetic output");
  assert.doesNotMatch(result.output, /postgresql:\/\/account|не може да съдържа тайни/u);
  assert.match(result.output, /филтърът не гарантира всички тайни/u);
});

test("ambiguous multi-line secrets, encoded/opaque data and private material fail closed before model call", async () => {
  for (const content of [
    'const credential = "first line\\\nsecond synthetic line";',
    'const config = { authorization:\n"unknown multiword value" };',
    'const apiToken = `first\nsecond`;',
    'const password="valid", authToken=`first\nsecond`;',
    'const credentialObject = {\nprivateData: "arbitrary values"\n};',
    '-----BEGIN PRIVATE KEY-----\nSYNTHETIC\n-----END PRIVATE KEY-----',
    '{"type":"service_account","private_key":"synthetic"}',
    'const unknown = "AbXk2RtQ8YzN4Wv7QpD9Er3Z";',
    'const unknown = "' + "abcd".repeat(30) + '";',
    String.raw`{"pass\u0077ord": "synthetic unknown secret"}`,
    'const obscured = "' + String.raw`\x61\x62\x63\x64` + '";',
  ]) {
    const { deps } = fixtureSource(content);
    let requests = 0;
    await assert.rejects(() => analyzeOwnerRepositoryFile(baseInput, {
      ...deps, request: async () => { requests++; return {}; },
    }), { code: "REPO_ANALYSIS_SENSITIVE_SOURCE" });
    assert.equal(requests, 0);
  }
  for (const filename of ["src/test.pem", "src/service-account.json", "src/backup-credentials.txt", "src/private-key.js", "src/keystore.p12", "src/ghp_syntheticfakecredential12345.js", "src/AbXk2RtQ8YzN4Wv7QpD9Er3Z.js"]) {
    assert.equal(parseOwnerRepositoryAnalysis(`Анализирай GitHub файл ${filename} с избрания модел`), null);
  }
});

test("uncertain unsafe output is blocked rather than written to browser", async () => {
  const { deps } = fixtures();
  await assert.rejects(() => analyzeOwnerRepositoryFile(baseInput, {
    ...deps,
    request: async (options) => ({ provider: options.provider, model: options.model, reportedModel: options.model, text: '-----BEGIN PRIVATE KEY-----\nSYNTHETIC' }),
  }), {code: "REPO_ANALYSIS_SENSITIVE_OUTPUT"});
});

test("same provider cannot substitute an unverified model or hide missing model metadata", async () => {
  for (const response of [
    { provider: "grok", model: "other-grok-model", reportedModel: "other-grok-model", text: "wrong" },
    { provider: "grok", model: "grok-4.5", reportedModel: "other-grok-model", text: "wrong" },
    { provider: "grok", model: "grok-4.5", text: "invented" },
    { provider: "grok", model: "grok-4.5", reportedModel: null, text: "invented" },
    { provider: "grok", model: "grok-4.5", reportedModel: "grok-4.5", text: "x".repeat(64001) },
  ]) {
    const { deps } = fixtures();
    let calls = 0;
    await assert.rejects(() => analyzeOwnerRepositoryFile(baseInput, {
      ...deps, request: async () => { calls++; return response; },
    }), {code: "REPO_ANALYSIS_PROVIDER_RESULT_INVALID"});
    assert.equal(calls, 1);
  }
});

test("disconnection during awaited capability lookup is rechecked before any provider disclosure", async () => {
  const { deps } = fixtures();
  let active = true;
  let providerCalls = 0;
  await assert.rejects(() => analyzeOwnerRepositoryFile({
    ...baseInput, readCapabilitiesOff: async () => {
      await Promise.resolve();
      active = false;
      return new Set();
    },
  }, {
    ...deps,
    resolveSession: async (id) => active ? deps.resolveSession(id) : null,
    request: async () => { providerCalls++; return {}; },
  }), { code: "REPO_ANALYSIS_GITHUB_REQUIRED" });
  assert.equal(providerCalls, 0);
});

test("transient actions are physically removed from both user/assistant turns and output stays plain text", async (t) => {
  const { JSDOM } = await import("jsdom");
  const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  const script = app.slice(app.indexOf("function restrictPrivateRepositoryTurn("), app.indexOf("function markAvatarChatTurn("));
  const dom = new JSDOM('<div class="user-turn"><button data-action="copy">copy</button><button data-action="edit">edit</button></div><div class="assistant-turn"><div class="message agent"></div><button data-action="copy">copy</button><button data-action="retry">retry</button><button data-action="retry-model">model</button><button data-action="remember">remember</button><button data-action="save-google">save</button><button data-action="open-panel">panel</button><button data-action="speak">speak</button></div>', {runScripts:"outside-only"});
  t.after(() => dom.window.close());
  const { restrict, plain } = dom.window.Function(script + "\nreturn {restrict: restrictPrivateRepositoryTurn, plain: renderPrivateRepositoryText}")();
  for (const turn of dom.window.document.querySelectorAll(".user-turn,.assistant-turn")) {
    turn.__request = {text: "private command"};
    restrict(turn);
    assert.equal(turn.classList.contains("context-excluded"), true);
    assert.equal(turn.__request, undefined);
    assert.deepEqual([...turn.querySelectorAll("button[data-action]")].map(b => b.dataset.action), ["copy"]);
  }
  const message = dom.window.document.querySelector(".message.agent");
  plain(message, '<img src="https://example.invalid/synthetic-source"><b>secret</b>');
  assert.equal(message.querySelector("img"), null);
  assert.match(message.textContent, /<img src=/u);
  assert.match(app, /contains\("context-excluded"\) && action !== "copy"/u);
  assert.match(app, /privateRepositoryTurn && manualSubmit === true && !automaticSpeech && !say && !resend && !modelOverride[^\n]*\n\s*\? \{ ownerRepositoryAnalysisConsent: true \}/u);
  const panel = await readFile(new URL("../public/doc-panel.js", import.meta.url), "utf8");
  assert.match(panel, /button\.closest\("\.context-excluded"\)/u);
});

test("the documented current model-selection source can be read through the sanitized pipeline with no remote call", async () => {
  const name = "src/services/workModeService.js";
  const content = await readFile(new URL("../" + name, import.meta.url), "utf8");
  const { deps } = fixtures();
  const result = await analyzeOwnerRepositoryFile({
    ...baseInput, message: `Анализирай GitHub файл ${name} с избрания модел`,
  }, {
    ...deps,
    getTree: async () => [{ path: name, sha: blob, size: Buffer.byteLength(content), type: "blob", mode: "100644" }],
    getFile: async () => ({ path: name, sha: blob, content }),
    request: async (options) => {
      assert.match(options.input[1].content, /deepseek-ai\/deepseek-v4\.1-flash-maas/u);
      return { provider: options.provider, model: options.model, reportedModel: options.model, text: "Synthetic only" };
    },
  });
  assert.equal(result.path, name);
});

test("automatic speech leaves repo transcript in composer for a fresh manual submission", async (t) => {
  const { JSDOM } = await import("jsdom");
  const source = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  const start = source.indexOf("function talkAfterListening()");
  const end = source.indexOf("\nfunction ", start + 1);
  const fn = source.slice(start, end);
  const dom = new JSDOM("<textarea id='input'></textarea>", {runScripts:"outside-only"});
  t.after(() => dom.window.close());
  const input = dom.window.document.getElementById("input");
  const state = {talkMode:true,chatBusy:false,talkEmpty:0};
  const calls = [];
  let stopped = 0;
  let notice = "";
  const handler = dom.window.Function("state", "elements", "TALK_STOP_WORDS", "TALK_MAX_EMPTY", "stopTalkMode", "sendMessage", "resizeChatInput", "talkListen", "chatText", "appendMessage", "restrictPrivateRepositoryTurn", fn + "\nreturn talkAfterListening")(
    state, {chatInput:input}, /stop/u, 3,
    () => { stopped++; state.talkMode=false; },
    (options) => { calls.push(options); },
    () => {}, () => {}, String,
    (_role, text) => { notice=text; return null; }, () => {},
  );
  input.value = command;
  handler();
  assert.equal(stopped,1);
  assert.equal(input.value,command);
  assert.equal(calls.length,0);
  assert.match(notice,/натисни/u);
  state.talkMode=true;
  input.value = "Синтетичен обикновен гласов въпрос";
  handler();
  assert.equal(calls.length,1);
  assert.equal(calls[0].automaticSpeech,true);
  assert.equal(calls[0].manualSubmit,undefined);
  assert.match(source,/manualSubmit = false,/u);
  assert.match(source,/sendMessage\(\{ manualSubmit: event\.isTrusted === true \}\)/u);
  assert.match(source,/privateRepositoryTurn && manualSubmit === true && !automaticSpeech/u);
});
