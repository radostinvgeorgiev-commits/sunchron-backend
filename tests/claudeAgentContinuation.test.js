import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { claudeAgentTaskIntent } from "../src/services/claudeAgentIntent.js";
import {
  claudeAgentRunToFollow,
  completeClaudeAgentTask,
  dispatchClaudeAgentTask,
  formatClaudeAgentDispatch,
  liveProven,
  reconcilePublication,
  REQUIRED_CHECKS,
} from "../src/services/claudeAgentSessionService.js";
import { createFirestoreTaskRunStore } from "../src/services/firestoreTaskRunStore.js";
import { createFirestoreTaskStore } from "../src/services/firestoreTaskStore.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import { addTaskNote, createTaskDraft, listTasks } from "../src/services/taskManagementService.js";
import {
  cancelTaskRun,
  clearTaskRuns,
  listTaskRuns,
  pauseTaskRun,
  setFirestoreTaskRunStoreForTests,
} from "../src/services/taskRunService.js";

const env = {
  CLAUDE_AGENT_ROUTINE_ID: "trig_01ABCDEFGHJKLMNOP",
  CLAUDE_AGENT_ROUTINE_TOKEN: `sk-ant-oat01-${"t".repeat(40)}`,
  MCP_CLAUDE_AGENT_RESULT_ENABLED: "true",
  CLAUDE_AGENT_REVIEWER_GITHUB_ID: "175728472",
};
const COPILOT = { id: 175728472, login: "copilot-pull-request-reviewer[bot]", type: "Bot" };
const GRANTS = "synchron-mcp-oauth-grants-v1";
const RUNS = "synchron-task-runs-v1";
const TASKS = "synchron-tasks-v1";
const ownerId = "owner-1";
const SHA = "a".repeat(40);
const identity = {
  id: "subject-1",
  role: "owner",
  memoryOwnerId: ownerId,
  clientId: "synchron-claude",
  grantId: "grant-1",
  scopes: ["synchron:read", "synchron:agent.result"],
};
const executeWrite = async ({ execute }) => execute();

async function world(t) {
  const db = createLocalDocumentStore();
  const client = createFirestoreTaskStore({ env, documentStore: db });
  setFirestoreTaskRunStoreForTests(createFirestoreTaskRunStore({ env, documentStore: db }));
  t.after(() => setFirestoreTaskRunStoreForTests(null));
  let clock = Date.parse("2026-12-31T01:00:00Z");
  const now = () => (clock += 1_000);
  const later = (ms) => { clock += ms; };
  await db.set(GRANTS, identity.grantId, {
    ...identity,
    subject: identity.id,
    expiresAt: "2030-01-01T00:00:00Z",
    revokedAt: null,
  });
  const calls = [];
  // The machinery is tested with an open quota gate; production has none.
  const w = { later, db, client, calls, pull: null, answer: null, statuses: [], gate: async () => ({ allowed: true }) };
  // The live site as the server's own check reads it.
  w.site = { commit: "c".repeat(40), metadata: {
    resource: "https://novariumai.com/mcp", authorization_servers: ["https://novariumai.com"],
    scopes_supported: ["synchron:read"],
  } };
  w.siteReads = [];
  w.fetchImpl = async (url, options) => {
    if (String(url).startsWith("https://novariumai.com/")) {
      w.siteReads.push(String(url));
      return Response.json(String(url).endsWith("/health") ? { commit: w.site.commit } : w.site.metadata);
    }
    calls.push(JSON.parse(options.body).text);
    if (w.answer) return w.answer();
    return Response.json({ type: "routine_fire", claude_code_session_id: `session_01TESTSESSION${calls.length}` });
  };
  w.reads = 0;
  w.reviews = [{ id: 7, user: COPILOT, state: "APPROVED", commit_id: SHA }];
  const github = () => ({
    readPullRequest: async () => { w.reads += 1; await w.onRead?.(); return w.pull; },
    readStatuses: async () => w.statuses,
    readReviews: async () => w.reviews,
    readCommits: async () => [],
  });
  const deps = (documentStore) => ({
    env, documentStore, executeWrite, now,
    fetchImpl: (...args) => w.fetchImpl(...args),
    ...github(),
    quotaGate: w.gate,
  });
  w.say = (message, documentStore = db, over = {}) =>
    dispatchClaudeAgentTask({ ownerId, role: "owner", sessionId: "chat-1", message, ...over }, deps(documentStore));
  w.task = async (title) => (await createTaskDraft({ ownerId, title }, { client })).id;
  w.approve = (id, ...after) =>
    w.say(`Одобри задача ${id} за Claude агента${after.length ? ` след задачи ${after.join(", ")}` : ""}`);
  w.approveWithPlan = (id) => w.say(`Одобри задача ${id} за Claude агента с приемане mcp-oauth-discovery`);
  w.accept = (id, suffix = " без код") => w.say(`Приемам задача ${id} за Claude агента${suffix}`);
  w.finish = (call, result = "Готово, без код.", documentStore = db) => {
    const field = (name) => new RegExp(`^${name}: (.+)$`, "mu").exec(calls[call])[1];
    return completeClaudeAgentTask(
      identity,
      { taskId: field("taskId"), runId: field("runId"), ticket: field("ticket"), sessionId: `session_01TESTSESSION${call + 1}`, result },
      { env, documentStore, now, executeWrite, quotaGate: w.gate, ...github(), fetchImpl: (...args) => w.fetchImpl(...args) },
    );
  };
  w.state = async (taskId) =>
    (await db.queryEqual(RUNS, "mode", "claude-agent")).map(({ data }) => data)
      .find((data) => data.claudeAgent.taskId === taskId);
  w.setTask = async (id, change) => {
    const row = await db.get(TASKS, id);
    await db.set(TASKS, id, { ...(row.data || row), ...change });
  };
  return w;
}

test("only the exact queue sentences are commands", () => {
  const a = "task-d9b4ee2f-fc65-412f-a754-b9b43898b794";
  const b = "task-e9b4ee2f-fc65-412f-a754-b9b43898b794";
  assert.deepEqual(claudeAgentTaskIntent(`Одобри задача ${a} за Claude агента след задачи ${b}`), {
    kind: "existing", action: "approve", taskId: a, dependsOn: [b],
  });
  assert.equal(claudeAgentTaskIntent(`Приемам задача ${a} за Claude агента с PR #12 на ${SHA}`).pull, 12);
  assert.equal(claudeAgentTaskIntent(`Приемам задача ${a} за Claude агента без код`).noCode, true);
  assert.equal(claudeAgentTaskIntent(`Потвърждавам жива проба на задача ${a} за Claude агента`).action, "live");
  assert.equal(claudeAgentTaskIntent("Спри одобрените задачи за Claude агента").action, "stop");
  assert.equal(claudeAgentTaskIntent("Продължи одобрените задачи за Claude агента").action, "continue");
  for (const text of [
    `Не одобрявай задача ${a} за Claude агента`,
    `Приемам задача ${a} за Claude агента, ако CI е зелен`,
    `Одобри задача ${a} за Claude агента и я слей`,
  ]) assert.deepEqual(claudeAgentTaskIntent(text), { kind: "ambiguous" }, text);
});

