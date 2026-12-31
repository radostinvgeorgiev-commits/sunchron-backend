import assert from "node:assert/strict";
import test from "node:test";

import { claudeAgentTaskIntent } from "../src/services/claudeAgentIntent.js";
import {
  ClaudeAgentError,
  claudeAgentConfigurationProblem,
  claudeAgentFailureText,
  claudeAgentRunToFollow,
  watchClaudeAgentRun,
  completeClaudeAgentTask,
  dispatchClaudeAgentTask,
  formatClaudeAgentDispatch,
  isClaudeAgentConfigured,
} from "../src/services/claudeAgentSessionService.js";
import { createFirestoreTaskRunStore } from "../src/services/firestoreTaskRunStore.js";
import { createFirestoreTaskStore } from "../src/services/firestoreTaskStore.js";
import { AuditSafetyError } from "../src/services/permissionService.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import {
  addTaskNote,
  confirmTaskStatusChange,
  linkTaskToProject,
  createTaskDraft,
  listTasks,
} from "../src/services/taskManagementService.js";
import {
  cancelTaskRun,
  getTaskRun,
  setFirestoreTaskRunStoreForTests,
} from "../src/services/taskRunService.js";

const TOKEN = `sk-ant-oat01-${"t".repeat(40)}`;
const env = {
  CLAUDE_AGENT_ROUTINE_ID: "trig_01ABCDEFGHJKLMNOP",
  CLAUDE_AGENT_ROUTINE_TOKEN: TOKEN,
  MCP_CLAUDE_AGENT_RESULT_ENABLED: "true",
};
const SESSION = "session_01HJKLMNOPQRSTUVWXYZ";
const GRANTS = "synchron-mcp-oauth-grants-v1";
const RUNS = "synchron-task-runs-v1";
const MESSAGES = "synchron-conversation-memory-v1";
const HOUR = 3_600_000;
const ownerId = "owner-1";
const identity = {
  id: "subject-1",
  role: "owner",
  memoryOwnerId: ownerId,
  clientId: "synchron-claude",
  grantId: "grant-1",
  scopes: ["synchron:read", "synchron:agent.result"],
};
const executeWrite = async ({ execute }) => execute();

// One isolated database with Firestore's own preconditions; every "server"
// below is a separate caller of it.
async function world(t, { note = "", title = "Провери main", fetchImpl } = {}) {
  const db = createLocalDocumentStore();
  const client = createFirestoreTaskStore({ env, documentStore: db });
  setFirestoreTaskRunStoreForTests(createFirestoreTaskRunStore({ env, documentStore: db }));
  t.after(() => setFirestoreTaskRunStoreForTests(null));
  const clock = { at: Date.parse("2026-12-30T10:00:00Z") };
  const now = () => clock.at;
  const grant = (extra = {}) =>
    db.set(GRANTS, identity.grantId, {
      ...identity,
      subject: identity.id,
      expiresAt: new Date(clock.at + 1_000 * HOUR).toISOString(),
      revokedAt: null,
      ...extra,
    });
  await grant();
  const task = await createTaskDraft({ ownerId, title, note }, { client });
  const calls = [];
  const w = {
    db, client, clock, grant, task, calls,
    fetchImpl:
      fetchImpl ||
      (async (url, options) => {
        calls.push({ url, options, ...JSON.parse(options.body) });
        return Response.json({ type: "routine_fire", claude_code_session_id: SESSION });
      }),
    input: {
      ownerId,
      role: "owner",
      sessionId: "chat-1",
      message: `Възложи задача ${task.id} на Claude агента`,
    },
    run: (documentStore = db, input = w.input) =>
      dispatchClaudeAgentTask(input, { env, documentStore, executeWrite, now, fetchImpl: w.fetchImpl }),
    complete: (args, who = identity, documentStore = db, over = env) =>
      completeClaudeAgentTask(who, args, { env: over, documentStore, now }),
    args(extra = {}, call = 0) {
      const field = (name) => new RegExp(`^${name}: (.+)$`, "mu").exec(calls[call].text)[1];
      return {
        taskId: field("taskId"),
        runId: field("runId"),
        ticket: field("ticket"),
        sessionId: SESSION,
        result: "main е на 0d7291a",
        ...extra,
      };
    },
    notes: async () => (await listTasks({ ownerId }, { client }))[0].notes.map(({ text }) => text),
    messages: async () =>
      (await db.queryEqual(MESSAGES, "sessionId", "chat-1")).map(({ data }) => data),
    runs: async () => (await db.queryEqual(RUNS, "mode", "claude-agent")).map(({ data }) => data),
  };
  return w;
}

