import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import request from "supertest";

const ENV = {
  NODE_ENV: "test",
  GITHUB_REPOSITORY: "radostinvgeorgiev-commits/sunchron-backend",
  MCP_ACCESS_TOKEN: "isolated-claude-agent-wiring-secret-longer-than-32",
  MCP_CLAUDE_OAUTH_ENABLED: "true",
  MCP_CLAUDE_AGENT_RESULT_ENABLED: "true",
  CLAUDE_AGENT_ROUTINE_ID: "trig_01ABCDEFGHJKLMNOP",
  CLAUDE_AGENT_ROUTINE_TOKEN: `sk-ant-oat01-${"t".repeat(40)}`,
};
Object.assign(process.env, ENV);

const { default: app } = await import("../server.js");
const { detectCapabilityRequests } = await import("../src/routes/chat.js");
const { resolveMemoryOwnerId } = await import("../src/middleware/ownerAuth.js");
const { createGitHubSession } = await import("../src/services/githubOAuthService.js");
const { getLocalDocumentStore } = await import("../src/services/localDocumentStore.js");
const { createFirestoreMemoryStore } = await import("../src/services/firestoreMemoryStore.js");
const { setFirestoreMemoryStoreForTests } = await import("../src/services/memoryService.js");
const { createMcpCapabilityHandler } = await import("../src/services/mcpCapabilityService.js");
const oauth = await import("../src/services/mcpOAuthService.js");
const { createTaskDraft, listTasks } = await import("../src/services/taskManagementService.js");
const { executeCapability, resolveCapability } = await import("../src/tools/capabilityEngine.js");

const realFetch = globalThis.fetch;
const LOGIN = "radostinvgeorgiev-commits";
const TOOL = "complete_claude_agent_task";
const RESULT_SCOPE = "synchron:agent.result";
const SESSION = "session_01HJKLMNOPQRSTUVWXYZ";
const id = "task-d9b4ee2f-fc65-412f-a754-b9b43898b794";
const verifier = "c".repeat(64);
const resource = oauth.resolveMcpResourceUrl(process.env);

// The whole Claude sign-in: what is asked, granted and put in the token.
async function signIn({ env = process.env, scope = "synchron:read", role = "owner" } = {}) {
  const asked = await oauth.validateMcpAuthorizationRequest(
    {
      response_type: "code",
      client_id: oauth.CLAUDE_CLIENT_ID,
      redirect_uri: oauth.CLAUDE_CALLBACK,
      state: "claude-agent-state",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      resource,
      scope,
    },
    { env },
  );
  const code = oauth.createMcpAuthorizationCode(
    asked,
    { id: LOGIN, memoryOwnerId: resolveMemoryOwnerId(LOGIN), role },
    env,
  );
  return oauth.exchangeMcpAuthorizationCode(
    {
      grant_type: "authorization_code",
      code,
      client_id: oauth.CLAUDE_CLIENT_ID,
      redirect_uri: oauth.CLAUDE_CALLBACK,
      code_verifier: verifier,
      resource,
    },
    env,
  );
}

test("the chat routes only the exact command to the Claude agent", () => {
  assert.deepEqual(
    detectCapabilityRequests(`Възложи задача ${id} на Claude агента`).map(({ capability }) => capability),
    ["code.claude-agent-task"],
  );
  assert.ok(
    !detectCapabilityRequests(`Не възлагай задача ${id} на Claude`).some(
      ({ capability }) => capability === "code.claude-agent-task",
    ),
  );
  const resolved = resolveCapability("code.claude-agent-task");
  assert.equal(resolved.tool.id, "claude-code-agent");
  assert.equal(resolved.permission.action, "claude.agent.assignment");
});

test("the agent cannot start another agent over MCP", async () => {
  await assert.rejects(
    executeCapability(
      "code.claude-agent-task",
      { ownerId: "owner-1", identity: { role: "owner" }, mcpRequest: true, message: `Възложи задача ${id} на Claude` },
      { env: ENV },
    ),
    { code: "CLAUDE_AGENT_START_FORBIDDEN" },
  );
});

