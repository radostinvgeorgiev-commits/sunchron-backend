import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import request from "supertest";

process.env.NODE_ENV = "test";
process.env.GITHUB_REPOSITORY = "radostinvgeorgiev-commits/sunchron-backend";
Object.assign(process.env, {
  MCP_CLAUDE_AGENT_RESULT_ENABLED: "true",
  CLAUDE_AGENT_ROUTINE_ID: "trig_01ABCDEFGHJKLMNOP",
  CLAUDE_AGENT_ROUTINE_TOKEN: `sk-ant-oat01-${"t".repeat(40)}`,
  GITHUB_SIGNAL_OIDC_AUDIENCE: "https://novariumai.com/api/internal/claude-agent/published",
  GITHUB_SIGNAL_REPOSITORY_ID: "1123899492",
  CLAUDE_AGENT_REVIEWER_GITHUB_ID: "",
});

const { default: app } = await import("../server.js");
const { createGitHubSignalVerifier, githubSignalConfig, GITHUB_OIDC_ISSUER } =
  await import("../src/services/githubActionsSignalAuth.js");
const { completeClaudeAgentTask, dispatchClaudeAgentTask, reconcilePublication } =
  await import("../src/services/claudeAgentSessionService.js");
const { getLocalDocumentStore } = await import("../src/services/localDocumentStore.js");
const { createTaskDraft, listTasks } = await import("../src/services/taskManagementService.js");
const { ACCEPTANCE_CONTRACTS, runAcceptanceContract } = await import("../src/services/acceptanceContracts.js");
const { listTaskRuns, setFirestoreTaskRunStoreForTests } = await import("../src/services/taskRunService.js");
const { createFirestoreTaskRunStore } = await import("../src/services/firestoreTaskRunStore.js");

const REPO = "radostinvgeorgiev-commits/sunchron-backend";
const COPILOT = { id: 175728472, login: "copilot-pull-request-reviewer[bot]", type: "Bot" };
const approval = (change = {}) => ({ id: 7, user: COPILOT, state: "APPROVED", commit_id: HEAD, ...change });
const OWNER = "primary-user";
const HEAD = "a".repeat(40);
const MERGE = "c".repeat(40);
const RUNS = "synchron-task-runs-v1";
const CHECKS = ["test (22)", "test (22.22.2)", "robot", "Analyze JavaScript and TypeScript (javascript-typescript)", "CodeQL"];
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1" };
const workflow = `${REPO}/.github/workflows/production-smoke.yml@refs/heads/main`;

