import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";

import { claudeAgentTaskIntent } from "../src/services/claudeAgentIntent.js";
import {
  completeClaudeAgentTask,
  dispatchClaudeAgentTask,
  formatClaudeAgentDispatch,
  isClaudeAgentConfigured,
} from "../src/services/claudeAgentSessionService.js";
import { isClaudeClientId } from "../src/services/mcpOAuthService.js";
import {
  createTaskDraft,
  listTasks,
  setFirestoreTaskStoreForTests,
} from "../src/services/taskManagementService.js";
import {
  listTaskRuns,
  setFirestoreTaskRunStoreForTests,
} from "../src/services/taskRunService.js";

const TOKEN = `sk-ant-oat01-${"t".repeat(40)}`;
const env = {
  PERSISTENCE_BACKEND: "firestore",
  GOOGLE_CLOUD_PROJECT: "test-project",
  FIRESTORE_DATABASE_ID: "(default)",
  CLAUDE_AGENT_ROUTINE_ID: "trig_01ABCDEFGHJKLMNOP",
  CLAUDE_AGENT_ROUTINE_TOKEN: TOKEN,
};
const SESSION = "session_01HJKLMNOPQRSTUVWXYZ";
const ownerId = "owner-1";
const identity = {
  role: "owner",
  memoryOwnerId: ownerId,
  clientId: "synchron-claude",
};

function memoryStore() {
  const rows = new Map();
  return {
    rows,
    async get(id) {
      return rows.has(id) ? { id, data: structuredClone(rows.get(id)) } : null;
    },
    async set(id, data) {
      rows.set(id, structuredClone(data));
    },
    async listByOwner(hash) {
      return [...rows]
        .filter(([, data]) => data.ownerHash === hash)
        .map(([id, data]) => ({ id, data: structuredClone(data) }));
    },
  };
}

beforeEach(() => {
  setFirestoreTaskStoreForTests(memoryStore());
  setFirestoreTaskRunStoreForTests(memoryStore());
});
afterEach(() => {
  setFirestoreTaskStoreForTests(null);
  setFirestoreTaskRunStoreForTests(null);
});

const audited = [];
const executeWrite = async (options) => {
  audited.push(options);
  return options.execute();
};

function started(calls = []) {
  return async (url, options) => {
    calls.push({ url, options });
    return Response.json({
      type: "routine_fire",
      claude_code_session_id: SESSION,
      claude_code_session_url: `https://claude.ai/code/${SESSION}`,
    });
  };
}

async function dispatched({ note = "", fetchImpl, title = "Провери main" } = {}) {
  const calls = [];
  const task = await createTaskDraft({ ownerId, title, note }, { env });
  const input = {
    ownerId,
    role: "owner",
    sessionId: "chat-1",
    message: `Възложи задача ${task.id} на Claude агента`,
  };
  const options = { env, executeWrite, fetchImpl: fetchImpl || started(calls) };
  const run = () => dispatchClaudeAgentTask(input, options);
  return { task, calls, input, options, run };
}

function resultFrom(calls, extra = {}) {
  const { text } = JSON.parse(calls[0].options.body);
  const field = (name) => new RegExp(`^${name}: (.+)$`, "mu").exec(text)[1];
  return {
    taskId: field("taskId"),
    runId: field("runId"),
    ticket: field("ticket"),
    sessionId: SESSION,
    result: "main е на 0d7291a",
    ...extra,
  };
}

const complete = (args, who = identity) =>
  completeClaudeAgentTask(who, args, { env, isAgentClient: isClaudeClientId });

test("only a direct command with one exact task id starts the agent", () => {
  const id = "task-d9b4ee2f-fc65-412f-a754-b9b43898b794";
  for (const text of [
    `Възложи задача ${id} на Claude агента`,
    `Моля, дай на Claude задача ${id}.`,
    `assign task ${id} to Claude Code agent`,
  ]) {
    assert.deepEqual(claudeAgentTaskIntent(text), { kind: "existing", taskId: id });
  }
  for (const text of [
    `Не възлагай задача ${id} на Claude`,
    `Ако успееш, възложи задача ${id} на Claude`,
    `„Възложи задача ${id} на Claude“ е пример`,
    `Възложи задача ${id} на Claude и я слей`,
  ]) {
    assert.deepEqual(claudeAgentTaskIntent(text), { kind: "ambiguous" });
  }
  assert.equal(claudeAgentTaskIntent("Какво е Claude?"), null);
  assert.equal(claudeAgentTaskIntent(`Покажи ${id}`), null);
});