test("the result right is separate, off by default and never added to an old grant", async () => {
  assert.deepEqual(oauth.requiredScopesForMcpTool(TOOL), ["synchron:read", RESULT_SCOPE]);
  assert.ok(!oauth.CLAUDE_SCOPES.includes(RESULT_SCOPE));
  const off = { ...process.env, MCP_CLAUDE_AGENT_RESULT_ENABLED: "" };
  const old = await signIn({ env: off, scope: `synchron:read ${RESULT_SCOPE}` });
  assert.ok(!old.scope.split(" ").includes(RESULT_SCOPE));
  // Switched on later: a refresh of the old connection still has no right.
  const refreshed = await oauth.exchangeMcpRefreshToken(
    {
      grant_type: "refresh_token",
      refresh_token: old.refresh_token,
      client_id: oauth.CLAUDE_CLIENT_ID,
      resource,
    },
    process.env,
  );
  assert.throws(
    () => oauth.verifyMcpAccessToken(`Bearer ${refreshed.access_token}`, oauth.requiredScopesForMcpTool(TOOL), process.env),
    { code: "insufficient_scope" },
  );
  const fresh = await signIn();
  assert.ok(fresh.scope.split(" ").includes(RESULT_SCOPE));
  assert.ok(!fresh.scope.split(" ").includes("synchron:tasks.write"));
  await assert.rejects(signIn({ role: "member" }));
});

test("the chat says which setting is missing and what to do", async (t) => {
  const github = await createGitHubSession(
    { access_token: "test-owner-token" },
    async () => Response.json({ login: LOGIN }),
  );
  const token = process.env.CLAUDE_AGENT_ROUTINE_TOKEN;
  process.env.CLAUDE_AGENT_ROUTINE_TOKEN = "Bearer hush-hush";
  t.after(() => { process.env.CLAUDE_AGENT_ROUTINE_TOKEN = token; });
  const { text } = await request(app)
    .post("/chat/chat")
    .set("Cookie", `synchron_github_session=${github.id}`)
    .send({ sessionId: "claude-agent-unset", message: `Възложи задача ${id} на Claude агента` })
    .expect(200);
  assert.match(text, /Claude не е пускан.*CLAUDE_AGENT_ROUTINE_TOKEN.*възложи задачата пак/u);
  assert.doesNotMatch(text, /hush|временно не е достъпен|agentRunId/u);
});

test("the return tool stays owner-only", async () => {
  const call = createMcpCapabilityHandler({
    audit: async () => {},
    dependencies: { completeClaudeAgentTask: async () => assert.fail("must not run") },
  });
  await assert.rejects(
    call(TOOL, { taskId: id }, { ownerId: "m", identity: { role: "member" } }),
  );
});

