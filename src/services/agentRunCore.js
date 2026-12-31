import { createHash, randomUUID } from "node:crypto";

import { buildCognitiveMemoryMetadata } from "./cognitiveMemoryRecord.js";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import {
  createFirestoreMcpOAuthStore,
  isFirestoreWriteConflict,
} from "./firestoreMcpOAuthStore.js";
import { createFirestoreMemoryStore } from "./firestoreMemoryStore.js";
import { createFirestoreTaskRunStore } from "./firestoreTaskRunStore.js";
import { createFirestoreTaskStore } from "./firestoreTaskStore.js";
import { ASSISTANT_RELAY_TASK_TYPE } from "./taskManagementService.js";
import { newTaskRunDocument, ownerHash } from "./taskRunService.js";

// What every native agent adapter shares: one run document per owner and task
// as the durable lock, the start record, the delivery of the answer into the
// same task and conversation, and the watch of the open page.
//
// A `kind` names one agent: its run mode, the field of the run that holds its
// state, and the words used about it. Adapters add `error(message, status,
// suffix)` so that every refusal keeps the adapter's own error class.
export const CLAUDE_RUN_KIND = Object.freeze({
  mode: "claude-agent",
  field: "claudeAgent",
  name: "Claude",
  idSeed: "claude-agent-run-v1",
});
export const CODEX_RUN_KIND = Object.freeze({
  mode: "codex-agent",
  field: "codexAgent",
  name: "Codex",
  idSeed: "codex-agent-run-v1",
});
const RUN_KINDS = [CLAUDE_RUN_KIND, CODEX_RUN_KIND];

const MAX_ATTEMPTS = 3;
const MAX_NOTES = 50;
const MAX_CHECKPOINTS = 100;
const RUN_ID = /^run-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
export const AGENT_SECRET_PATTERN =
  /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AIza[\w-]{20,}|ya29\.[\w-]{20,})|(?:password|парола|api[\s_-]*key|secret|токен|token)\s*[:=]\s*\S+)/iu;

export function agentRunIdFor(kind, ownerId, taskId) {
  const hex = createHash("sha256")
    .update([kind.idSeed, ownerId, taskId].join("\0"))
    .digest("hex");
  return `run-${[hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join("-")}`;
}

// The existing task, run, conversation and grant collections in one database,
// so that one commit can cover all of them.
export function openAgentStores(kind, { env, documentStore } = {}) {
  const db = documentStore || createFirestoreDocumentStore({ env });
  const options = { env, documentStore: db };
  const collections = {
    tasks: createFirestoreTaskStore(options).collection,
    runs: createFirestoreTaskRunStore(options).collection,
    messages: createFirestoreMemoryStore(options).conversationCollection,
    grants: createFirestoreMcpOAuthStore(options).grantCollection,
  };
  const read = (collection, id) =>
    db.get(collection, id, { includeMetadata: true });
  return {
    collections,
    commit: (operations) => db.commitOperations(operations),
    async task(ownerId, taskId) {
      const row = await read(collections.tasks, taskId);
      if (
        !row ||
        row.data?.ownerHash !== ownerHash(ownerId) ||
        row.data.type === ASSISTANT_RELAY_TASK_TYPE
      ) {
        throw kind.error("Задачата не е намерена. Не създавам нова.", 404, "TASK_NOT_FOUND");
      }
      return row;
    },
    async run(ownerId, taskId, runId = agentRunIdFor(kind, ownerId, taskId), expected = kind) {
      const row = await read(collections.runs, runId);
      if (!row) return null;
      if (
        row.data?.ownerHash !== ownerHash(ownerId) ||
        row.data.mode !== expected.mode ||
        row.data[expected.field]?.taskId !== taskId
      ) {
        throw kind.error("Изпълнението не съответства на задачата.", 409, "RUN_MISMATCH");
      }
      return row;
    },
    grant: (grantId) => read(collections.grants, grantId),
    ownerGrants: (ownerId) =>
      db.queryEqual(collections.grants, "memoryOwnerId", ownerId, 1_000, {
        includeMetadata: true,
      }),
  };
}

export function withAgentCheckpoint(kind, data, { at, status, message, source, agent, ...changes }) {
  return {
    ...data,
    ...changes,
    status,
    [kind.field]: { ...data[kind.field], ...agent },
    steps: data.steps.map((step) => ({
      ...step,
      status: status === "completed" ? "completed" : status === "running" ? "running" : step.status,
    })),
    checkpoints: [
      ...data.checkpoints,
      { at, status, stepIndex: 0, stepKey: data.stepKey, message, source },
    ].slice(-MAX_CHECKPOINTS),
    updatedAt: at,
  };
}