// A database view whose commits can be held or broken.
const wrap = (db, commitOperations) => ({ ...db, commitOperations });
const lost = () => Object.assign(new Error("timeout"), { code: "FIRESTORE_TIMEOUT", status: 503 });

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

test("avatar → agent session → one result in the same task and the same chat", async (t) => {
  const w = await world(t, { note: "Само четене" });
  await addTaskNote({ ownerId, taskId: w.task.id, note: "Лична по-късна бележка" }, { client: w.client });
  const receipt = await w.run();
  assert.equal(w.calls.length, 1);
  assert.equal(
    w.calls[0].url,
    "https://api.anthropic.com/v1/claude_code/routines/trig_01ABCDEFGHJKLMNOP/fire",
  );
  assert.equal(w.calls[0].options.headers.Authorization, `Bearer ${TOKEN}`);
  assert.match(w.calls[0].text, /Бележка: Само четене/u);
  assert.doesNotMatch(w.calls[0].text, /Лична/u);
  assert.equal(receipt.agentSessionId, SESSION);
  assert.match(formatClaudeAgentDispatch(receipt), /още няма резултат/u);
  const args = w.args({ result: "main е на 0d7291a\nи е зелен" });
  assert.doesNotMatch(JSON.stringify([await w.runs(), receipt]), new RegExp(args.ticket, "u"));

  const done = await w.complete(args);
  assert.equal(done.status, "completed");
  assert.equal(done.repeated, false);
  const run = await getTaskRun({ ownerId, runId: args.runId });
  assert.equal(run.status, "completed");
  assert.equal(run.verificationEvidence[0].verified, false);
  assert.equal(run.latestVerifiedOutcome, null);
  assert.equal((await w.notes()).at(-1), `Резултат от Claude агент (${SESSION}): main е на 0d7291a и е зелен`);
  const [message] = await w.messages();
  assert.equal(message.role, "assistant");
  assert.equal(message.ownerId, ownerId);
  assert.equal(message.externalData, true);
  for (const part of [args.result, args.taskId, args.runId, SESSION, "не е проверил"])
    assert.ok(message.content.includes(part), part);

  // A replay with another text returns the first result and writes nothing.
  const again = await w.complete({ ...args, sessionId: SESSION.replace("session_", "cse_"), result: "друго" });
  assert.equal(again.result, args.result);
  assert.equal(again.repeated, true);
  assert.equal((await w.notes()).length, 3);
  assert.equal((await w.messages()).length, 1);
  // A new command shows the result instead of starting again.
  assert.match(formatClaudeAgentDispatch(await w.run()), /вече върна резултат[^]*0d7291a/u);
  assert.equal(w.calls.length, 1);
});

test("two servers that both saw a free task send one start", async (t) => {
  const w = await world(t);
  let waiting = 0;
  let open;
  const both = new Promise((resolve) => (open = resolve));
  const server = () => {
    let first = true;
    return wrap(w.db, async (operations) => {
      if (first) {
        first = false;
        if ((waiting += 1) === 2) open();
        await both;
      }
      return w.db.commitOperations(operations);
    });
  };
  const other = await import("../src/services/claudeAgentSessionService.js?server=2");
  const receipts = await Promise.all([
    w.run(server()),
    other.dispatchClaudeAgentTask(w.input, {
      env, documentStore: server(), executeWrite, now: () => w.clock.at, fetchImpl: w.fetchImpl,
    }),
  ]);
  assert.equal(waiting, 2);
  assert.equal(w.calls.length, 1);
  assert.equal((await w.runs()).length, 1);
  assert.deepEqual(receipts.map(({ repeated }) => Boolean(repeated)).sort(), [false, true]);
});