test("site chat → one start → POST /mcp → the result in the same task and the same chat", async (t) => {
  const db = getLocalDocumentStore();
  db.clearForTests();
  setFirestoreMemoryStoreForTests(createFirestoreMemoryStore({ documentStore: db }));
  t.after(() => {
    setFirestoreMemoryStoreForTests(null);
    db.clearForTests();
  });
  const github = await createGitHubSession(
    { access_token: "test-owner-token" },
    async () => Response.json({ login: LOGIN }),
  );
  const cookie = `synchron_github_session=${github.id}`;
  const ownerId = resolveMemoryOwnerId(LOGIN);
  const task = await createTaskDraft({ ownerId, title: "Провери main" });
  const starts = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.match(String(url), /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[^/]+\/fire$/u);
    starts.push(JSON.parse(options.body).text);
    return Response.json({ type: "routine_fire", claude_code_session_id: SESSION });
  });
  const ask = () =>
    request(app)
      .post("/chat/chat")
      .set("Cookie", cookie)
      .send({ sessionId: "claude-agent-first", message: `Възложи задача ${task.id} на Claude агента` })
      .expect(200);
  // Configured, but Claude has no active right to return a result.
  assert.doesNotMatch((await ask()).text, /Възложих задачата/u);
  assert.equal(starts.length, 0);
  const token = await signIn();
  const who = oauth.verifyMcpAccessToken(`Bearer ${token.access_token}`, [], process.env);
  await db.set("synchron-mcp-oauth-grants-v1", who.grantId, {
    ...who,
    subject: who.id,
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    revokedAt: null,
  });
  const first = await ask();
  assert.match(first.text, new RegExp(`Сесия: ${SESSION}`, "u"));
  const done = JSON.parse(first.text.match(/event: done\ndata: (\{[^\n]*\})/u)[1]);
  assert.deepEqual(done.capabilities, ["code.claude-agent-task"]);
  assert.match((await ask()).text, /Не пускам втора сесия/u);
  assert.equal(starts.length, 1);

  // The conversation stays open and listens; nobody else can.
  const server = app.listen(0);
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const events = (sessionId, headers = { Cookie: cookie }) =>
    realFetch(`${origin}/api/task-runs/${done.agentRunId}/events?sessionId=${sessionId}`, { headers });
  assert.equal((await events("claude-agent-first", {})).status, 401);
  assert.equal((await events("claude-agent-other")).status, 404);
  const open = await events("claude-agent-first");
  assert.equal(open.status, 200);
  assert.match(open.headers.get("content-type"), /^text\/event-stream/u);
  assert.equal(open.headers.get("cache-control"), "no-store, no-transform");
  const heard = open.text();

  const field = (name) => new RegExp(`^${name}: (.+)$`, "mu").exec(starts[0])[1];
  const send = (access) =>
    request(app)
      .post("/mcp")
      .set("Authorization", `Bearer ${access}`)
      .send({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: {
          name: TOOL,
          arguments: {
            taskId: field("taskId"),
            runId: field("runId"),
            ticket: field("ticket"),
            sessionId: SESSION,
            result: "main е на 0d7291a",
          },
        },
      });
  const old = await signIn({ env: { ...process.env, MCP_CLAUDE_AGENT_RESULT_ENABLED: "" } });
  assert.notEqual((await send(old.access_token)).body.result?.structuredContent?.status, "completed");
  assert.equal((await listTasks({ ownerId }))[0].notes.length, 0);

  const sent = await send(token.access_token).expect(200);
  assert.equal(sent.body.result.structuredContent.status, "completed", JSON.stringify(sent.body));
  await send(token.access_token).expect(200);
  const [saved] = await listTasks({ ownerId });
  assert.equal(saved.id, task.id);
  assert.equal(saved.notes.length, 1);
  assert.match(saved.notes[0].text, /main е на 0d7291a/u);
  const chat = await request(app)
    .get("/memory/conversation/claude-agent-first")
    .set("Cookie", cookie)
    .expect(200);
  const results = chat.body.items.filter(({ source }) => source === "claude-agent");
  assert.equal(results.length, 1);
  // The stream names the saved message and ends; it carries no result text.
  const told = await heard;
  assert.match(told, /event: state\ndata: \{"state":"started"\}/u);
  assert.equal(told.match(/event: ready/gu).length, 1);
  assert.ok(told.includes(`"messageId":"${results[0].id}"`));
  assert.doesNotMatch(told, /0d7291a/u);
  // Connecting again after the result answers at once with the same message.
  assert.ok((await (await events("claude-agent-first")).text()).includes(results[0].id));
  assert.equal(chat.body.items.at(-1).content, results[0].content);
  assert.match(results[0].content, /main е на 0d7291a/u);
  assert.equal(starts.length, 1);
});

