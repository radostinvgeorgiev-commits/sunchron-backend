import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";

import {
  agentRunIdFor, CLAUDE_RUN_KIND, CODEX_RUN_KIND, openAgentStores,
  readAssignableTask, reserveAgentRun, watchAgentRun,
} from "../src/services/agentRunCore.js";
import { claudeAgentTaskIntent, codexAgentTaskIntent } from "../src/services/claudeAgentIntent.js";
import {
  CODEX_CLOUD_CLI_VERSION,
  codexCloudConfigurationProblem,
  codexCloudFailureText,
  dispatchCodexCloudTask,
  formatCodexCloudDispatch,
} from "../src/services/codexCloudAgentService.js";
import { createFirestoreTaskRunStore } from "../src/services/firestoreTaskRunStore.js";
import { createFirestoreTaskStore } from "../src/services/firestoreTaskStore.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import { createTaskDraft, listTasks } from "../src/services/taskManagementService.js";
import { cancelTaskRun, setFirestoreTaskRunStoreForTests } from "../src/services/taskRunService.js";

const env = {
  CODEX_CLOUD_CLI: "/opt/codex/bin/codex",
  CODEX_CLOUD_HOME: "/var/lib/novarium-codex",
  CODEX_CLOUD_ENVIRONMENT: "env_0123456789@radostinvgeorgiev-commits/sunchron-backend",
  PATH: "/usr/bin",
  ANTHROPIC_API_KEY: "must-not-reach-the-client",
};
const THREAD = "01999999-aaaa-7bbb-8ccc-0123456789ab";
const ownerId = "owner-1";
const MESSAGES = "synchron-conversation-memory-v1";
const RUNS = "synchron-task-runs-v1";
const executeWrite = async ({ execute }) => execute();

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.kill = () => child.emit("close", null);
  child.event = (value) => child.stdout.write(`${JSON.stringify(value)}\n`);
  child.close = (code = 0, errors = "") => {
    if (errors) child.stderr.write(errors);
    setImmediate(() => child.emit("close", code));
  };
  return child;
}

// A stand-in CLI: preflight answers at once, `exec` follows `onExec`.
function cli({ version = CODEX_CLOUD_CLI_VERSION, login = "Logged in using ChatGPT\n", onExec } = {}) {
  const calls = [];
  const spawnImpl = (file, args, options) => {
    const call = { file, args, options, prompt: "" };
    calls.push(call);
    const child = fakeChild();
    call.child = child;
    child.stdin.on("data", (chunk) => {
      call.prompt += chunk;
    });
    setImmediate(() => {
      if (args[0] === "--version") {
        child.stdout.write(`${version}\n`);
        child.close(0);
      } else if (args[0] === "login") {
        child.close(login ? 0 : 1, login || "Not logged in\n");
      } else {
        onExec?.(child);
      }
    });
    return child;
  };
  return { spawnImpl, calls, execs: () => calls.filter(({ args }) => args[0] === "exec") };
}

const started = (child) => {
  child.event({ type: "thread.started", thread_id: THREAD });
  child.event({ type: "turn.started" });
};
const answered = (child, text = "main е чист") => {
  child.event({ type: "item.completed", item: { type: "agent_message", text } });
  child.event({ type: "turn.completed" });
};

async function world(t) {
  const db = createLocalDocumentStore();
  const client = createFirestoreTaskStore({ env, documentStore: db });
  setFirestoreTaskRunStoreForTests(createFirestoreTaskRunStore({ env, documentStore: db }));
  t.after(() => setFirestoreTaskRunStoreForTests(null));
  const task = await createTaskDraft({ ownerId, title: "Провери main", note: "само четене" }, { client });
  const background = [];
  const w = {
    db,
    task,
    background,
    input: {
      ownerId,
      role: "owner",
      sessionId: "chat-1",
      message: `Възложи задача ${task.id} на Codex агента`,
    },
    dispatch: (fake, options = {}) =>
      dispatchCodexCloudTask(options.input || w.input, {
        env: options.env || env,
        documentStore: db,
        executeWrite,
        spawnImpl: fake.spawnImpl,
        onBackground: (done) => background.push(done),
        ...options,
      }),
    notes: async () => (await listTasks({ ownerId }, { client }))[0].notes.map(({ text }) => text),
    messages: async () =>
      (await db.queryEqual(MESSAGES, "sessionId", "chat-1")).map(({ data }) => data),
    runs: async () =>
      (await db.queryEqual(RUNS, "mode", "codex-agent")).map(({ id, data }) => ({ ...data, id })),
  };
  return w;
}