let serial = 0;
function token(change = {}, { key = privateKey, header = {} } = {}) {
  const seconds = Math.floor(Date.now() / 1000);
  const claims = {
    iss: GITHUB_OIDC_ISSUER, aud: process.env.GITHUB_SIGNAL_OIDC_AUDIENCE, repository: REPO,
    repository_id: "1123899492", ref: "refs/heads/main", ref_type: "branch", event_name: "push",
    workflow_ref: workflow, job_workflow_ref: workflow, runner_environment: "github-hosted",
    sha: MERGE, jti: `jti-${(serial += 1)}`, iat: seconds, nbf: seconds - 5, exp: seconds + 300, ...change,
  };
  const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${part({ alg: "RS256", kid: "k1", ...header })}.${part(claims)}`;
  return `Bearer ${body}.${sign("RSA-SHA256", Buffer.from(body), key).toString("base64url")}`;
}

// GitHub as the server sees it: the identity keys, one pull request and the
// smoke status. Claude's start endpoint is counted.
function world(t) {
  const db = getLocalDocumentStore();
  db.clearForTests();
  setFirestoreTaskRunStoreForTests(createFirestoreTaskRunStore({ env: process.env, documentStore: db }));
  t.after(() => { setFirestoreTaskRunStoreForTests(null); db.clearForTests(); });
  const w = {
    db, fires: [], smoke: "success", head: HEAD, reviews: [], down: false,
    files: [{ filename: "src/routes/mcpOAuthRouter.js" }], commits: [],
    author: { id: 244208523, login: "radostinvgeorgiev-commits" }, live: MERGE,
  };
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    // The server's own check reads the real app, as the public host serves it.
    if (url.startsWith("https://novariumai.com/")) {
      const path = new URL(url).pathname;
      if (path === "/health") return Response.json({ commit: w.live });
      const served = await request(app).get(path).set("Host", "novariumai.com");
      return new Response(served.text, { status: served.status });
    }
    if (url === `${GITHUB_OIDC_ISSUER}/.well-known/openid-configuration`) {
      return Response.json({ issuer: GITHUB_OIDC_ISSUER, jwks_uri: `${GITHUB_OIDC_ISSUER}/.well-known/jwks` });
    }
    if (url === `${GITHUB_OIDC_ISSUER}/.well-known/jwks`) return Response.json({ keys: [jwk] });
    if (url.includes("/fire")) {
      w.fires.push(url);
      return Response.json({ type: "routine_fire", claude_code_session_id: `session_01TESTSESSION${w.fires.length}` });
    }
    if (w.down) return new Response("{}", { status: 502 });
    if (url.includes("/status")) {
      await w.hold?.();
      return Response.json({ statuses: [{ context: "synchron/production-smoke", state: w.smoke }] });
    }
    if (url.includes("/check-runs")) {
      return Response.json({ check_runs: CHECKS.map((name) => ({ name, status: "completed", conclusion: "success" })) });
    }
    if (url.includes("/reviews")) return Response.json(w.reviews);
    if (url.includes("/commits?")) return Response.json(w.commits);
    if (url.includes("/files")) return Response.json(w.files);
    assert.match(url, /\/pulls\/12$/u);
    return Response.json({
      number: 12, state: "closed", merged: true, merged_at: "2027-01-02T00:00:00Z", merge_commit_sha: MERGE,
      head: { sha: w.head }, base: { ref: "main", repo: { owner: { id: 244208523 } } }, user: w.author,
      changed_files: w.changed ?? w.files.length,
    });
  });
  return w;
}

const identity = {
  id: "subject-1", role: "owner", memoryOwnerId: OWNER, clientId: "synchron-claude", grantId: "grant-1",
  scopes: ["synchron:read", "synchron:agent.result"],
};
const env = process.env;
const executeWrite = async ({ execute }) => execute();

// A → B approved, A started by the owner, and A's result returned while the
// pull request was not there to read.
async function returned(t) {
  const w = world(t);
  await w.db.set("synchron-mcp-oauth-grants-v1", "grant-1", {
    ...identity, subject: identity.id, expiresAt: "2030-01-01T00:00:00Z", revokedAt: null,
  });
  w.a = (await createTaskDraft({ ownerId: OWNER, title: "А: код" })).id;
  w.b = (await createTaskDraft({ ownerId: OWNER, title: "Б: след А" })).id;
  const deps = { env, documentStore: w.db, executeWrite };
  const say = (message) => dispatchClaudeAgentTask({ ownerId: OWNER, role: "owner", sessionId: "chat-1", message }, deps);
  await say(`Одобри задача ${w.a} за Claude агента с приемане mcp-oauth-discovery`);
  await say(`Одобри задача ${w.b} за Claude агента след задача ${w.a}`);
  let text;
  await dispatchClaudeAgentTask(
    { ownerId: OWNER, role: "owner", sessionId: "chat-1", message: "Продължи одобрените задачи за Claude агента" },
    { ...deps, fetchImpl: async (url, options) => { text = JSON.parse(options.body).text; return fetch(url, options); } },
  );
  w.down = true;
  const field = (name) => new RegExp(`^${name}: (.+)$`, "mu").exec(text)[1];
  await completeClaudeAgentTask(identity, {
    taskId: field("taskId"), runId: field("runId"), ticket: field("ticket"), sessionId: "session_01TESTSESSION1",
    result: `Готово: https://github.com/${REPO}/pull/12 head ${HEAD}`,
  }, deps);
  w.down = false;
  w.run = async (taskId) =>
    (await w.db.queryEqual(RUNS, "mode", "claude-agent")).map(({ data }) => data)
      .find((data) => data.claudeAgent.taskId === taskId);
  w.post = (authorization = token(), body) =>
    request(app).post("/api/internal/claude-agent/published").set("Authorization", authorization).send(body);
  return w;
}