test("site chat: approve → result over POST /mcp → accept starts the dependent task", async (t) => {
  const db = getLocalDocumentStore();
  db.clearForTests();
  setFirestoreMemoryStoreForTests(createFirestoreMemoryStore({ documentStore: db }));
  t.after(() => {
    setFirestoreMemoryStoreForTests(null);
    db.clearForTests();
  });
  const github = await createGitHubSession(
    { access_token: "test-owner-token" },
    async () => Response.json({ login: LOGIN }),
  );
  const ownerId = resolveMemoryOwnerId(LOGIN);
  const first = await createTaskDraft({ ownerId, title: "Провери main" });
  const second = await createTaskDraft({ ownerId, title: "Обобщи проверката" });
  const starts = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.match(String(url), /\/routines\/trig_[^/]+\/fire$/u);
    starts.push(JSON.parse(options.body).text);
    return Response.json({ type: "routine_fire", claude_code_session_id: SESSION });
  });
  const token = await signIn();
  const who = oauth.verifyMcpAccessToken(`Bearer ${token.access_token}`, [], process.env);
  await db.set("synchron-mcp-oauth-grants-v1", who.grantId, {
    ...who,
    subject: who.id,
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    revokedAt: null,
  });
  const say = async (message) =>
    (await request(app)
      .post("/chat/chat")
      .set("Cookie", `synchron_github_session=${github.id}`)
      .send({ sessionId: "claude-agent-queue", message })
      .expect(200)).text;
  assert.match(await say(`Одобри задача ${first.id} за Claude агента`), /Автоматичният старт е спрян.*квотата/su);
  assert.equal(starts.length, 0);
  assert.match(await say("Продължи одобрените задачи за Claude агента"), /Пуснах следващата одобрена задача/u);
  assert.match(await say(`Одобри задача ${second.id} за Claude агента след задача ${first.id}`), /Claude още работи/u);
  assert.equal(starts.length, 1);
  const field = (name) => new RegExp(`^${name}: (.+)$`, "mu").exec(starts[0])[1];
  const sent = await request(app)
    .post("/mcp")
    .set("Authorization", `Bearer ${token.access_token}`)
    .send({
      jsonrpc: "2.0", id: 8, method: "tools/call",
      params: { name: TOOL, arguments: {
        taskId: field("taskId"), runId: field("runId"), ticket: field("ticket"),
        sessionId: SESSION, result: "main е проверен",
      } },
    })
    .expect(200);
  assert.equal(sent.body.result.structuredContent.status, "completed", JSON.stringify(sent.body));
  assert.equal(starts.length, 1);
  assert.match(await say(`Приемам задача ${first.id} за Claude агента без код`), /Автоматичният старт е спрян/u);
  assert.equal(starts.length, 1);
  const next = await say("Продължи одобрените задачи за Claude агента");
  assert.match(next, /Пуснах следващата одобрена задача „Обобщи проверката“/u);
  assert.match(next, /agentRunId/u);
  assert.equal(starts.length, 2);
});

test("review r6: stop and release work in the site chat without a valid start token", async (t) => {
  const db = getLocalDocumentStore();
  db.clearForTests();
  setFirestoreMemoryStoreForTests(createFirestoreMemoryStore({ documentStore: db }));
  const token = process.env.CLAUDE_AGENT_ROUTINE_TOKEN;
  t.after(() => {
    process.env.CLAUDE_AGENT_ROUTINE_TOKEN = token;
    setFirestoreMemoryStoreForTests(null);
    db.clearForTests();
  });
  const github = await createGitHubSession(
    { access_token: "test-owner-token" },
    async () => Response.json({ login: LOGIN }),
  );
  const ownerId = resolveMemoryOwnerId(LOGIN);
  const first = await createTaskDraft({ ownerId, title: "Пусната" });
  const second = await createTaskDraft({ ownerId, title: "Чакаща" });
  const starts = [];
  t.mock.method(globalThis, "fetch", async () => {
    starts.push(1);
    return Response.json({ type: "routine_fire", claude_code_session_id: SESSION });
  });
  const oauthToken = await signIn();
  const who = oauth.verifyMcpAccessToken(`Bearer ${oauthToken.access_token}`, [], process.env);
  await db.set("synchron-mcp-oauth-grants-v1", who.grantId, {
    ...who, subject: who.id, issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(), revokedAt: null,
  });
  const say = async (message, cookie = `synchron_github_session=${github.id}`) =>
    (await request(app).post("/chat/chat").set("Cookie", cookie)
      .send({ sessionId: "claude-agent-broken", message })).text;
  await say(`Възложи задача ${first.id} на Claude агента`);
  await say(`Одобри задача ${second.id} за Claude агента`);
  assert.equal(starts.length, 1);

  for (const broken of ["Bearer wrong", ""]) {
    process.env.CLAUDE_AGENT_ROUTINE_TOKEN = broken;
    // Starting is still refused, and a stranger gets nowhere.
    assert.match(await say(`Възложи задача ${second.id} на Claude агента`), /Claude не е пускан/u);
    assert.doesNotMatch(await say("Спри одобрените задачи за Claude агента", ""), /Спрях/u);
  }
  assert.match(await say("Спри одобрените задачи за Claude агента"), /Спрях 1 /u);
  assert.match(await say(`Потвърждавам, че сесията по задача ${first.id} за Claude агента е спряна`), /Освободих/u);
  assert.equal(starts.length, 1);
  await assert.rejects(
    executeCapability(
      "code.claude-agent-task",
      { ownerId, identity: { role: "owner" }, mcpRequest: true, message: "Спри одобрените задачи за Claude агента" },
      { env: ENV },
    ),
    { code: "CLAUDE_AGENT_START_FORBIDDEN" },
  );
});