test("an unknown start stays locked for good, until its result or the owner's stop", async (t) => {
  let attempts = 0;
  let text;
  const w = await world(t, {
    fetchImpl: async (_url, options) => {
      attempts += 1;
      text = JSON.parse(options.body).text;
      throw new TypeError("fetch failed");
    },
  });
  await assert.rejects(w.run(), { code: "CLAUDE_AGENT_START_UNCERTAIN" });
  w.clock.at += 200 * HOUR;
  const locked = await w.run();
  assert.equal(locked.state, "uncertain");
  assert.match(formatClaudeAgentDispatch(locked), /още не е потвърдено/u);
  assert.equal(attempts, 1);

  // The session did start: its late answer settles the state by itself.
  w.calls.push({ text });
  await w.complete(w.args());
  const [saved] = await w.runs();
  assert.equal(saved.claudeAgent.sessionSource, "agent-report");
  assert.equal((await w.run()).state, "completed");
  assert.equal(attempts, 1);
});

test("a local stop keeps the turn; the confirmed release frees it and kills the old grant", async (t) => {
  const w = await world(t);
  await w.run();
  const old = w.args();
  assert.match(formatClaudeAgentDispatch(await w.run()), /не спира сесията в Claude/u);
  const stopped = await cancelTaskRun({ ownerId, runId: old.runId });
  assert.match(stopped.checkpoints.at(-1).message, /Спряно само тук/u);
  assert.equal((await w.run()).repeated, true);
  assert.equal(w.calls.length, 1);
  await w.run(w.db, { ...w.input, message: `Потвърждавам, че сесията по задача ${w.task.id} за Claude агента е спряна` });
  await assert.rejects(w.complete(old), { code: "CLAUDE_AGENT_RESULT_REJECTED" });
  await w.run();
  assert.equal(w.calls.length, 2);
  await assert.rejects(w.complete(old), { code: "CLAUDE_AGENT_RESULT_REJECTED" });
  assert.equal((await w.complete(w.args({}, 1))).status, "completed");
  assert.equal((await w.messages()).length, 1);
});

test("a stop that read the run before the result cannot erase the result", async (t) => {
  const w = await world(t);
  await w.run();
  const args = w.args();
  const store = createFirestoreTaskRunStore({ env, documentStore: w.db });
  setFirestoreTaskRunStoreForTests({
    ...store,
    async get(...input) {
      const row = await store.get(...input);
      await w.complete(args);
      return row;
    },
  });
  await assert.rejects(cancelTaskRun({ ownerId, runId: args.runId }));
  assert.equal((await w.runs())[0].claudeAgent.state, "completed");
});

test("a start whose receipt cannot be saved is shown, stays locked and recovers", async (t) => {
  const w = await world(t);
  let commits = 0;
  const broken = wrap(w.db, async (operations) => {
    if ((commits += 1) > 2) throw lost();
    return w.db.commitOperations(operations);
  });
  const receipt = await w.run(broken);
  assert.equal(receipt.notSaved, true);
  assert.match(formatClaudeAgentDispatch(receipt), new RegExp(`${SESSION}[^]*не можа да се запише`, "u"));
  w.clock.at += 10 * HOUR;
  assert.equal((await w.run()).state, "sending");
  assert.equal(w.calls.length, 1);
  await w.complete(w.args());
  assert.equal((await w.runs())[0].claudeAgent.agentSessionId, SESSION);
});

test("a reservation that cannot be saved starts nothing; a lost answer to it still starts once", async (t) => {
  const w = await world(t);
  await assert.rejects(w.run(wrap(w.db, async () => { throw lost(); })), {
    code: "CLAUDE_AGENT_RESERVATION_FAILED",
  });
  assert.equal(w.calls.length, 0);
  let first = true;
  await w.run(wrap(w.db, async (operations) => {
    await w.db.commitOperations(operations);
    if (first) { first = false; throw lost(); }
  }));
  assert.equal(w.calls.length, 1);
});