test("only the exact workflow identity of a push to main is accepted", async (t) => {
  world(t);
  const verify = createGitHubSignalVerifier();
  const config = githubSignalConfig();
  const ok = await verify(token({ jti: "one" }), config);
  assert.deepEqual(ok, { commitSha: MERGE, jti: "one" });
  // A direct job, as the smoke workflow is, may carry no reusable-workflow claim.
  assert.deepEqual(await verify(token({ jti: "direct", job_workflow_ref: undefined }), config), {
    commitSha: MERGE, jti: "direct",
  });
  const seconds = Math.floor(Date.now() / 1000);
  for (const [name, authorization] of Object.entries({
    forged: token({}, { key: other }),
    unsigned: token({}, { header: { alg: "none" } }),
    unknownKey: token({}, { header: { kid: "k2" } }),
    issuer: token({ iss: "https://evil.example" }),
    audience: token({ aud: "https://novariumai.com/mcp" }),
    repository: token({ repository: "someone/else" }),
    repositoryId: token({ repository_id: "1" }),
    branch: token({ ref: "refs/heads/claude/x" }),
    tag: token({ ref_type: "tag" }),
    scheduled: token({ event_name: "schedule" }),
    pullRequest: token({ event_name: "pull_request_target" }),
    manual: token({ event_name: "workflow_dispatch" }),
    workflow: token({ workflow_ref: workflow.replace("production-smoke", "ui-robot") }),
    reusable: token({ job_workflow_ref: "someone/else/.github/workflows/x.yml@refs/heads/main" }),
    selfHosted: token({ runner_environment: "self-hosted" }),
    commit: token({ sha: "main" }),
    noId: token({ jti: "" }),
    expired: token({ exp: seconds - 1 }),
    stale: token({ iat: seconds - 3_600 }),
    future: token({ iat: seconds + 3_600, nbf: seconds + 3_600 }),
    text: "Bearer published",
  })) assert.equal(await verify(authorization, config), null, name);
});

test("the signal observes A once, releases nothing without a live proof and fires nothing", async (t) => {
  const w = await returned(t);
  assert.equal((await w.run(w.a)).claudeAgent.observation, undefined);
  assert.equal((await w.post("Bearer forged")).status, 401);
  // Evidence written into the body is never read.
  const sent = token();
  const first = await w.post(sent, { live: "passed", review: "approved", taskId: w.a });
  assert.deepEqual([first.status, first.body], [200, { status: "processed" }]);
  const run = await w.run(w.a);
  assert.equal(run.claudeAgent.observation.stage, "published");
  assert.match(run.nextAction, /Няма независима проверка/u);
  assert.equal(run.claudeAgent.acceptance, undefined);
  assert.equal((await listTasks({ ownerId: OWNER })).find(({ id }) => id === w.a).status, "draft");
  assert.equal(w.fires.length, 1);
  assert.equal((await w.post(sent)).status, 409);
  assert.equal((await w.post()).status, 200);
  assert.equal((await w.run(w.a)).checkpoints.length, run.checkpoints.length);
  // The records of used tokens are not runs of the person.
  assert.equal((await listTaskRuns({ ownerId: OWNER })).length, 2);
});

test("a signal GitHub does not confirm, or that cannot be read, is not used up", async (t) => {
  const w = await returned(t);
  const sent = token();
  w.smoke = "failure";
  assert.equal((await w.post(sent)).status, 503);
  w.smoke = "success";
  w.down = true;
  assert.equal((await w.post(sent)).status, 503);
  w.down = false;
  // A restarted server knows nothing but the database.
  const restarted = await import("../src/services/claudeAgentSessionService.js?restart=1");
  const signal = { ownerId: OWNER, commitSha: MERGE, jti: "same" };
  assert.equal((await restarted.reconcilePublication(signal, { env, documentStore: w.db, executeWrite })).status, "processed");
  assert.equal((await reconcilePublication(signal, { env, documentStore: w.db, executeWrite })).status, "replayed");
  assert.equal((await w.run(w.a)).claudeAgent.observation.stage, "published");
});

// Counts the reconciliations: each reads the pull request of A once.
function counting(w) {
  const pulls = () => globalThis.fetch.mock.calls.filter(({ arguments: [url] }) => /\/pulls\/12$/u.test(String(url))).length;
  const start = pulls();
  return () => pulls() - start;
}

test("the same token sent twice at once is worked on once", async (t) => {
  const w = await returned(t);
  const reconciled = counting(w);
  const sent = token();
  // The first call is held inside its work while the same token arrives again.
  let entered;
  let finish;
  const inside = new Promise((resolve) => { entered = resolve; });
  const held = new Promise((resolve) => { finish = resolve; });
  w.hold = () => { w.hold = null; entered(); return held; };
  const first = w.post(sent).then((answer) => answer);
  await inside;
  const second = await w.post(sent);
  assert.deepEqual([second.status, second.body], [503, { status: "in_progress" }]);
  assert.equal(reconciled(), 0);
  finish();
  assert.equal((await first).status, 200);
  assert.equal(reconciled(), 1);
  // Both past the first read at once: the conditional claim lets one through.
  const other = token();
  const both = await Promise.all([w.post(other), w.post(other)]);
  assert.equal(both.filter(({ status }) => status === 200).length, 1);
  assert.equal(reconciled(), 2);
  assert.equal((await w.post(sent)).status, 409);
  assert.equal(reconciled(), 2);
});