// Only a definite end without an answer or the owner's own stop frees the
// task. An unknown start stays locked however much time passes.
export function mayStartAgain(kind, { data }) {
  const { state } = data[kind.field];
  return data.status === "cancelled" || state === "refused" || state === "failed";
}

// Only the title and the note written together with the task are the
// assignment. Later notes may hold other work and are not sent.
function assignmentFor(task) {
  const first = (Array.isArray(task.notes) ? task.notes : [])[0];
  return [
    `Задание: ${task.title}`,
    ...(first?.text && first.createdAt === task.createdAt
      ? [`Бележка: ${first.text}`]
      : []),
  ].join("\n");
}

// The open task and its text as they are right now, with the check that the
// same version is still there when the start is saved.
export async function readAssignableTask(stores, kind, { ownerId, taskId }) {
  const task = await stores.task(ownerId, taskId);
  if (["completed", "cancelled"].includes(task.data.status)) {
    throw kind.error("Задачата вече е приключена.", 409, "TASK_CLOSED");
  }
  const assignment = assignmentFor(task.data);
  if (AGENT_SECRET_PATTERN.test(assignment)) {
    throw kind.error(
      "Задачата прилича на съдържание с тайна или ключ. Не я изпращам.",
      400,
      "SECRET_BLOCKED",
    );
  }
  return {
    task,
    assignment,
    checks: [
      {
        type: "verify",
        collection: stores.collections.tasks,
        id: taskId,
        updateTime: task.updateTime,
      },
    ],
  };
}

// `ready` reads the task and whatever else must hold, again on every try.
export async function reserveAgentRun(stores, kind, { ownerId, taskId, sessionId, runId, now, ready }) {
  for (let attempt = 1; ; attempt += 1) {
    const current = await stores.run(ownerId, taskId);
    if (current && !mayStartAgain(kind, current)) return { row: current, won: false };
    const { task, assignment, checks } = await ready();
    // Keep existing run IDs and Watch subscriptions. Both reservations must
    // read the other slot inside the commit, even when it does not exist yet.
    const peer = RUN_KINDS.find(({ mode }) => mode !== kind.mode);
    const peerId = agentRunIdFor(peer, ownerId, taskId);
    const other = await stores.run(ownerId, taskId, peerId, peer);
    if (other && !mayStartAgain(peer, other) && other.data.status !== "completed") {
      throw kind.error(`Задачата е запазена за ${peer.name}. Не пускам ${kind.name}.`, 409, "TASK_BUSY");
    }
    const at = new Date(now()).toISOString();
    const attemptId = randomUUID();
    const agent = { taskId, attemptId, state: "reserved", reservedAt: at };
    const base =
      current?.data ||
      newTaskRunDocument(
        {
          ownerId,
          sessionId,
          projectId: task.data.projectId || "",
          title: task.data.title,
          mode: kind.mode,
          steps: [{ stepKey: taskId, title: task.data.title }],
        },
        { now: () => at, createId: () => runId.slice("run-".length) },
      );
    const data = withAgentCheckpoint(
      kind,
      {
        ...base,
        title: `${kind.name} агент: ${task.data.title}`.slice(0, 240),
        steps: [{ ...base.steps[0], title: task.data.title }],
        [kind.field]: {},
      },
      {
        at,
        status: "running",
        message: `Задачата е запазена за един старт на ${kind.name} агент.`,
        source: "orchestrator",
        agent,
        sessionId: sessionId || base.sessionId || "",
        nextAction: `Чакам резултата от ${kind.name}.`,
      },
    );
    try {
      await stores.commit([
        ...checks,
        {
          type: "verify",
          collection: stores.collections.runs,
          id: peerId,
          ...(other ? { updateTime: other.updateTime } : { createOnly: true }),
        },
        {
          type: "set",
          collection: stores.collections.runs,
          id: runId,
          data,
          ...(current ? { updateTime: current.updateTime } : { createOnly: true }),
        },
      ]);
      return { row: { id: runId, data }, assignment, won: true };
    } catch (error) {
      // The answer of the write may be lost although it was saved. The own
      // attempt id tells whose reservation is there; nothing was started yet.
      const saved = await stores.run(ownerId, taskId).catch(() => null);
      if (saved?.data[kind.field].attemptId === attemptId)
        return { row: saved, assignment, won: true };
      if (!isFirestoreWriteConflict(error) || attempt >= MAX_ATTEMPTS) {
        throw kind.error(
          `Стартът не можа да бъде запазен. ${kind.name} не е пускан.`,
          503,
          "RESERVATION_FAILED",
        );
      }
    }
  }
}