test("a definite refusal is recorded as failed and may be tried again", async (t) => {
  const w = await world(t);
  const good = w.fetchImpl;
  w.fetchImpl = async () =>
    Response.json({ error: { message: "secret upstream text" } }, { status: 401 });
  await assert.rejects(w.run(), (error) => {
    assert.equal(error.code, "CLAUDE_AGENT_AUTH_FAILED");
    assert.doesNotMatch(error.message, /upstream/u);
    return true;
  });
  assert.equal((await w.runs())[0].status, "failed");
  w.fetchImpl = good;
  assert.equal((await w.run()).agentSessionId, SESSION);
});

test("a reached limit is not taken as proof that nothing started", async (t) => {
  const w = await world(t);
  const good = w.fetchImpl;
  w.fetchImpl = async () =>
    Response.json({ error: { message: "secret upstream text" } }, { status: 429 });
  let runId;
  await assert.rejects(w.run(), (error) => {
    assert.equal(error.code, "CLAUDE_AGENT_LIMIT");
    assert.doesNotMatch(error.message, /upstream/u);
    assert.match(error.message, /лимит.*е спряна/su);
    runId = claudeAgentRunToFollow({ error });
    return true;
  });
  const [run] = await w.runs();
  assert.equal(run.claudeAgent.state, "uncertain");
  assert.equal(runId, run.id);
  w.fetchImpl = good;
  assert.equal((await w.run()).repeated, true);
  assert.equal(w.calls.length, 0);
  // A local stop is not enough; the owner's confirmation is.
  await cancelTaskRun({ ownerId, runId });
  assert.equal((await w.run()).repeated, true);
  await w.run(w.db, { ...w.input, message: `Потвърждавам, че сесията по задача ${w.task.id} за Claude агента е спряна` });
  assert.equal((await w.run()).agentSessionId, SESSION);
});

test("each refusal says why and what to do, without raw text or values", () => {
  const { CLAUDE_AGENT_ROUTINE_TOKEN: _token, ...noToken } = env;
  const missing = claudeAgentConfigurationProblem(noToken);
  assert.match(missing, /разрешението за старт/u);
  assert.doesNotMatch(missing, /номерът на задачата/u);
  const odd = claudeAgentConfigurationProblem({ ...env, CLAUDE_AGENT_ROUTINE_TOKEN: "Bearer hush-hush" });
  assert.equal(odd, missing);
  assert.equal(claudeAgentConfigurationProblem(env), "");

  const raw = Object.assign(new Error("ECONNRESET 10.0.0.1 hush-hush"), { code: "FIRESTORE_UNAVAILABLE" });
  for (const english of [false, true]) {
    assert.doesNotMatch(claudeAgentFailureText(raw, english), /hush|ECONN|10\.0/u);
    const logged = claudeAgentFailureText(new AuditSafetyError("x", "AUDIT_OUTCOME_UNCERTAIN"), english);
    assert.match(logged, /claude\.ai\/code/u);
  }
  assert.match(claudeAgentFailureText(raw), /Claude не е пускан/u);
  for (const code of ["CLAUDE_AGENT_RETURN_NOT_CONNECTED", "CLAUDE_AGENT_START_UNCERTAIN", "CLAUDE_AGENT_FORBIDDEN"])
    assert.doesNotMatch(
      claudeAgentFailureText(new ClaudeAgentError("текст", 409, code), true).replace("Освободи", ""),
      /[а-я]/iu,
    );
});