test("approve once → result → accept → the next approved task starts exactly once", async (t) => {
  const w = await world(t);
  const a = await w.task("Първа");
  const b = await w.task("Втора");
  const first = await w.approve(a);
  assert.equal(first.next.outcome, "started");
  assert.equal(claudeAgentRunToFollow({ result: { metadata: first } }), first.next.receipt.runId);
  const second = await w.approve(b, a);
  assert.equal(second.next.outcome, "busy");
  assert.equal(claudeAgentRunToFollow({ result: { metadata: second } }), "");
  const approvedAt = (await w.state(b)).claudeAgent.approvedAt;
  assert.equal((await w.approve(b, a)).repeated, true);
  assert.equal((await w.state(b)).claudeAgent.approvedAt, approvedAt);
  assert.equal(w.calls.length, 1);

  // A receipt alone is not acceptance, however often it is repeated.
  await w.finish(0);
  await w.finish(0);
  assert.equal(w.calls.length, 1);
  assert.equal((await w.state(b)).claudeAgent.state, "approved");

  const accepted = await w.accept(a);
  assert.equal(accepted.next.outcome, "started");
  assert.equal(accepted.next.taskId, b);
  assert.match(formatClaudeAgentDispatch(accepted), /без код[^]*Втора/u);
  assert.equal((await listTasks({ ownerId }, { client: w.client })).find(({ id }) => id === a).status, "completed");
  // Repeats of every event start nothing more.
  await w.accept(a);
  await w.finish(0);
  await w.say("Продължи одобрените задачи за Claude агента");
  assert.equal(w.calls.length, 2);
  // The lock record is not one of the person's runs.
  assert.equal((await listTaskRuns({ ownerId })).length, 2);
});

test("the provider's result is itself the event that starts the next independent task", async (t) => {
  const w = await world(t);
  const a = await w.task("Първа");
  const b = await w.task("Независима");
  await w.approve(a);
  assert.equal((await w.approve(b)).next.outcome, "busy");
  await w.finish(0);
  assert.equal(w.calls.length, 2);
  assert.match(w.calls[1], /Независима/u);
  assert.equal((await w.state(b)).claudeAgent.state, "started");
});

test("closed, blocked, foreign and missing tasks or dependencies start nothing", async (t) => {
  const w = await world(t);
  const a = await w.task("А");
  const b = await w.task("Б");
  const other = (await createTaskDraft({ ownerId: "owner-2", title: "Чужда" }, { client: w.client })).id;
  await assert.rejects(w.approve(other), { code: "CLAUDE_AGENT_TASK_NOT_FOUND" });
  await assert.rejects(w.approve(a, other), { code: "CLAUDE_AGENT_DEPENDENCY_MISSING" });
  await assert.rejects(w.approve(a, a), { code: "CLAUDE_AGENT_DEPENDENCY_INVALID" });
  await w.setTask(a, { status: "blocked" });
  await assert.rejects(w.approve(a), { code: "CLAUDE_AGENT_TASK_BLOCKED" });
  await w.setTask(a, { status: "completed" });
  await assert.rejects(w.approve(a), { code: "CLAUDE_AGENT_TASK_CLOSED" });
  // A task completed by hand has no accepted result: the dependent one waits.
  assert.equal((await w.approve(b, a)).next.waiting[0].reason, "dependency");
  await assert.rejects(w.approve(a, b), { code: "CLAUDE_AGENT_TASK_CLOSED" });
  await w.setTask(b, { status: "cancelled" });
  const next = await w.say("Продължи одобрените задачи за Claude агента");
  assert.equal(next.next.waiting[0].reason, "closed");
  assert.equal(w.calls.length, 0);
});

test("code goes merged → published → live, and only then unlocks what depends on it", async (t) => {
  const w = await world(t);
  const a = await w.task("Код");
  const b = await w.task("След кода");
  await w.approve(a);
  await w.approve(b, a);
  await assert.rejects(w.accept(a), { code: "CLAUDE_AGENT_ACCEPT_NO_RESULT" });
  await w.finish(0, "Draft PR #12 с поправката.");
  await assert.rejects(w.accept(a, ""), { code: "CLAUDE_AGENT_ACCEPT_NEEDS_PR" });
  await assert.rejects(w.accept(a), { code: "CLAUDE_AGENT_ACCEPT_NEEDS_PR" });
  const at = ` с PR #12 на ${SHA}`;
  const checks = REQUIRED_CHECKS.map((name) => ({ name, status: "completed", conclusion: "success" }));
  const good = { headShaFull: SHA, mergeSha: "c".repeat(40), base: "main", merged: true, checks };
  for (const [pull, code] of [
    [{ ...good, headShaFull: "b".repeat(40) }, "CLAUDE_AGENT_ACCEPT_PR_MISMATCH"],
    [{ ...good, checks: [{ name: "lint", status: "completed", conclusion: "success" }] }, "CLAUDE_AGENT_ACCEPT_CI"],
    [{ ...good, checks: checks.slice(1) }, "CLAUDE_AGENT_ACCEPT_CI"],
    [{ ...good, checks: [{ ...checks[0], conclusion: "skipped" }, ...checks.slice(1)] }, "CLAUDE_AGENT_ACCEPT_CI"],
    [{ ...good, checks: [...checks, { name: "extra", status: "completed", conclusion: "failure" }] }, "CLAUDE_AGENT_ACCEPT_CI"],
    [{ ...good, merged: false }, "CLAUDE_AGENT_ACCEPT_NOT_MERGED"],
  ]) {
    w.pull = pull;
    await assert.rejects(w.accept(a, at), { code });
  }
  await assert.rejects(w.accept(a, ` с PR #13 на ${SHA}`), { code: "CLAUDE_AGENT_ACCEPT_PR_MISMATCH" });
  const stage = async () => (await w.state(a)).claudeAgent.acceptance.stage;
  const status = async () => (await listTasks({ ownerId }, { client: w.client })).find(({ id }) => id === a).status;
  const live = () => w.say(`Потвърждавам жива проба на задача ${a} за Claude агента`);
  await assert.rejects(live(), { code: "CLAUDE_AGENT_ACCEPT_NEEDS_PR" });

  w.pull = good;
  assert.equal((await w.accept(a, at)).next.waiting[0].reason, "dependency");
  assert.equal(await stage(), "merged");
  assert.notEqual(await status(), "completed");
  await assert.rejects(live(), { code: "CLAUDE_AGENT_ACCEPT_NOT_PUBLISHED" });
  await assert.rejects(w.accept(a), { code: "CLAUDE_AGENT_ACCEPT_PR_MISMATCH" });

  w.statuses = [{ context: "synchron/production-smoke", state: "success" }];
  await w.accept(a, at);
  assert.equal(await stage(), "published");
  assert.equal(w.calls.length, 1);
  assert.equal((await live()).next.taskId, b);
  assert.equal(await stage(), "live");
  assert.equal(await status(), "completed");
});