// Saves what is known about the start. Returns the saved run, or null when it
// could not be saved or the attempt is no longer the current one.
export async function recordAgentStart(stores, kind, { ownerId, taskId, attemptId, now }, change) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    try {
      const row = await stores.run(ownerId, taskId);
      const agent = row?.data[kind.field];
      if (agent?.attemptId !== attemptId || row.data.status === "cancelled")
        return null;
      // Already saved by an earlier try, or the session was faster.
      if (agent.state !== "reserved") return row;
      const data = withAgentCheckpoint(kind, row.data, {
        at: new Date(now()).toISOString(),
        ...change,
      });
      await stores.commit([
        {
          type: "set",
          collection: stores.collections.runs,
          id: row.id,
          data,
          updateTime: row.updateTime,
        },
      ]);
      return { ...row, data };
    } catch {
      // Read again: the reservation itself keeps the task locked meanwhile.
    }
  }
  return null;
}

export const agentMessageId = (kind, attemptId) => `${kind.mode}-${attemptId}`;

// The message in the conversation that gave the task, or null without one.
export function agentChatMessage(kind, { ownerId, run, attemptId, content, at }) {
  const { sessionId } = run.data;
  if (!sessionId) return null;
  return {
    id: agentMessageId(kind, attemptId),
    data: {
      ownerId,
      sessionId,
      role: "assistant",
      content,
      source: kind.mode,
      createdAt: at,
      ...buildCognitiveMemoryMetadata({
        recordType: "conversation",
        source: kind.mode,
        externalData: true,
        sourceRefs: [{ type: "conversation", id: sessionId }],
      }),
    },
  };
}

// The run, the note in the task and the message in the chat are one commit:
// all three are there or none is.
export function agentResultOperations(stores, { run, runData, taskId, task, note, message, at }) {
  return [
    { type: "set", collection: stores.collections.runs, id: run.id, data: runData, updateTime: run.updateTime },
    {
      type: "set",
      collection: stores.collections.tasks,
      id: taskId,
      data: {
        ...task.data,
        notes: [
          ...(Array.isArray(task.data.notes) ? task.data.notes : []),
          { text: note, createdAt: at },
        ].slice(-MAX_NOTES),
        updatedAt: at,
      },
      updateTime: task.updateTime,
    },
    ...(message
      ? [{ type: "set", collection: stores.collections.messages, ...message, createOnly: true }]
      : []),
  ];
}

// What an open conversation may know about its run: the state and, at the end,
// which saved message holds the answer. Null for anyone else's run or another
// conversation, checked again at every change.
function runStateFor(row, { ownerId, sessionId }) {
  const run = row?.data;
  const kind = RUN_KINDS.find(({ mode }) => mode === run?.mode);
  const agent = kind && run[kind.field];
  if (!agent || run.ownerHash !== ownerHash(ownerId) || run.sessionId !== sessionId) return null;
  const { state, attemptId, delivered } = agent;
  // `delivered`: the adapter saved a message about this end, with or without
  // an answer of the agent.
  if (state === "completed" || delivered)
    return { state, ended: true, messageId: agentMessageId(kind, attemptId) };
  return {
    state: run.status === "cancelled" ? "cancelled" : state,
    ended: mayStartAgain(kind, row),
  };
}

// Calls onState with the current state and then with each change. Returns
// the function that stops it.
export function watchAgentRun(
  { ownerId, sessionId, runId } = {},
  onState,
  onError,
  { env = process.env, documentStore } = {},
) {
  if (!ownerId || !sessionId || typeof sessionId !== "string" || !RUN_ID.test(runId || "")) {
    onState(null);
    return () => {};
  }
  const db = documentStore || createFirestoreDocumentStore({ env });
  return db.watch(
    createFirestoreTaskRunStore({ env, documentStore: db }).collection,
    runId,
    (row) => onState(runStateFor(row, { ownerId, sessionId })),
    onError,
  );
}