test("only the owner's own conversation can follow its run", async (t) => {
  const w = await world(t);
  await w.run();
  const { runId } = w.args();
  const at = (over) =>
    new Promise((resolve, reject) => {
      const stop = watchClaudeAgentRun(
        { ownerId, sessionId: "chat-1", runId, ...over },
        (state) => { queueMicrotask(() => stop()); resolve(state); },
        reject,
        { env, documentStore: w.db },
      );
    });
  assert.deepEqual(await at(), { state: "started", ended: false });
  assert.equal(await at({ ownerId: "owner-2" }), null);
  assert.equal(await at({ sessionId: "chat-2" }), null);
  assert.equal(await at({ sessionId: undefined }), null);
  assert.equal(await at({ runId: "../x" }), null);
  await w.complete(w.args());
  const done = await at();
  assert.equal(done.ended, true);
  assert.ok(await w.db.get(MESSAGES, done.messageId));
  // Handed to another conversation meanwhile: the old one hears nothing more.
  const seen = [];
  const stop = watchClaudeAgentRun({ ownerId, sessionId: "chat-1", runId }, (run) => seen.push(run), assert.fail, { env, documentStore: w.db });
  await new Promise(setImmediate);
  await w.db.set(RUNS, runId, { ...(await w.db.get(RUNS, runId)).data, sessionId: "chat-2" });
  await new Promise(setImmediate);
  assert.equal(seen.length, 2);
  assert.equal(seen[1], null);
  stop();
});

test("two results at once leave one result, one note and one message", async (t) => {
  const w = await world(t);
  await w.run();
  const done = await Promise.all([
    w.complete(w.args({ result: "първи" })),
    w.complete(w.args({ result: "втори" })),
  ]);
  assert.equal(done[0].result, done[1].result);
  assert.deepEqual(done.map(({ repeated }) => repeated).sort(), [false, true]);
  assert.equal((await w.notes()).length, 1);
  const messages = await w.messages();
  assert.equal(messages.length, 1);
  assert.ok(messages[0].content.includes(done[0].result));
});

test("a failed write leaves nothing half done and the same result can be sent again", async (t) => {
  const w = await world(t);
  await w.run();
  const args = w.args();
  await assert.rejects(w.complete(args, identity, wrap(w.db, async () => { throw lost(); })), {
    code: "CLAUDE_AGENT_RESULT_NOT_SAVED",
  });
  assert.deepEqual([(await w.notes()).length, (await w.messages()).length], [0, 0]);
  assert.equal((await w.runs())[0].status, "running");
  // Saved, but the answer was lost.
  const done = await w.complete(args, identity, wrap(w.db, async (operations) => {
    await w.db.commitOperations(operations);
    throw lost();
  }));
  assert.equal(done.result, args.result);
  assert.deepEqual([(await w.notes()).length, (await w.messages()).length], [1, 1]);
});

// Each ordinary change of a task, made through the given task store.
const ordinaryChanges = (w, client) => ({
  note: [
    () => addTaskNote({ ownerId, taskId: w.task.id, note: "моя бележка" }, { client }),
    (task) => assert.ok(task.notes.some(({ text }) => text === "моя бележка")),
  ],
  project: [
    () =>
      linkTaskToProject(
        { ownerId, taskId: w.task.id, projectId: "p-1" },
        { client, loadWorkspace: async () => ({ state: { projects: [{ id: "p-1" }] } }) },
      ),
    (task) => assert.equal(task.projectId, "p-1"),
  ],
  status: [
    async () => {
      const row = await w.db.get("synchron-tasks-v1", w.task.id);
      return confirmTaskStatusChange(
        { ownerId, sessionId: "chat-1", confirmationId: "c-1" },
        {
          client,
          executeWrite,
          consumeConfirmation: async () => {},
          validateConfirmation: async () => ({
            action: "tasks.write:update_status",
            resource: {
              taskId: w.task.id,
              ownerFingerprint: row.data.ownerHash,
              fromStatus: "draft",
              toStatus: "in_progress",
            },
          }),
        },
      );
    },
    (task) => assert.equal(task.status, "in_progress"),
  ],
});