test("avatar → agent session → result in the same task", async () => {
  const { task, calls, run } = await dispatched({ note: "Само четене" });
  const receipt = await run();
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    "https://api.anthropic.com/v1/claude_code/routines/trig_01ABCDEFGHJKLMNOP/fire",
  );
  assert.equal(calls[0].options.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(receipt.agentSessionId, SESSION);
  assert.equal(audited.at(-1).action, "claude.agent.assignment");
  const reply = formatClaudeAgentDispatch(receipt);
  assert.match(reply, new RegExp(SESSION, "u"));
  assert.match(reply, /още няма резултат/u);

  let [saved] = await listTaskRuns({ ownerId }, { env });
  assert.equal(saved.status, "running");
  assert.equal(saved.sessionId, "chat-1");

  const args = resultFrom(calls);
  assert.doesNotMatch(JSON.stringify([saved, receipt]), new RegExp(args.ticket, "u"));
  const done = await complete(args);
  assert.equal(done.status, "completed");
  [saved] = await listTaskRuns({ ownerId }, { env });
  assert.equal(saved.status, "completed");
  let [stored] = await listTasks({ ownerId }, { env });
  assert.equal(stored.id, task.id);
  assert.equal(
    stored.notes.at(-1).text,
    `Резултат от Claude агент (${SESSION}): main е на 0d7291a`,
  );

  // A repeat keeps the first result and adds nothing.
  const again = await complete({ ...args, sessionId: SESSION.replace("session_", "cse_"), result: "друго" });
  assert.equal(again.result, "main е на 0d7291a");
  [stored] = await listTasks({ ownerId }, { env });
  assert.equal(stored.notes.length, 2);
});

test("a forged, foreign or mismatched result is refused", async () => {
  const { calls, run } = await dispatched();
  await run();
  const args = resultFrom(calls);
  const rejected = { code: "CLAUDE_AGENT_RESULT_REJECTED" };
  await assert.rejects(complete({ ...args, ticket: "0".repeat(64) }), rejected);
  await assert.rejects(complete({ ...args, sessionId: "session_01OTHEROTHER" }), rejected);
  await assert.rejects(
    complete({ ...args, taskId: "task-d9b4ee2f-fc65-412f-a754-b9b43898b794" }),
    rejected,
  );
  await assert.rejects(complete(args, { ...identity, memoryOwnerId: "owner-2" }), rejected);
  await assert.rejects(complete(args, { ...identity, role: "member" }), {
    code: "CLAUDE_AGENT_OWNER_REQUIRED",
  });
  await assert.rejects(complete(args, { ...identity, clientId: "synchron-chatgpt" }), {
    code: "CLAUDE_AGENT_CLIENT_FORBIDDEN",
  });
  await assert.rejects(complete({ ...args, result: `token: ${"x".repeat(20)}` }), {
    code: "CLAUDE_AGENT_SECRET_BLOCKED",
  });
  await assert.rejects(complete({ ...args, result: "x".repeat(1_501) }), {
    code: "CLAUDE_AGENT_RESULT_INVALID",
  });
  const [stored] = await listTasks({ ownerId }, { env });
  assert.equal(stored.notes.length, 0);
});

test("the same task never starts twice, also after an uncertain start", async () => {
  const first = await dispatched();
  await first.run();
  await assert.rejects(first.run(), { code: "CLAUDE_AGENT_ALREADY_RUNNING" });
  assert.equal(first.calls.length, 1);

  let attempts = 0;
  const lost = await dispatched({
    fetchImpl: async () => {
      attempts += 1;
      throw new TypeError("fetch failed");
    },
  });
  await assert.rejects(lost.run(), { code: "CLAUDE_AGENT_START_UNCERTAIN" });
  await assert.rejects(lost.run(), { code: "CLAUDE_AGENT_ALREADY_RUNNING" });
  assert.equal(attempts, 1);
});

test("two simultaneous commands start one session", async () => {
  const { calls, run } = await dispatched();
  const outcomes = await Promise.allSettled([run(), run()]);
  assert.deepEqual(outcomes.map(({ status }) => status).sort(), ["fulfilled", "rejected"]);
  assert.equal(calls.length, 1);
});

test("a definite refusal is recorded as failed and may be tried again", async () => {
  const { options, run } = await dispatched({
    fetchImpl: async () =>
      Response.json({ error: { message: "secret upstream text" } }, { status: 429 }),
  });
  await assert.rejects(run(), (error) => {
    assert.equal(error.code, "CLAUDE_AGENT_LIMIT");
    assert.doesNotMatch(error.message, /upstream/u);
    return true;
  });
  const [saved] = await listTaskRuns({ ownerId }, { env });
  assert.equal(saved.status, "failed");
  options.fetchImpl = started();
  assert.equal((await run()).agentSessionId, SESSION);
});

test("nothing is sent without configuration, owner role, task or with a secret", async () => {
  const { calls, input, options, run } = await dispatched({
    note: `api_key=${"k".repeat(30)}`,
  });
  await assert.rejects(run(), { code: "CLAUDE_AGENT_SECRET_BLOCKED" });
  await assert.rejects(dispatchClaudeAgentTask({ ...input, role: "member" }, options), {
    code: "CLAUDE_AGENT_OWNER_REQUIRED",
  });
  const bare = { ...env, CLAUDE_AGENT_ROUTINE_TOKEN: "" };
  assert.equal(isClaudeAgentConfigured(bare), false);
  await assert.rejects(dispatchClaudeAgentTask(input, { ...options, env: bare }), {
    code: "CLAUDE_AGENT_NOT_CONFIGURED",
  });
  await assert.rejects(
    dispatchClaudeAgentTask(
      { ...input, message: "Възложи задача task-d9b4ee2f-fc65-412f-a754-b9b43898b794 на Claude" },
      options,
    ),
    { code: "CLAUDE_AGENT_TASK_NOT_FOUND" },
  );
  assert.equal(calls.length, 0);
});