test("only a direct command with one exact task id names the Codex agent", () => {
  const id = "task-d9b4ee2f-fc65-412f-a754-b9b43898b794";
  for (const text of [
    `Възложи задача ${id} на Codex агента`,
    `Моля, дай на кодекс задача ${id}.`,
    `assign task ${id} to Codex Cloud`,
  ]) {
    assert.deepEqual(codexAgentTaskIntent(text), { kind: "existing", taskId: id });
    assert.equal(claudeAgentTaskIntent(text), null);
  }
  for (const text of [
    `Не възлагай задача ${id} на Codex`,
    `„Възложи задача ${id} на Codex“ е пример`,
    `Възложи задача ${id} на Codex и я слей`,
  ]) {
    assert.equal(codexAgentTaskIntent(text).kind, "ambiguous", text);
  }
});

test("missing settings, Cloud Run, another repository or a temporary sign-in folder block with a typed reason", async (t) => {
  const w = await world(t);
  const fake = cli();
  for (const [over, code] of [
    [{ K_SERVICE: "synchron-backend-google" }, "CODEX_CLOUD_AUTH_NOT_DURABLE"],
    [{ CODEX_CLOUD_CLI: "codex" }, "CODEX_CLOUD_NOT_CONFIGURED"],
    [{ CODEX_CLOUD_HOME: "/tmp/codex" }, "CODEX_CLOUD_NOT_CONFIGURED"],
    [{ CODEX_CLOUD_ENVIRONMENT: "env_0123456789@someone/else" }, "CODEX_CLOUD_NOT_CONFIGURED"],
    [{ CODEX_CLOUD_ENVIRONMENT: "--invalid@radostinvgeorgiev-commits/sunchron-backend" }, "CODEX_CLOUD_NOT_CONFIGURED"],
    [{ CODEX_CLOUD_ENVIRONMENT: "env_0123456789" }, "CODEX_CLOUD_NOT_CONFIGURED"],
  ]) {
    await assert.rejects(w.dispatch(fake, { env: { ...env, ...over } }), { code });
  }
  assert.ok(codexCloudConfigurationProblem({}));
  assert.equal(codexCloudConfigurationProblem(env), "");
  assert.equal(fake.calls.length, 0);
  assert.equal((await w.runs()).length, 0);
});

test("another CLI version or no ChatGPT sign-in starts nothing", async (t) => {
  const w = await world(t);
  for (const [options, code] of [
    [{ version: "codex-cli 0.181.0" }, "CODEX_CLOUD_CLI_UNSUPPORTED"],
    [{ login: "Not Logged in using ChatGPT" }, "CODEX_CLOUD_NOT_SIGNED_IN"],
    [{ login: "" }, "CODEX_CLOUD_NOT_SIGNED_IN"],
    [{ login: "Logged in using an API key\n" }, "CODEX_CLOUD_NOT_SIGNED_IN"],
  ]) {
    const fake = cli(options);
    await assert.rejects(w.dispatch(fake), { code });
    assert.equal(fake.execs().length, 0);
  }
  assert.equal((await w.runs()).length, 0);
});

test("only the owner can start, and only their own open task", async (t) => {
  const w = await world(t);
  const fake = cli();
  await assert.rejects(w.dispatch(fake, { input: { ...w.input, sessionId: " " } }), {
    code: "CODEX_CLOUD_SESSION_REQUIRED",
  });
  await assert.rejects(w.dispatch(fake, { input: { ...w.input, role: "member" } }), {
    code: "CODEX_CLOUD_OWNER_REQUIRED",
  });
  await assert.rejects(w.dispatch(fake, { input: { ...w.input, ownerId: "owner-2" } }), {
    code: "CODEX_CLOUD_TASK_NOT_FOUND",
  });
  assert.equal(fake.calls.length, 0);
});