// The claim itself, with two servers that both saw no record.
test("two servers that both saw an unused token: one works", async (t) => {
  const w = await returned(t);
  const reconciled = counting(w);
  let waiting = 0;
  let open;
  const both = new Promise((resolve) => { open = resolve; });
  const server = () => {
    let first = true;
    return { ...w.db, commitOperations: async (operations) => {
      if (first) { first = false; if ((waiting += 1) === 2) open(); await both; }
      return w.db.commitOperations(operations);
    } };
  };
  const signal = { ownerId: OWNER, commitSha: MERGE, jti: "twice" };
  const restarted = await import("../src/services/claudeAgentSessionService.js?server=b");
  const answers = await Promise.all([
    reconcilePublication(signal, { env, documentStore: server(), executeWrite }),
    restarted.reconcilePublication(signal, { env, documentStore: server(), executeWrite }),
  ]);
  assert.equal(waiting, 2);
  assert.deepEqual(answers.map(({ status }) => status).sort(), ["in_progress", "processed"]);
  assert.equal(reconciled(), 1);
});

test("a token whose work failed or whose server died is not lost", async (t) => {
  const w = await returned(t);
  const signal = { ownerId: OWNER, commitSha: MERGE, jti: "crash" };
  let clock = Date.now();
  const run = (over = {}) => reconcilePublication(signal, { env, documentStore: w.db, executeWrite, now: () => clock, ...over });
  // Work that does not finish gives the claim back at once.
  assert.equal((await run({ readStatuses: async () => { throw new Error("github"); } })).status, "not_confirmed");
  w.down = true;
  assert.equal((await run()).status, "not_confirmed");
  w.down = false;
  // A server that never finishes keeps the claim only for the lease.
  let reached;
  const entered = new Promise((resolve) => { reached = resolve; });
  run({ readStatuses: () => { reached(); return new Promise(() => {}); } });
  await entered;
  assert.equal((await run()).status, "in_progress");
  clock += 121_000;
  assert.equal((await run()).status, "processed");
  assert.equal((await run()).status, "replayed");
  assert.equal((await w.run(w.a)).claudeAgent.observation.stage, "published");
});

test("the contract matches what the real app serves, for either canonical name, and nothing else", async (t) => {
  const w = world(t);
  const configured = process.env.MCP_RESOURCE_URL;
  t.after(() => {
    if (configured === undefined) delete process.env.MCP_RESOURCE_URL;
    else process.env.MCP_RESOURCE_URL = configured;
  });
  const run = () => runAcceptanceContract("mcp-oauth-discovery", { commitSha: w.live, fetchImpl: fetch });
  for (const [resource, passed] of [
    ["https://cloudaicore.com/mcp", true],
    ["https://novariumai.com/mcp", true],
    ["https://other.example/mcp", false],
  ]) {
    process.env.MCP_RESOURCE_URL = resource;
    assert.equal((await run()).passed, passed, resource);
  }
  assert.ok(Object.isFrozen(ACCEPTANCE_CONTRACTS["mcp-oauth-discovery"].expect.authorizationServers));
});

test("signal → trusted review → the server's check of the real app accepts A once", async (t) => {
  const w = await returned(t);
  trust(t);
  w.reviews = [approval()];
  // The site still serves another commit: nothing is accepted.
  w.live = "d".repeat(40);
  assert.equal((await w.post()).status, 200);
  assert.match((await w.run(w.a)).nextAction, /точния слят commit/u);
  w.live = MERGE;
  await Promise.all([w.post(), w.post()]);
  const a = await w.run(w.a);
  assert.equal(a.claudeAgent.acceptance?.stage, "live", a.nextAction);
  assert.equal(a.claudeAgent.acceptance.by, "server-check");
  assert.equal(a.claudeAgent.acceptance.check.plan, "mcp-oauth-discovery");
  assert.equal(a.claudeAgent.acceptance.reviewer, COPILOT.login);
  assert.equal((await listTasks({ ownerId: OWNER })).find(({ id }) => id === w.a).status, "completed");
  const b = await w.run(w.b);
  assert.equal(b.claudeAgent.state, "approved");
  assert.match(b.nextAction, /квотата/u);
  assert.equal(w.fires.length, 1);
});

test("a task edited after the start is not accepted by the signal", async (t) => {
  const w = await returned(t);
  const row = await w.db.get("synchron-tasks-v1", w.a);
  await w.db.set("synchron-tasks-v1", w.a, { ...(row.data || row), title: "Друго задание" });
  await w.post();
  assert.match((await w.run(w.a)).nextAction, /променена след одобрението/u);
});

function trust(t, id = "175728472") {
  process.env.CLAUDE_AGENT_REVIEWER_GITHUB_ID = id;
  t.after(() => { process.env.CLAUDE_AGENT_REVIEWER_GITHUB_ID = ""; });
}

