import assert from "node:assert/strict";
import test from "node:test";

import { claudeAgentTaskIntent } from "../src/services/claudeAgentIntent.js";
import {
  claudeAgentRunToFollow,
  completeClaudeAgentTask,
  dispatchClaudeAgentTask,
  formatClaudeAgentDispatch,
} from "../src/services/claudeAgentSessionService.js";
import { createFirestoreTaskRunStore } from "../src/services/firestoreTaskRunStore.js";
import { createFirestoreTaskStore } from "../src/services/firestoreTaskStore.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import { createTaskDraft, listTasks } from "../src/services/taskManagementService.js";
import {
  cancelTaskRun,
  listTaskRuns,
  pauseTaskRun,
  setFirestoreTaskRunStoreForTests,
} from "../src/services/taskRunService.js";

const env = {
  CLAUDE_AGENT_ROUTINE_ID: "trig_01ABCDEFGHJKLMNOP",
  CLAUDE_AGENT_ROUTINE_TOKEN: `sk-ant-oat01-${"t".repeat(40)}`,
  MCP_CLAUDE_AGENT_RESULT_ENABLED: "true",
};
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
  await db.set(GRANTS, identity.grantId, {
    ...identity,
    subject: identity.id,
    expiresAt: "2030-01-01T00:00:00Z",
    revokedAt: null,
  });
  const calls = [];
  const w = { db, client, calls, pull: null, answer: null };
  w.fetchImpl = async (_url, options) => {
    calls.push(JSON.parse(options.body).text);
    if (w.answer) return w.answer();
    return Response.json({ type: "routine_fire", claude_code_session_id: `session_01TESTSESSION${calls.length}` });
  };
  const deps = (documentStore) => ({
    env, documentStore, executeWrite, now,
    fetchImpl: (...args) => w.fetchImpl(...args),
    readPullRequest: async () => w.pull,
  });
  w.say = (message, documentStore = db, over = {}) =>
    dispatchClaudeAgentTask({ ownerId, role: "owner", sessionId: "chat-1", message, ...over }, deps(documentStore));
  w.task = async (title) => (await createTaskDraft({ ownerId, title }, { client })).id;
  w.approve = (id, ...after) =>
    w.say(`Одобри задача ${id} за Claude агента${after.length ? ` след задачи ${after.join(", ")}` : ""}`);
  w.accept = (id, suffix = "") => w.say(`Приемам задача ${id} за Claude агента${suffix}`);
  w.finish = (call, result = "Готово, без код.", documentStore = db) => {
    const field = (name) => new RegExp(`^${name}: (.+)$`, "mu").exec(calls[call])[1];
    return completeClaudeAgentTask(
      identity,
      { taskId: field("taskId"), runId: field("runId"), ticket: field("ticket"), sessionId: `session_01TESTSESSION${call + 1}`, result },
      { env, documentStore, now, executeWrite, fetchImpl: (...args) => w.fetchImpl(...args) },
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
  assert.match(formatClaudeAgentDispatch(accepted), /не са проверени[^]*Втора/u);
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

test("code is accepted only at the exact merged head with green CI", async (t) => {
  const w = await world(t);
  const a = await w.task("Код");
  const b = await w.task("След кода");
  await w.approve(a);
  await w.approve(b, a);
  await assert.rejects(w.accept(a), { code: "CLAUDE_AGENT_ACCEPT_NO_RESULT" });
  await w.finish(0, "Draft PR #12 с поправката.");
  await assert.rejects(w.accept(a), { code: "CLAUDE_AGENT_ACCEPT_NEEDS_PR" });
  const at = ` с PR #12 на ${SHA}`;
  const good = { headShaFull: SHA, base: "main", merged: true, checks: [{ status: "completed", conclusion: "success" }] };
  for (const [pull, code] of [
    [{ ...good, headShaFull: "b".repeat(40) }, "CLAUDE_AGENT_ACCEPT_PR_MISMATCH"],
    [{ ...good, checks: [{ status: "completed", conclusion: "failure" }] }, "CLAUDE_AGENT_ACCEPT_CI"],
    [{ ...good, checks: null }, "CLAUDE_AGENT_ACCEPT_CI"],
    [{ ...good, merged: false }, "CLAUDE_AGENT_ACCEPT_NOT_MERGED"],
  ]) {
    w.pull = pull;
    await assert.rejects(w.accept(a, at), { code });
  }
  await assert.rejects(w.accept(a, ` с PR #13 на ${SHA}`), { code: "CLAUDE_AGENT_ACCEPT_PR_MISMATCH" });
  assert.equal(w.calls.length, 1);
  w.pull = good;
  assert.equal((await w.accept(a, at)).next.taskId, b);
  assert.equal((await w.state(a)).claudeAgent.acceptance.stage, "merged-ci");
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
  await cancelTaskRun({ ownerId, runId: (await w.state(a)).id });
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