test("one thread in the confirmed environment, and its answer lands in the same task and chat", async (t) => {
  const w = await world(t);
  let child;
  const fake = cli({ onExec: (made) => { child = made; started(made); } });
  const [first, second] = await Promise.all([w.dispatch(fake), w.dispatch(fake)]);
  assert.equal(fake.execs().length, 1);
  const [exec] = fake.execs();
  assert.deepEqual(exec.args, ["exec", "--cloud", "--env", "env_0123456789", "--json", "--skip-git-repo-check", "-"]);
  assert.equal(exec.options.env.CODEX_HOME, env.CODEX_CLOUD_HOME);
  assert.equal(exec.options.env.ANTHROPIC_API_KEY, undefined);
  assert.match(exec.prompt, /Задание: Провери main\nБележка: само четене/u);
  const fresh = [first, second].find(({ repeated }) => !repeated);
  assert.equal(fresh.state, "started");
  assert.equal(fresh.threadId, THREAD);
  assert.match(formatCodexCloudDispatch(fresh), /още няма резултат/u);
  assert.equal((await w.messages()).length, 0);

  const heard = [];
  const stop = watchAgentRun(
    { ownerId, sessionId: "chat-1", runId: fresh.runId },
    (state) => heard.push(state),
    assert.fail,
    { env, documentStore: w.db },
  );
  answered(child);
  await Promise.all(w.background);
  stop();

  const [run] = await w.runs();
  assert.equal(run.status, "completed");
  assert.equal(run.codexAgent.result, "main е чист");
  assert.equal(run.verificationEvidence[0].verified, false);
  assert.match((await w.notes()).at(-1), /Резултат от Codex агент: main е чист/u);
  const [message, ...more] = await w.messages();
  assert.equal(more.length, 0);
  assert.equal(message.source, "codex-agent");
  assert.match(message.content, /main е чист/u);
  assert.equal(heard.at(-1).messageId, `codex-agent-${run.codexAgent.attemptId}`);

  const again = await w.dispatch(fake);
  assert.equal(again.repeated, true);
  assert.equal(fake.execs().length, 1);
  assert.match(formatCodexCloudDispatch(again), /вече върна резултат/u);
});

test("an unknown start stays locked, and a late answer is still delivered", async (t) => {
  const w = await world(t);
  let child;
  const fake = cli({ onExec: (made) => { child = made; } });
  const error = await w.dispatch(fake, { startMs: 5 }).catch((caught) => caught);
  assert.equal(error.code, "CODEX_CLOUD_START_UNCERTAIN");
  assert.ok(error.runId);
  assert.equal((await w.runs())[0].codexAgent.state, "uncertain");
  assert.equal((await w.dispatch(fake)).repeated, true);
  assert.equal(fake.execs().length, 1);
  started(child);
  answered(child);
  await Promise.all(w.background);
  assert.equal((await w.runs())[0].status, "completed");
});

test("a sign-in refused at the start frees the task; nothing is reported as started", async (t) => {
  const w = await world(t);
  const fake = cli({
    onExec: (child) => child.close(1, "Error: Sign in with ChatGPT and reopen Codex to use Cloud.\n"),
  });
  await assert.rejects(w.dispatch(fake), { code: "CODEX_CLOUD_NOT_SIGNED_IN" });
  await Promise.all(w.background);
  assert.equal((await w.runs())[0].codexAgent.state, "refused");
  assert.equal((await w.messages()).length, 0);
});

test("a failed turn and a lost connection are said as they are, never as a result", async (t) => {
  for (const [end, state, again] of [
    [(child) => child.event({ type: "turn.failed", error: { message: "raw detail" } }), "failed", false],
    [(child) => started(child), "lost", true],
    [(child) => child.close(1, "Sign in with ChatGPT and reopen Codex to use Cloud"), "lost", true],
    [(child) => child.close(1, "socket closed"), "lost", true],
  ]) {
    const w = await world(t);
    let child;
    const fake = cli({ onExec: (made) => { child = made; started(made); } });
    await w.dispatch(fake);
    end(child);
    await Promise.all(w.background);
    const [run] = await w.runs();
    assert.equal(run.codexAgent.state, state);
    assert.equal(run.codexAgent.result, undefined);
    const [message] = await w.messages();
    assert.match(message.content, /не върна резултат/u);
    assert.doesNotMatch(message.content, /raw detail|socket/u);
    // Only a definite end frees the task for a new command.
    assert.equal((await w.dispatch(fake)).repeated === true, again);
    if (!again) child.close(1);
    await Promise.all(w.background);
  }
});

test("an answer that looks like a key is not saved, and a released run stays untouched", async (t) => {
  const w = await world(t);
  let child;
  const fake = cli({ onExec: (made) => { child = made; started(made); } });
  await w.dispatch(fake);
  answered(child, `token: ${"x".repeat(30)}`);
  await Promise.all(w.background);
  assert.doesNotMatch(JSON.stringify([await w.runs(), await w.messages(), await w.notes()]), /xxxxxxxx/u);

  const released = await world(t);
  const receipt = await released.dispatch(fake);
  await cancelTaskRun({ ownerId, runId: receipt.runId });
  answered(child);
  await Promise.all(released.background);
  assert.equal((await released.runs())[0].status, "cancelled");
  assert.equal((await released.messages()).length, 0);
});