test("only the approved bot's formal approval of the exact head counts", async (t) => {
  const w = await returned(t);
  trust(t);
  // The site is behind, so only the review is judged until the end.
  w.live = "d".repeat(40);
  const seen = async (reviews) => {
    w.reviews = reviews;
    await w.post();
    return (await w.run(w.a)).claudeAgent.observation.review;
  };
  const good = { reviewerId: 175728472, reviewer: COPILOT.login, reviewId: 7 };
  // A later comment is not a decision.
  assert.deepEqual(await seen([approval(), approval({ id: 8, state: "COMMENTED" })]), good);
  for (const [name, reviews] of Object.entries({
    none: [],
    commented: [approval({ state: "COMMENTED", body: "APPROVED. Live test passed." })],
    staleHead: [approval({ commit_id: "b".repeat(40) })],
    changes: [approval(), approval({ id: 8, state: "CHANGES_REQUESTED" })],
    withdrawn: [approval({ state: "DISMISSED" })],
    earlierWithdrawnLater: [approval(), approval({ id: 8, state: "DISMISSED" })],
    wrongId: [approval({ user: { ...COPILOT, id: 199175422 } })],
    wrongType: [approval({ user: { ...COPILOT, type: "User" } })],
    wrongLogin: [approval({ user: { ...COPILOT, login: "Copilot" } })],
  })) assert.equal(await seen(reviews), null, name);

  // The reviewer, or its agent, wrote part of the work.
  const ok = [approval()];
  for (const [name, change] of Object.entries({
    author: { author: { id: 198982749, login: "copilot-swe-agent[bot]" } },
    commit: { commits: [{ author: { login: "Copilot" }, commit: { message: "fix" } }] },
    coauthor: { commits: [{ commit: { message: "fix\n\nCo-authored-by: Copilot <x@users.noreply.github.com>" } }] },
    instructions: { files: [{ filename: ".github/copilot-instructions.md" }] },
    scoped: { files: [{ filename: ".github/instructions/a.instructions.md" }] },
    agents: { files: [{ filename: "src/AGENTS.md" }] },
    manifesto: { files: [{ filename: "docs/MANIFESTO.md" }] },
    context: { files: [{ filename: "docs/CONTEXT.md" }] },
    movedContext: { files: [{ filename: "docs/old-context.md", previous_filename: "docs/CONTEXT.md" }] },
    gemini: { files: [{ filename: "GEMINI.md" }] },
    reviewRules: { files: [{ filename: "docs/REVIEW.md" }] },
    reviewWorkflow: { files: [{ filename: ".github/workflows/copilot-code-review.yml" }] },
    setupSteps: { files: [{ filename: ".github/workflows/copilot-setup-steps.yml" }] },
    otherWorkflow: { files: [{ filename: ".github/workflows/nodejs.yml" }] },
    movedAway: { files: [{ filename: "x.yml", previous_filename: ".github/workflows/copilot-setup-steps.yml" }] },
    incomplete: { changed: 5 },
    renamed: { files: [{ filename: "docs/old.md", previous_filename: "AGENTS.md" }] },
  })) {
    const before = { author: w.author, commits: w.commits, files: w.files, changed: w.changed };
    Object.assign(w, change);
    assert.equal(await seen(ok), null, name);
    Object.assign(w, before);
  }
  // With every guard passed, the review and the server's check accept.
  w.live = MERGE;
  assert.deepEqual(await seen(ok), good);
  const a = await w.run(w.a);
  assert.equal(a.claudeAgent.acceptance.by, "server-check");
  assert.equal(w.fires.length, 1);
});

test("an identity that is not approved in code is never trusted, whatever the setting", async (t) => {
  const w = await returned(t);
  for (const id of ["199175422", "244208523", "not-a-number"]) {
    trust(t, id);
    w.reviews = [approval({ user: { id: Number(id), login: "someone", type: "Bot" } })];
    await w.post();
    assert.ok(!(await w.run(w.a)).claudeAgent.observation.review, id);
  }
});

test("without its settings the signal address does nothing", async (t) => {
  const w = await returned(t);
  const audience = process.env.GITHUB_SIGNAL_OIDC_AUDIENCE;
  t.after(() => { process.env.GITHUB_SIGNAL_OIDC_AUDIENCE = audience; });
  const sent = token();
  process.env.GITHUB_SIGNAL_OIDC_AUDIENCE = "";
  assert.equal((await w.post(sent)).status, 404);
  assert.equal((await w.run(w.a)).claudeAgent.observation, undefined);
});