test("the required checks are the jobs this repository runs on a pull request", async () => {
  const flow = (name) => readFile(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");
  const [node, codeql, robot] = await Promise.all(["nodejs.yml", "codeql.yml", "ui-robot.yml"].map(flow));
  for (const name of REQUIRED_CHECKS.filter((check) => check.startsWith("test ("))) {
    assert.ok(node.includes(name.slice(6, -1)), name);
  }
  assert.match(codeql, /name: Analyze JavaScript and TypeScript/u);
  assert.match(robot, /^  robot:/mu);
});

test("without a quota gate nothing starts by itself; the owner's „Продължи“ starts one", async (t) => {
  const w = await world(t);
  w.gate = undefined;
  const a = await w.task("А");
  const b = await w.task("Б");
  const approved = await w.approve(a);
  assert.equal(approved.next.outcome, "blocked");
  assert.match(approved.next.reason, /квотата/u);
  await w.approve(b);
  assert.equal(w.calls.length, 0);
  assert.match((await w.state(a)).nextAction, /квотата/u);
  const go = () => w.say("Продължи одобрените задачи за Claude агента");
  assert.equal((await go()).next.taskId, a);
  await w.finish(0);
  assert.equal(w.calls.length, 1);
  assert.equal((await w.state(b)).claudeAgent.state, "approved");
});

test("one agent turn for the owner, whichever way the start comes", async (t) => {
  const w = await world(t);
  const [a, b, c] = [await w.task("А"), await w.task("Б"), await w.task("В")];
  const assign = (id, store) => w.say(`Възложи задача ${id} на Claude агента`, store);
  await assign(a);
  await assert.rejects(assign(b), { code: "CLAUDE_AGENT_BUSY" });
  assert.equal((await w.approve(c)).next.outcome, "busy");
  await w.finish(0);
  assert.equal(w.calls.length, 2);
  await assert.rejects(assign(b), { code: "CLAUDE_AGENT_BUSY" });
  await w.finish(1);
  // Approved to wait: a direct start does not jump over the dependency.
  const d = await w.task("Г");
  await w.approve(d, b);
  await assert.rejects(assign(d), { code: "CLAUDE_AGENT_DEPENDENCY_WAITING" });
  assert.equal(w.calls.length, 2);
  // Two direct starts at the same moment.
  let waiting = 0;
  let open;
  const both = new Promise((resolve) => (open = resolve));
  const held = () => {
    let first = true;
    return { ...w.db, commitOperations: async (operations) => {
      if (first) { first = false; if ((waiting += 1) === 2) open(); await both; }
      return w.db.commitOperations(operations);
    } };
  };
  const e = await w.task("Д");
  const results = await Promise.allSettled([assign(b, held()), assign(e, held())]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length <= 1, true);
  assert.equal(w.calls.length, 3);
});

test("a session started before the slot existed still holds the turn", async (t) => {
  const w = await world(t);
  const [a, b] = [await w.task("А"), await w.task("Б")];
  await w.say(`Възложи задача ${a} на Claude агента`);
  const slot = (await w.db.queryEqual(RUNS, "mode", "claude-agent-slot"))[0];
  await w.db.delete(RUNS, slot.id);
  await assert.rejects(w.say(`Възложи задача ${b} на Claude агента`), { code: "CLAUDE_AGENT_BUSY" });
  assert.equal((await w.approve(b)).next.outcome, "busy");
  assert.equal(w.calls.length, 1);
});

test("a task changed after its approval waits for a new approval", async (t) => {
  const w = await world(t);
  const a = await w.task("А");
  const b = await w.task("Б");
  await w.approve(a);
  await w.approve(b);
  await w.setTask(b, { title: "Друго задание" });
  await w.finish(0);
  assert.equal(w.calls.length, 1);
  const go = await w.say("Продължи одобрените задачи за Claude агента");
  assert.equal(go.next.waiting[0].reason, "changed");
  assert.equal(w.calls.length, 1);
  assert.equal((await w.approve(b)).next.taskId, b);
  assert.match(w.calls[1], /Друго задание/u);
});

test("a stop or pause saved just before the start keeps it from being sent", async (t) => {
  for (const halt of [
    (runId) => cancelTaskRun({ ownerId, runId }),
    (runId) => pauseTaskRun({ ownerId, runId, reason: "Стой" }),
  ]) {
    const w = await world(t);
    const a = await w.task("А");
    const store = {
      ...w.db,
      commitOperations: async (operations) => {
        await w.db.commitOperations(operations);
        const run = operations.find((item) => item.data?.claudeAgent?.state === "reserved");
        if (run) await halt(run.id);
      },
    };
    await assert.rejects(w.say(`Възложи задача ${a} на Claude агента`, store), {
      code: "CLAUDE_AGENT_STOPPED_BEFORE_START",
    });
    assert.equal(w.calls.length, 0);
  }
});

// Runs `change` once, right after the n-th read of one task document.
const afterTaskRead = (db, taskId, n, change) => {
  let reads = 0;
  return { ...db, get: async (collection, id, options) => {
    const row = await db.get(collection, id, options);
    if (collection === TASKS && id === taskId && (reads += 1) === n) await change();
    return row;
  } };
};

test("an edit between the queue's two reads of a task sends nothing", async (t) => {
  for (const nth of [1, 2]) {
    const w = await world(t);
    w.gate = undefined;
    const a = await w.task("А");
    await w.approve(a);
    // Read 1 finds it open, read 2 is the one the reservation verifies.
    await w.say("Продължи одобрените задачи за Claude агента",
      afterTaskRead(w.db, a, nth, () => w.setTask(a, { title: "Подменено задание" })));
    assert.equal(w.calls.length, 0, `edit after read ${nth}`);
    assert.equal((await w.state(a)).claudeAgent.state, "approved");
  }
});

test("a direct start of an approved task honours its change, dependency and pause", async (t) => {
  const w = await world(t);
  w.gate = undefined;
  const [a, b, c] = [await w.task("А"), await w.task("Б"), await w.task("В")];
  const assign = (id, store) => w.say(`Възложи задача ${id} на Claude агента`, store);
  await w.approve(a);
  await w.approve(b, a);
  await w.approve(c);
  await assert.rejects(assign(b), { code: "CLAUDE_AGENT_DEPENDENCY_WAITING" });
  await pauseTaskRun({ ownerId, runId: (await w.state(c)).id, reason: "Стой" });
  await assert.rejects(assign(c), { code: "CLAUDE_AGENT_PAUSED" });
  // Edited while the direct start is reading it.
  await assert.rejects(
    assign(a, afterTaskRead(w.db, a, 2, () => w.setTask(a, { title: "Подменено" }))),
    (error) => ["CLAUDE_AGENT_APPROVAL_CHANGED", "CLAUDE_AGENT_RESERVATION_FAILED"].includes(error.code),
  );
  await assert.rejects(assign(a), { code: "CLAUDE_AGENT_APPROVAL_CHANGED" });
  assert.equal(w.calls.length, 0);
  await w.approve(a);
  await assign(a);
  assert.equal(w.calls.length, 1);
});

// Two exact tasks: A's result names its PR and head, B waits for A.
async function codeAndDependent(t, { result, plan = true } = {}) {
  const w = await world(t);
  w.a = await w.task("А: код");
  w.b = await w.task("Б: след А");
  w.gate = undefined;
  await (plan ? w.approveWithPlan(w.a) : w.approve(w.a));
  await w.approve(w.b, w.a);
  await w.say("Продължи одобрените задачи за Claude агента");
  const checks = REQUIRED_CHECKS.map((name) => ({ name, status: "completed", conclusion: "success" }));
  w.good = {
    headShaFull: SHA, mergeSha: "c".repeat(40), base: "main", merged: true, checks,
    authorId: 1, baseOwnerId: 1,
    files: [{ path: "src/routes/mcpOAuthRouter.js" }, { path: "tests/mcpOAuthRouter.test.js" }], changedFiles: 2,
  };
  w.smoke = [{ context: "synchron/production-smoke", state: "success" }];
  w.report = result || `Готово: https://github.com/radostinvgeorgiev-commits/sunchron-backend/pull/12 head ${SHA}`;
  w.again = () => w.finish(0, w.report);
  w.run = () => w.state(w.a);
  w.taskStatus = async () => (await listTasks({ ownerId }, { client: w.client })).find(({ id }) => id === w.a).status;
  return w;
}

test("the trusted review and the server's own check accept A once and make B eligible", async (t) => {
  for (const gate of [undefined, async () => ({ allowed: true })]) {
    const w = await codeAndDependent(t);
    Object.assign(w, { pull: w.good, statuses: w.smoke, gate });
    // The same event twice at the same moment: one of them saves.
    await Promise.all([w.again(), w.again()]);
    const { acceptance } = (await w.run()).claudeAgent;
    assert.equal(acceptance.by, "server-check");
    assert.equal(acceptance.liveReviewer, "novarium-acceptance-check:mcp-oauth-discovery");
    assert.equal(acceptance.reviewer, COPILOT.login);
    assert.equal(acceptance.check.commit, "c".repeat(40));
    assert.match(acceptance.check.bodyDigest, /^[a-f0-9]{64}$/u);
    assert.equal(await w.taskStatus(), "completed");
    assert.equal((await w.run()).checkpoints.filter(({ message }) => /проверката на живо/u.test(message)).length, 1);
    const reads = w.siteReads.length;
    await w.again();
    assert.equal(w.siteReads.length, reads, "an accepted task is not checked again");
    assert.equal(w.calls.length, gate ? 2 : 1, gate ? "one start of B" : "closed gate fires nothing");
    if (!gate) assert.match((await w.state(w.b)).nextAction, /квотата/u);
  }
});

test("nothing but the approved check on the exact commit accepts A, and the blocker says why", async (t) => {
  const w = await codeAndDependent(t);
  w.gate = async () => ({ allowed: true });
  const waits = async (blocker, stage = "published") => {
    await w.again();
    const { claudeAgent, nextAction } = await w.run();
    assert.equal(claudeAgent.observation.stage, stage);
    assert.match(nextAction, blocker);
    assert.equal(claudeAgent.acceptance, undefined);
    assert.notEqual(await w.taskStatus(), "completed");
    assert.equal(w.calls.length, 1);
  };
  w.pull = { ...w.good, headShaFull: "b".repeat(40) };
  await waits(/вече не е този/u, "waiting");
  w.pull = { ...w.good, merged: false };
  await waits(/не е слят/u, "waiting");
  w.pull = w.good;
  await waits(/още не е потвърдено/u, "merged");
  assert.equal(w.siteReads.length, 0, "nothing is checked before publication");
  w.statuses = w.smoke;
  // A healthy site on another commit accepts nothing.
  w.site.commit = "d".repeat(40);
  await waits(/точния слят commit/u);
  w.site.commit = "c".repeat(40);
  // A healthy site whose feature does not meet the contract accepts nothing.
  const good = w.site.metadata;
  for (const change of [
    { resource: "https://evil.example/mcp" },
    { authorization_servers: ["https://novariumai.com", "https://evil.example"] },
    { scopes_supported: [] },
  ]) {
    w.site.metadata = { ...good, ...change };
    await waits(/не мина/u);
  }
  w.site.metadata = good;
  // A change outside the feature, or a list of files that is not complete.
  w.pull = { ...w.good, files: [...w.good.files, { path: "src/services/acceptanceContracts.js" }], changedFiles: 3 };
  await waits(/извън обхвата/u);
  w.pull = { ...w.good, files: [{ path: "tests/x.test.js" }], changedFiles: 1 };
  await waits(/извън обхвата/u);
  w.pull = { ...w.good, files: [{ path: "src/routes/mcpOAuthRouter.js", previousPath: "server.js" }], changedFiles: 1 };
  await waits(/извън обхвата/u);
  w.pull = { ...w.good, changedFiles: 3 };
  await waits(/Няма одобрен преглед/u);
  // A passing site without the trusted approval releases nothing either.
  w.pull = w.good;
  w.reviews = [{ id: 8, user: COPILOT, state: "COMMENTED", commit_id: SHA }];
  await waits(/Няма одобрен преглед/u);
  // The owner's live confirmation stays possible.
  const live = await w.say(`Потвърждавам жива проба на задача ${w.a} за Claude агента`);
  assert.equal(live.next.taskId, w.b);
});

test("without an approved plan nothing is checked; an unknown or health plan is refused", async (t) => {
  const w = await codeAndDependent(t, { plan: false });
  Object.assign(w, { pull: w.good, statuses: w.smoke });
  await w.again();
  assert.match((await w.run()).nextAction, /няма план за приемане/u);
  assert.equal(w.siteReads.length, 0);
  const c = await w.task("Трета");
  for (const plan of ["health", "constructor", "no-such-check"]) {
    await assert.rejects(w.say(`Одобри задача ${c} за Claude агента с приемане ${plan}`), {
      code: "CLAUDE_AGENT_PLAN_UNKNOWN",
    });
  }
  await assert.rejects(
    w.say(`Одобри задача ${c} за Claude агента с приемане mcp-oauth-discovery`, w.db, { role: "member" }),
    { code: "CLAUDE_AGENT_OWNER_REQUIRED" },
  );
});

test("the plan is part of the approval: another plan or task text is not accepted", async (t) => {
  for (const change of [
    (w) => w.setTask(w.a, { title: "Сменено задание" }),
    async (w) => {
      const row = (await w.db.queryEqual(RUNS, "mode", "claude-agent")).find(({ data }) => data.claudeAgent.taskId === w.a);
      const { plan: _plan, ...agent } = row.data.claudeAgent;
      await w.db.set(RUNS, row.id, { ...row.data, claudeAgent: agent });
    },
  ]) {
    const w = await codeAndDependent(t);
    Object.assign(w, { pull: w.good, statuses: w.smoke });
    await change(w);
    await w.again();
    assert.match((await w.run()).nextAction, /променена след одобрението/u);
    assert.equal((await w.run()).claudeAgent.acceptance, undefined);
    assert.equal(w.siteReads.length, 0);
  }
});

test("a live proof from the reviewer, an executor or elsewhere than the server does not count", () => {
  const expected = { ownerId: "o", taskId: "t", pull: 12 };
  const review = { reviewer: COPILOT.login, reviewerId: COPILOT.id };
  const proof = (reviewer, source = "server-check") => ({ ...expected, live: { verdict: "passed", source, reviewer } });
  assert.equal(liveProven(proof("novarium-acceptance-check:x"), expected, review), true);
  for (const who of [
    COPILOT.login, " Copilot-Pull-Request-Reviewer ", "COPILOT-PULL-REQUEST-REVIEWER[BOT]",
    "app/copilot-pull-request-reviewer", "175728472", 175728472, "Claude-Agent", "ｃｏｐｉｌｏｔ", "",
  ]) assert.equal(liveProven(proof(who), expected, review), false, String(who));
  assert.equal(liveProven(proof("Someone", "agent-report"), expected, review), false);
  assert.equal(liveProven(proof("same-person"), expected, { reviewer: "Same-Person[bot]" }), false);
  assert.equal(liveProven(proof("x"), expected, null), false);
});

test("a stale approval, an unclear result or an unclear run is never reconciled", async (t) => {
  const stale = await codeAndDependent(t);
  Object.assign(stale, { pull: stale.good, statuses: stale.smoke });
  await stale.setTask(stale.a, { title: "Сменено задание" });
  await stale.again();
  assert.match((await stale.run()).nextAction, /променена след одобрението/u);
  assert.equal((await stale.run()).claudeAgent.acceptance, undefined);
  assert.equal(stale.reads, 0);

  const vague = await codeAndDependent(t, { result: `Готово, PR #12, head ${SHA}` });
  Object.assign(vague, { pull: vague.good, statuses: vague.smoke });
  await vague.again();
  assert.match((await vague.run()).nextAction, /не назовава точно един PR/u);
  assert.equal(vague.reads, 0);

  // Started, no result yet: an owner command observes nothing.
  const open = await codeAndDependent(t);
  Object.assign(open, { pull: open.good, statuses: open.smoke });
  await open.say("Продължи одобрените задачи за Claude агента");
  assert.equal(open.reads, 0);
  assert.equal((await open.run()).claudeAgent.observation, undefined);
});

test("a task edited after the check is not closed by an old live confirmation", async (t) => {
  const live = (w) => w.say(`Потвърждавам жива проба на задача ${w.a} за Claude агента`);
  const observed = async () => {
    const w = await codeAndDependent(t, { plan: false });
    Object.assign(w, { pull: w.good, statuses: w.smoke, gate: async () => ({ allowed: true }) });
    await w.again();
    assert.equal((await w.run()).claudeAgent.observation.stage, "published");
    return w;
  };
  const untouched = async (w) => {
    assert.notEqual(await w.taskStatus(), "completed");
    assert.equal((await w.run()).claudeAgent.acceptance, undefined);
    assert.equal(w.calls.length, 1);
  };
  // Edited between the observation and the confirmation.
  const before = await observed();
  await before.setTask(before.a, { title: "Друго задание" });
  await assert.rejects(live(before), { code: "CLAUDE_AGENT_ACCEPT_STALE" });
  await assert.rejects(before.accept(before.a, ` с PR #12 на ${SHA}`), { code: "CLAUDE_AGENT_ACCEPT_STALE" });
  await untouched(before);
  // Edited while the confirmation is reading GitHub: the write fails.
  const during = await observed();
  during.onRead = async () => { during.onRead = null; await during.setTask(during.a, { title: "Друго задание" }); };
  await assert.rejects(live(during), { code: "CLAUDE_AGENT_QUEUE_CONFLICT" });
  await untouched(during);
  // The pull request no longer matches what was observed.
  const moved = await observed();
  moved.pull = { ...moved.good, mergeSha: "d".repeat(40) };
  await assert.rejects(live(moved), { code: "CLAUDE_AGENT_ACCEPT_PR_MISMATCH" });
  await untouched(moved);
});

test("a result of a task started by hand is not accepted after the task changes", async (t) => {
  const w = await world(t);
  const a = await w.task("Ръчна");
  await w.say(`Възложи задача ${a} на Claude агента`);
  await w.finish(0);
  await w.setTask(a, { title: "Сменена" });
  await assert.rejects(w.accept(a), { code: "CLAUDE_AGENT_ACCEPT_STALE" });
});

test("another person's evidence and events do not touch the owner's tasks", async (t) => {
  const w = await codeAndDependent(t);
  Object.assign(w, { pull: w.good, statuses: w.smoke });
  // The site did not meet the contract when the result came.
  const metadata = w.site.metadata;
  w.site.metadata = { ...metadata, resource: "" };
  await w.again();
  w.site.metadata = metadata;
  await assert.rejects(w.say("Продължи одобрените задачи за Claude агента", w.db, { role: "member" }), {
    code: "CLAUDE_AGENT_OWNER_REQUIRED",
  });
  const other = await w.say("Продължи одобрените задачи за Claude агента", w.db, { ownerId: "owner-2" });
  assert.deepEqual(other.next.observed, []);
  assert.equal((await w.run()).claudeAgent.acceptance, undefined);
  const mine = await w.say("Продължи одобрените задачи за Claude агента");
  assert.equal(mine.next.observed[0].stage, "live");
  assert.match(formatClaudeAgentDispatch(mine), /приета по независима проверка/u);
});

test("a blocked task is never sent: direct, approved or blocked between the two reads", async (t) => {
  const w = await world(t);
  w.gate = undefined;
  const [a, b] = [await w.task("А"), await w.task("Б")];
  const assign = (id, store) => w.say(`Възложи задача ${id} на Claude агента`, store);
  const block = (id) => () => w.setTask(id, { status: "blocked" });
  await block(a)();
  await assert.rejects(assign(a), { code: "CLAUDE_AGENT_TASK_BLOCKED" });
  await w.setTask(a, { status: "ready" });
  await w.approve(a);
  // Open at the first read, blocked at the one the reservation verifies.
  const go = await w.say("Продължи одобрените задачи за Claude агента", afterTaskRead(w.db, a, 1, block(a)));
  assert.deepEqual(go.next.waiting, [{ taskId: a, reason: "closed" }]);
  assert.match((await w.state(a)).nextAction, /блокирана/u);
  await assert.rejects(assign(a), { code: "CLAUDE_AGENT_TASK_BLOCKED" });
  assert.equal((await w.state(a)).claudeAgent.state, "approved");
  // Blocked while a direct start is reading it.
  await assert.rejects(assign(b, afterTaskRead(w.db, b, 2, block(b))), (error) =>
    ["CLAUDE_AGENT_TASK_BLOCKED", "CLAUDE_AGENT_RESERVATION_FAILED"].includes(error.code));
  assert.equal(w.calls.length, 0);
});

test("a task refused between the two reads is skipped and the next one starts once", async (t) => {
  for (const [change, reason, noted] of [
    [{ status: "blocked" }, "closed", /блокирана/u],
    [{ status: "cancelled" }, "closed", /приключена/u],
    [{ title: "парола: синтетична" }, "secret", /тайна/u],
  ]) {
    const w = await world(t);
    w.gate = undefined;
    const [a, b] = [await w.task("Първа"), await w.task("Независима")];
    await w.approve(a);
    await w.approve(b);
    let reads = 0;
    const counted = { ...w.db, get: (collection, id, options) => {
      if (collection === TASKS && id === b) reads += 1;
      return w.db.get(collection, id, options);
    } };
    const go = await w.say("Продължи одобрените задачи за Claude агента",
      afterTaskRead(counted, a, 1, () => w.setTask(a, change)));
    assert.equal(go.next.outcome, "started", reason);
    assert.equal(go.next.taskId, b);
    assert.equal(reads, 2, "B is evaluated once: its two reads");
    assert.equal(w.calls.length, 1);
    assert.match(w.calls[0], /Независима/u);
    assert.doesNotMatch(w.calls[0], /Първа|парола/u);
    assert.match((await w.state(a)).nextAction, noted);
    assert.equal((await w.state(a)).claudeAgent.state, "approved");
  }
});

test("a refusal that is not the task's own stops the whole pass", async (t) => {
  const w = await world(t);
  w.gate = undefined;
  const [a, b] = [await w.task("Първа"), await w.task("Независима")];
  await w.approve(a);
  await w.approve(b);
  let readsOfB = 0;
  const counted = { ...w.db, get: (collection, id, options) => {
    if (collection === TASKS && id === b) readsOfB += 1;
    return w.db.get(collection, id, options);
  } };
  const go = () => w.say("Продължи одобрените задачи за Claude агента", counted);
  // No right to return a result.
  const grant = { ...identity, subject: identity.id, expiresAt: "2030-01-01T00:00:00Z" };
  await w.db.set(GRANTS, identity.grantId, { ...grant, revokedAt: "2026-12-31T00:00:00Z" });
  assert.match((await go()).next.reason, /няма активно право/u);
  // No quota proof: an event that is not the owner's own start.
  await w.db.set(GRANTS, identity.grantId, { ...grant, revokedAt: null });
  const c = await w.task("Трета");
  const approval = await w.say(`Одобри задача ${c} за Claude агента`, counted);
  assert.equal(approval.next.outcome, "blocked");
  assert.match(approval.next.reason, /квотата/u);
  assert.equal(readsOfB, 0);
  assert.equal(w.calls.length, 0);
  // An unclear start is not followed by another one.
  w.answer = () => new Response("{}", { status: 500 });
  assert.equal((await go()).next.outcome, "failed");
  assert.equal((await go()).next.outcome, "busy");
  assert.equal(w.calls.length, 1);
  assert.equal(readsOfB, 0);
});

test("a stop after the sending fence never frees the turn by itself", async (t) => {
  const release = (id) => `Потвърждавам, че сесията по задача ${id} за Claude агента е спряна`;
  for (const answer of [null, () => new Response("{}", { status: 500 })]) {
    const w = await world(t);
    const [a, b] = [await w.task("А"), await w.task("Б")];
    const assign = (id) => w.say(`Възложи задача ${id} на Claude агента`);
    const send = w.fetchImpl;
    // The stop lands between the last read and the provider's answer.
    w.fetchImpl = async (...args) => {
      await cancelTaskRun({ ownerId, runId: (await w.state(a)).id });
      w.fetchImpl = send;
      w.answer = answer;
      return send(...args);
    };
    await assign(a).catch((error) => assert.equal(error.code, "CLAUDE_AGENT_START_UNCERTAIN"));
    w.answer = null;
    const state = await w.state(a);
    assert.equal(state.status, "cancelled");
    assert.equal(state.claudeAgent.state, answer ? "uncertain" : "started");
    await assert.rejects(assign(b), { code: "CLAUDE_AGENT_BUSY" });
    assert.equal((await assign(a)).repeated, true);
    assert.equal((await w.approve(b)).next.outcome, "busy");
    assert.equal(w.calls.length, 1);
    await w.say(release(a));
    await assert.rejects(w.say(release(a)), { code: "CLAUDE_AGENT_NOTHING_TO_RELEASE" });
    await assign(b);
    assert.equal(w.calls.length, 2);
  }
});

test("the result of a locally stopped session is the proof that ends its turn", async (t) => {
  const w = await world(t);
  const [a, b] = [await w.task("А"), await w.task("Б")];
  await w.say(`Възложи задача ${a} на Claude агента`);
  await cancelTaskRun({ ownerId, runId: (await w.state(a)).id });
  await w.finish(0);
  await w.say(`Възложи задача ${b} на Claude агента`);
  assert.equal(w.calls.length, 2);
});

test("the stop reads again when a start wins the same moment, and nothing comes back", async (t) => {
  const w = await world(t);
  const [a, b] = [await w.task("А"), await w.task("Б")];
  w.gate = undefined;
  await w.approve(a);
  await w.approve(b);
  let first = true;
  const stopped = await w.say("Спри одобрените задачи за Claude агента", {
    ...w.db,
    commitOperations: async (operations) => {
      if (first) {
        first = false;
        await w.say("Продължи одобрените задачи за Claude агента");
      }
      return w.db.commitOperations(operations);
    },
  });
  assert.equal(stopped.stopped, 1);
  assert.deepEqual(stopped.running, [a]);
  w.gate = async () => ({ allowed: true });
  await w.finish(0);
  assert.equal(w.calls.length, 1);
});

test("an unclear or refused start of the next task is never repeated by itself", async (t) => {
  for (const [status, state] of [[429, "uncertain"], [401, "refused"]]) {
    const w = await world(t);
    const a = await w.task("А");
    w.answer = () => new Response("{}", { status });
    const approved = await w.approve(a);
    assert.equal(approved.next.outcome, "failed");
    await w.say("Продължи одобрените задачи за Claude агента");
    assert.equal(w.calls.length, 1);
    assert.equal((await w.state(a)).claudeAgent.state, state);
  }
});

test("without the right to return a result nothing is approved, and a queued task waits", async (t) => {
  const w = await world(t);
  const a = await w.task("А");
  const b = await w.task("Б");
  await w.approve(a);
  await w.approve(b, a);
  await w.finish(0);
  await w.db.set(GRANTS, identity.grantId, { ...identity, subject: identity.id, revokedAt: "2026-12-31T00:00:00Z" });
  const accepted = await w.accept(a);
  assert.equal(accepted.next.outcome, "blocked");
  assert.match(accepted.next.reason, /няма активно право/u);
  assert.match((await w.state(b)).nextAction, /няма активно право/u);
  assert.equal((await w.state(b)).claudeAgent.state, "approved");
  await assert.rejects(w.approve(await w.task("В")), { code: "CLAUDE_AGENT_RETURN_NOT_CONNECTED" });
  assert.equal(w.calls.length, 1);
});

test("two competing events send one start, also for two different tasks", async (t) => {
  const w = await world(t);
  const a = await w.task("А");
  w.answer = () => new Response("{}", { status: 500 });
  await w.approve(a);
  await w.say(`Потвърждавам, че сесията по задача ${a} за Claude агента е спряна`);
  w.answer = null;
  w.calls.length = 0;
  const b = await w.task("Б");
  // Two tasks, approved at the same moment on two servers.
  let waiting = 0;
  let open;
  const both = new Promise((resolve) => (open = resolve));
  const held = () => {
    let count = 0;
    return {
      ...w.db,
      // The second commit of each server is its start reservation.
      commitOperations: async (operations) => {
        if ((count += 1) === 2) {
          if ((waiting += 1) === 2) open();
          await both;
        }
        return w.db.commitOperations(operations);
      },
    };
  };
  const c = await w.task("В");
  await Promise.all([
    w.say(`Одобри задача ${b} за Claude агента`, held()),
    w.say(`Одобри задача ${c} за Claude агента`, held()),
  ]).catch((error) => assert.equal(error.code, "CLAUDE_AGENT_QUEUE_CONFLICT"));
  await w.say("Продължи одобрените задачи за Claude агента");
  assert.equal(w.calls.length, 1);
});

test("stop, pause and cancel keep an approved task from starting; a member has no queue", async (t) => {
  const w = await world(t);
  const a = await w.task("А");
  const b = await w.task("Б");
  const c = await w.task("В");
  await w.approve(a);
  await w.approve(b);
  await w.approve(c);
  await pauseTaskRun({ ownerId, runId: (await w.state(b)).id, reason: "Изчакай" });
  await cancelTaskRun({ ownerId, runId: (await w.state(c)).id });
  await w.finish(0);
  assert.equal(w.calls.length, 1);
  const stopped = await w.say("Спри одобрените задачи за Claude агента");
  assert.equal(stopped.stopped, 1);
  await w.say("Продължи одобрените задачи за Claude агента");
  assert.equal(w.calls.length, 1);
  await assert.rejects(
    w.say("Продължи одобрените задачи за Claude агента", w.db, { role: "member" }),
    { code: "CLAUDE_AGENT_OWNER_REQUIRED" },
  );
});

const releaseText = (id) => `Потвърждавам, че сесията по задача ${id} за Claude агента е спряна`;

test("review r1: a dependency counts only for its present task and approval", async (t) => {
  const w = await world(t);
  w.gate = undefined;
  const [a, b] = [await w.task("А"), await w.task("Б")];
  await w.say(`Възложи задача ${a} на Claude агента`);
  await w.approve(b, a);
  await w.finish(0);
  await w.accept(a);
  const go = () => w.say("Продължи одобрените задачи за Claude агента");
  const assign = () => w.say(`Възложи задача ${b} на Claude агента`);
  const title = async (value) => w.setTask(a, { title: value });
  // Still completed, but it is another task now.
  await title("Друго задание");
  assert.equal((await go()).next.waiting[0].reason, "dependency");
  await assert.rejects(assign(), { code: "CLAUDE_AGENT_DEPENDENCY_WAITING" });
  await title("А");
  const row = (await w.db.queryEqual(RUNS, "mode", "claude-agent")).find(({ data }) => data.claudeAgent.taskId === a);
  const tampered = { ...row.data.claudeAgent, acceptance: { ...row.data.claudeAgent.acceptance, approvalHash: "0".repeat(64) } };
  await w.db.set(RUNS, row.id, { ...row.data, claudeAgent: tampered });
  assert.equal((await go()).next.waiting[0].reason, "dependency");
  assert.equal(w.calls.length, 1);
  await w.db.set(RUNS, row.id, row.data);
  assert.equal((await go()).next.taskId, b);
});

test("review r2: a release, stop or pause after a lost sending write sends nothing", async (t) => {
  const halts = {
    release: async (w, a, runId) => {
      await cancelTaskRun({ ownerId, runId });
      await assert.rejects(w.say(releaseText(a)), { code: "CLAUDE_AGENT_SEND_IN_FLIGHT" });
    },
    pause: async (w, a, runId) => pauseTaskRun({ ownerId, runId, reason: "Стой" }),
    stop: async (w, a, runId) => cancelTaskRun({ ownerId, runId }),
    nothing: async () => {},
  };
  for (const [name, halt] of Object.entries(halts)) {
    const w = await world(t);
    const a = await w.task("А");
    let first = true;
    const store = { ...w.db, commitOperations: async (operations) => {
      await w.db.commitOperations(operations);
      const sending = operations.find((item) => item.data?.claudeAgent?.state === "sending");
      if (sending && first) {
        first = false;
        await halt(w, a, sending.id);
        throw Object.assign(new Error("timeout"), { code: "FIRESTORE_TIMEOUT", status: 503 });
      }
    } };
    const start = w.say(`Възложи задача ${a} на Claude агента`, store);
    if (name === "nothing") await start;
    else await assert.rejects(start, { code: "CLAUDE_AGENT_STOPPED_BEFORE_START" }, name);
    assert.equal(w.calls.length, name === "nothing" ? 1 : 0, name);
  }
});

test("review r4: the note a task was created with survives any number of later notes", async (t) => {
  const w = await world(t);
  const a = (await createTaskDraft({ ownerId, title: "А", note: "Основно задание" }, { client: w.client })).id;
  for (let i = 0; i < 49; i += 1) await addTaskNote({ ownerId, taskId: a, note: `бележка ${i}` }, { client: w.client });
  await w.say(`Възложи задача ${a} на Claude агента`);
  await w.finish(0);
  const notes = async () => (await listTasks({ ownerId }, { client: w.client })).find(({ id }) => id === a).notes;
  await addTaskNote({ ownerId, taskId: a, note: "последна" }, { client: w.client });
  assert.equal((await notes()).length, 50);
  assert.equal((await notes())[0].text, "Основно задание");
  assert.equal((await notes()).at(-1).text, "последна");
  assert.equal((await w.accept(a)).acceptance.stage, "reviewed");
});

test("review r5: the 21st start waits; no unaccepted task is dropped from the watch", async (t) => {
  const w = await world(t);
  const ids = [];
  for (let i = 0; i < 20; i += 1) {
    ids.push(await w.task(`Задача ${i}`));
    await w.approve(ids[i]);
    await w.finish(i);
  }
  const extra = await w.task("Двадесет и първа");
  const approved = await w.approve(extra);
  assert.equal(approved.next.outcome, "blocked");
  assert.match(approved.next.reason, /чакат приемане/u);
  await assert.rejects(w.say(`Възложи задача ${extra} на Claude агента`), { code: "CLAUDE_AGENT_WATCH_FULL" });
  assert.equal(w.calls.length, 20);
  const watch = async () => (await w.db.queryEqual(RUNS, "mode", "claude-agent-slot"))[0].data.watch.map((item) => item.taskId);
  assert.deepEqual(await watch(), ids);
  // One is closed: its place is free, the other nineteen stay.
  await w.setTask(ids[3], { status: "completed" });
  assert.equal((await w.say("Продължи одобрените задачи за Claude агента")).next.taskId, extra);
  assert.deepEqual(await watch(), [...ids.filter((id) => id !== ids[3]), extra]);
});

test("review r7: more than 1000 signal records never hide the person's runs", async (t) => {
  const w = await world(t);
  await reconcilePublication(
    { ownerId, commitSha: "c".repeat(40), jti: "first" },
    { env, documentStore: w.db, executeWrite, readStatuses: async () => [{ context: "synchron/production-smoke", state: "success" }] },
  );
  const [record] = await w.db.queryEqual(RUNS, "mode", "claude-agent-signal");
  for (let i = 0; i < 1_100; i += 1) await w.db.set(RUNS, `claude-agent-signal-copy-${i}`, record.data);
  const a = await w.task("А");
  await w.say(`Възложи задача ${a} на Claude агента`);
  assert.equal((await listTaskRuns({ ownerId })).length, 1);
  // Account deletion still takes the server records.
  assert.equal(await clearTaskRuns(ownerId), 1);
  assert.equal((await w.db.queryEqual(RUNS, "mode", "claude-agent-signal", 2_000)).length, 0);
  assert.equal((await w.db.queryEqual(RUNS, "mode", "claude-agent-slot")).length, 0);
});

// While a start is on its way the task cannot be freed and nothing else starts.
async function stillHeld(w, a, b) {
  await assert.rejects(w.say(releaseText(a)), { code: "CLAUDE_AGENT_SEND_IN_FLIGHT" });
  await assert.rejects(w.say(`Възложи задача ${b} на Claude агента`), {
    code: "CLAUDE_AGENT_BUSY",
    message: /още се изпраща/u,
  });
}

test("review r2: a saved and acknowledged sending cannot be released before the request leaves", async (t) => {
  const w = await world(t);
  const [a, b] = [await w.task("А"), await w.task("Б")];
  let checked = false;
  // The write succeeds and answers; the request has not been made yet.
  const store = { ...w.db, commitOperations: async (operations) => {
    await w.db.commitOperations(operations);
    const sending = operations.find((item) => item.data?.claudeAgent?.state === "sending");
    if (sending && !checked) {
      checked = true;
      assert.equal(w.calls.length, 0);
      await stillHeld(w, a, b);
      // Even a local stop does not open the way.
      await cancelTaskRun({ ownerId, runId: sending.id });
      await stillHeld(w, a, b);
    }
  } };
  await w.say(`Възложи задача ${a} на Claude агента`, store);
  assert.equal(checked, true);
  assert.equal(w.calls.length, 1);
  // The answer is here: the documented release applies again.
  assert.equal((await w.state(a)).claudeAgent.state, "started");
  await w.say(releaseText(a));
  await w.say(`Възложи задача ${b} на Claude агента`);
  assert.equal(w.calls.length, 2);
});

test("review r2: a delayed request holds the turn until its answer is definite", async (t) => {
  const answers = {
    started: null,
    uncertain: () => { throw Object.assign(new Error("late"), { name: "TimeoutError" }); },
    refused: () => new Response("{}", { status: 401 }),
  };
  for (const [state, answer] of Object.entries(answers)) {
    const w = await world(t);
    const [a, b] = [await w.task("А"), await w.task("Б")];
    const send = w.fetchImpl;
    let entered;
    let deliver;
    const inFlight = new Promise((resolve) => { entered = resolve; });
    const delayed = new Promise((resolve) => { deliver = resolve; });
    w.fetchImpl = async (...args) => {
      w.fetchImpl = send;
      entered();
      await delayed;
      w.answer = answer;
      return send(...args);
    };
    const start = w.say(`Възложи задача ${a} на Claude агента`).catch((error) => error);
    await inFlight;
    await stillHeld(w, a, b);
    await cancelTaskRun({ ownerId, runId: (await w.state(a)).id });
    await stillHeld(w, a, b);
    assert.equal(w.calls.length, 0);
    deliver();
    await start;
    w.answer = null;
    assert.equal((await w.state(a)).claudeAgent.state, state);
    // Started or unclear: only the owner's confirmation frees it. Refused: free.
    if (state !== "refused") await w.say(releaseText(a));
    await w.say(`Възложи задача ${b} на Claude агента`);
    assert.equal(w.calls.length, 2, state);
  }
});

test("review r2: a server that dies while sending leaves the task held; only a result ends it", async (t) => {
  const w = await world(t);
  const [a, b] = [await w.task("А"), await w.task("Б")];
  const send = w.fetchImpl;
  let entered;
  const inFlight = new Promise((resolve) => { entered = resolve; });
  // The request left and the server never learns the answer.
  w.fetchImpl = (url, options) => {
    w.fetchImpl = send;
    w.calls.push(JSON.parse(options.body).text);
    entered();
    return new Promise(() => {});
  };
  w.say(`Възложи задача ${a} на Claude агента`);
  await inFlight;
  assert.equal((await w.state(a)).claudeAgent.state, "sending");
  // No time limit frees it: a week later every command is refused the same way.
  await stillHeld(w, a, b);
  w.later(7 * 24 * 3_600_000);
  await stillHeld(w, a, b);
  assert.equal((await w.say(`Възложи задача ${a} на Claude агента`)).repeated, true);
  assert.equal(w.calls.length, 1);
  await w.finish(0);
  await w.say(`Възложи задача ${b} на Claude агента`);
  assert.equal(w.calls.length, 2);
});