for (const kind of ["note", "project", "status"]) {
  test(`a result and a ${kind} change at the same moment are both kept`, async (t) => {
    // The change lands between the read and the write of the result.
    const w = await world(t);
    await w.run();
    let first = true;
    const [change, check] = ordinaryChanges(w, w.client)[kind];
    await w.complete(w.args(), identity, wrap(w.db, async (operations) => {
      if (first) {
        first = false;
        await change();
      }
      return w.db.commitOperations(operations);
    }));
    let [task] = await listTasks({ ownerId }, { client: w.client });
    check(task);
    assert.ok(task.notes.at(-1).text.startsWith("Резултат от Claude агент"));

    // The result lands between the read and the write of the change.
    const x = await world(t);
    await x.run();
    let sent = false;
    const slow = {
      ...x.client,
      async set(...input) {
        if (!sent) {
          sent = true;
          await x.complete(x.args());
        }
        return x.client.set(...input);
      },
    };
    const [late, checkLate] = ordinaryChanges(x, slow)[kind];
    await late();
    [task] = await listTasks({ ownerId }, { client: x.client });
    checkLate(task);
    assert.equal(task.notes.filter(({ text }) => text.startsWith("Резултат от Claude агент")).length, 1);
  });
}

test("no session starts when its result could not come back", async (t) => {
  const w = await world(t);
  const notConnected = { code: "CLAUDE_AGENT_RETURN_NOT_CONNECTED" };
  await assert.rejects(
    dispatchClaudeAgentTask(w.input, {
      env: { ...env, MCP_CLAUDE_AGENT_RESULT_ENABLED: "" },
      documentStore: w.db, executeWrite, fetchImpl: w.fetchImpl,
    }),
    { code: "CLAUDE_AGENT_NOT_CONFIGURED" },
  );
  for (const extra of [
    { revokedAt: "2026-12-30T10:00:00Z" },
    { expiresAt: "2026-12-30T09:00:00Z" },
    { scopes: ["synchron:read", "synchron:agent.chat"] },
    { clientId: "synchron-chatgpt" },
    { memoryOwnerId: "owner-2" },
    { role: "member" },
  ]) {
    await w.grant(extra);
    await assert.rejects(w.run(), notConnected, JSON.stringify(extra));
  }
  // Revoked between the check and the reservation.
  await w.grant();
  await assert.rejects(
    w.run(wrap(w.db, async (operations) => {
      await w.grant({ revokedAt: "2026-12-30T10:00:00Z" });
      return w.db.commitOperations(operations);
    })),
    notConnected,
  );
  assert.equal(w.calls.length, 0);
  assert.equal((await w.runs()).length, 0);

  // Switched off after a start: the result waits, nothing is written.
  await w.grant();
  await w.run();
  await assert.rejects(
    w.complete(w.args(), identity, w.db, { ...env, MCP_CLAUDE_AGENT_RESULT_ENABLED: "" }),
    { code: "CLAUDE_AGENT_NOT_CONFIGURED" },
  );
  assert.equal((await w.notes()).length, 0);
  await w.complete(w.args());
});

test("a task changed just before the start is sent as it is now, or not at all", async (t) => {
  const between = (w, change) => {
    let first = true;
    return wrap(w.db, async (operations) => {
      if (first) {
        first = false;
        const row = await w.db.get("synchron-tasks-v1", w.task.id);
        await change(row);
      }
      return w.db.commitOperations(operations);
    });
  };
  const renamed = await world(t);
  await renamed.run(between(renamed, ({ id, data }) =>
    renamed.db.set("synchron-tasks-v1", id, { ...data, title: "Ново заглавие" })));
  assert.equal(renamed.calls.length, 1);
  assert.match(renamed.calls[0].text, /Задание: Ново заглавие/u);

  for (const [change, code] of [
    [(w) => ({ id, data }) => w.db.set("synchron-tasks-v1", id, { ...data, status: "completed" }), "CLAUDE_AGENT_TASK_CLOSED"],
    [(w) => ({ id }) => w.db.delete("synchron-tasks-v1", id), "CLAUDE_AGENT_TASK_NOT_FOUND"],
    [(w) => ({ id, data }) => w.db.set("synchron-tasks-v1", id, { ...data, ownerHash: "x" }), "CLAUDE_AGENT_TASK_NOT_FOUND"],
  ]) {
    const w = await world(t);
    await assert.rejects(w.run(between(w, change(w))), { code });
    assert.equal(w.calls.length, 0);
    assert.equal((await w.runs()).length, 0);
  }
});