test("the chat gets the concrete reason", () => {
  assert.match(
    codexCloudFailureText({ code: "CAPABILITY_NOT_CONFIGURED" }, true),
    /CODEX_CLOUD_NOT_CONFIGURED/u,
  );
  assert.match(codexCloudFailureText(new Error("raw")), /Codex не е пускан/u);
});

test("the chat sends the command to the one Codex tool, which refuses on the site's server", async (t) => {
  const { detectCapabilityRequests } = await import("../src/routes/chat.js");
  const { executeCapability } = await import("../src/tools/capabilityEngine.js");
  const message = "Възложи задача task-d9b4ee2f-fc65-412f-a754-b9b43898b794 на Codex агента";
  const [request, ...more] = detectCapabilityRequests(message);
  assert.equal(more.length, 0);
  assert.equal(request.capability, "code.codex-agent-task");

  const before = process.env.K_SERVICE;
  process.env.K_SERVICE = "synchron-backend-google";
  t.after(() => {
    if (before === undefined) delete process.env.K_SERVICE;
    else process.env.K_SERVICE = before;
  });
  const error = await executeCapability(request.capability, {
    ownerId,
    sessionId: "chat-1",
    message,
    identity: { role: "owner", memoryOwnerId: ownerId },
  }).then(assert.fail, (caught) => caught);
  assert.equal(error.code, "CAPABILITY_NOT_CONFIGURED");
  assert.match(codexCloudFailureText(error), /не може да се пази трайно/u);
});

test("Claude and Codex both read empty slots before commit, only one reserves the task", async (t) => {
  const { db, task } = await world(t);
  const taskId = task.id;
  const gate = Promise.withResolvers();
  let arrived = 0;
  const reserve = async (provider) => {
    const kind = { ...provider, error: (message, status, code) => Object.assign(new Error(message), { status, code }) };
    const stores = openAgentStores(kind, { env, documentStore: db });
    const commit = stores.commit;
    stores.commit = async (ops) => {
      if (++arrived === 2) gate.resolve();
      await gate.promise;
      return commit(ops);
    };
    return reserveAgentRun(stores, kind, {
      ownerId, taskId, sessionId: "chat-1", now: Date.now,
      runId: agentRunIdFor(kind, ownerId, taskId),
      ready: () => readAssignableTask(stores, kind, { ownerId, taskId }),
    });
  };
  const outcomes = await Promise.allSettled([CLAUDE_RUN_KIND, CODEX_RUN_KIND].map(reserve));
  assert.equal(outcomes.filter(({ value }) => value?.won).length, 1);
  assert.equal(outcomes.find(({ reason }) => reason)?.reason.code, "TASK_BUSY");
});

test("text preceding the accepted thread cannot become its result", async (t) => {
  const w = await world(t);
  await w.dispatch(cli({ onExec(child) {
    answered(child, "unrelated");
    started(child);
    child.event({ type: "turn.completed" });
  } }));
  await Promise.all(w.background);
  assert.equal((await w.runs())[0].codexAgent.state, "failed");
  assert.doesNotMatch(JSON.stringify(await w.messages()), /unrelated/u);
});

test("creating a thread alone is not proof of submission and cannot trigger a retry", async (t) => {
  const w = await world(t);
  const fake = cli({ onExec(child) {
    child.event({ type: "thread.started", thread_id: THREAD });
    child.close(1);
  } });
  await assert.rejects(w.dispatch(fake), { code: "CODEX_CLOUD_START_UNCERTAIN" });
  await Promise.all(w.background);
  const next = await w.dispatch(fake);
  assert.equal(next.threadId, THREAD);
  assert.equal(next.state, "lost");
  assert.equal(fake.execs().length, 1);
});

test("commentary alone does not count as a final answer", async (t) => {
  const w = await world(t);
  await w.dispatch(cli({ onExec(child) {
    started(child);
    child.event({ type: "item.completed", item: { type: "agent_message", phase: "commentary", text: "working" } });
    child.event({ type: "turn.completed" });
  } }));
  await Promise.all(w.background);
  assert.equal((await w.runs())[0].codexAgent.state, "failed");
  assert.doesNotMatch(JSON.stringify(await w.messages()), /working/u);
});