test("a forged, foreign, mismatched or malformed result writes nothing", async (t) => {
  const w = await world(t);
  await w.run();
  const other = await createTaskDraft({ ownerId, title: "Друга" }, { client: w.client });
  const args = w.args();
  const rejected = "CLAUDE_AGENT_RESULT_REJECTED";
  const forbidden = "CLAUDE_AGENT_GRANT_REQUIRED";
  for (const [change, who, code] of [
    [{ ticket: "0".repeat(64) }, identity, rejected],
    [{ ticket: "x" }, identity, rejected],
    [{ sessionId: "session_01OTHEROTHER" }, identity, rejected],
    [{ taskId: other.id }, identity, rejected],
    [{ runId: `run-${other.id.slice(5)}` }, identity, rejected],
    [{ result: { text: "x" } }, identity, "CLAUDE_AGENT_RESULT_INVALID"],
    [{ result: " \n " }, identity, "CLAUDE_AGENT_RESULT_INVALID"],
    [{ result: "x".repeat(1_501) }, identity, "CLAUDE_AGENT_RESULT_INVALID"],
    [{ result: `token: ${"x".repeat(20)}` }, identity, "CLAUDE_AGENT_SECRET_BLOCKED"],
    [{}, { ...identity, memoryOwnerId: "owner-2" }, rejected],
    [{}, { ...identity, role: "member" }, "CLAUDE_AGENT_OWNER_REQUIRED"],
    [{}, { ...identity, clientId: "synchron-chatgpt" }, "CLAUDE_AGENT_CLIENT_FORBIDDEN"],
    [{}, { ...identity, grantId: null }, forbidden],
    [{}, { ...identity, grantId: "grant-2" }, forbidden],
    [{}, { ...identity, id: "subject-2" }, forbidden],
    [{}, { ...identity, scopes: ["synchron:read", "synchron:agent.chat"] }, forbidden],
  ]) {
    await assert.rejects(w.complete({ ...args, ...change }, who), { code }, JSON.stringify([change, who]));
  }
  // The token was changed: every ticket made with the old one is dead.
  await assert.rejects(
    w.complete(args, identity, w.db, { ...env, CLAUDE_AGENT_ROUTINE_TOKEN: `${TOKEN}2` }),
    { code: rejected },
  );
  for (const extra of [
    { revokedAt: "2026-12-30T10:00:00Z" },
    { expiresAt: "2026-12-30T09:00:00Z" },
    { scopes: ["synchron:read"] },
  ]) {
    await w.grant(extra);
    await assert.rejects(w.complete(args), { code: forbidden });
  }
  // Revoked between the check and the write.
  await w.grant();
  await assert.rejects(
    w.complete(args, identity, wrap(w.db, async (operations) => {
      await w.grant({ revokedAt: "2026-12-30T10:00:00Z" });
      return w.db.commitOperations(operations);
    })),
    { code: forbidden },
  );
  assert.deepEqual([(await w.notes()).length, (await w.messages()).length], [0, 0]);
});

test("nothing is sent without configuration, owner role, own task or with a secret", async (t) => {
  const w = await world(t, { note: `api_key=${"k".repeat(30)}` });
  await assert.rejects(w.run(), { code: "CLAUDE_AGENT_SECRET_BLOCKED" });
  await assert.rejects(w.run(w.db, { ...w.input, role: "member" }), { code: "CLAUDE_AGENT_OWNER_REQUIRED" });
  await assert.rejects(w.run(w.db, { ...w.input, ownerId: "owner-2" }), { code: "CLAUDE_AGENT_TASK_NOT_FOUND" });
  const bare = { ...env, CLAUDE_AGENT_ROUTINE_TOKEN: "" };
  assert.equal(isClaudeAgentConfigured(bare), false);
  await assert.rejects(dispatchClaudeAgentTask(w.input, { env: bare, documentStore: w.db }), {
    code: "CLAUDE_AGENT_NOT_CONFIGURED",
  });
  assert.equal(w.calls.length, 0);
});
