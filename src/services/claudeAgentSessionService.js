import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import {
  ACCEPTANCE_CONTRACTS,
  acceptanceContractDigest,
  runAcceptanceContract,
  SERVER_CHECK_SOURCE,
  withinContractScope,
} from "./acceptanceContracts.js";
import { claudeAgentTaskIntent } from "./claudeAgentIntent.js";
import { buildCognitiveMemoryMetadata } from "./cognitiveMemoryRecord.js";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import {
  createFirestoreMcpOAuthStore,
  isFirestoreWriteConflict,
} from "./firestoreMcpOAuthStore.js";
import { createFirestoreMemoryStore } from "./firestoreMemoryStore.js";
import { createFirestoreTaskRunStore } from "./firestoreTaskRunStore.js";
import { createFirestoreTaskStore, listAllOwnerDocuments } from "./firestoreTaskStore.js";
import {
  getCommitStatuses,
  getConfiguredRepository,
  getPullRequestDetails,
  listPullRequestCommits,
  listPullRequestReviews,
} from "./githubService.js";
import {
  isClaudeClientId,
  MCP_AGENT_RESULT_SCOPE,
  MCP_READ_SCOPE,
} from "./mcpOAuthService.js";
import { executeAuditedWriteAction, isAuditSafetyError } from "./permissionService.js";
import { ASSISTANT_RELAY_TASK_TYPE, boundedNotes } from "./taskManagementService.js";
import { AGENT_SIGNAL_MODE, AGENT_SLOT_MODE, newTaskRunDocument, ownerHash } from "./taskRunService.js";

// Hands one existing NovariumAI task to a real Claude Code cloud session on
// the owner's own claude.ai plan (no Anthropic Messages API call, no model
// route). The session is started through the documented fire endpoint of one
// saved routine; the session itself returns the result over NovariumAI MCP.
// https://platform.claude.com/docs/en/api/claude-code/routines-fire
//
// The durable lock is the run document itself: its id is derived from owner
// and task, so two servers can only ever write the same document, and only one
// of them wins the create/compare-and-set before the start request is sent.
export const CLAUDE_AGENT_CAPABILITY = "code.claude-agent-task";
export const CLAUDE_AGENT_ACTION = "claude.agent.assignment";
export const CLAUDE_AGENT_RUN_MODE = "claude-agent";

const SOURCE = "claude-agent";
const FIRE_ORIGIN = "https://api.anthropic.com";
const API_VERSION = "2023-06-01";
const BETA = "experimental-cc-routine-2026-04-01";
const MAX_ATTEMPTS = 3;
const MAX_CHECKPOINTS = 100;
// How long a session waits for the start answer to be saved before its own
// report of the session number is accepted.
const START_ANSWER_MS = 60_000;
const MAX_RESULT_LENGTH = 1_500;
const ROUTINE_ID = /^trig_[A-Za-z0-9]{8,80}$/u;
const TOKEN = /^sk-ant-oat01-[A-Za-z0-9_-]{16,400}$/u;
const TASK_ID = /^task-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const RUN_ID = /^run-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const TICKET = /^[a-f0-9]{64}$/u;
const SESSION_ID = /^(?:session|cse)_([A-Za-z0-9]{8,80})$/u;
const SECRET_PATTERN =
  /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AIza[\w-]{20,}|ya29\.[\w-]{20,})|(?:password|парола|api[\s_-]*key|secret|токен|token)\s*[:=]\s*\S+)/iu;
export class ClaudeAgentError extends Error {
  constructor(message, status = 502, code = "CLAUDE_AGENT_ERROR") {
    super(message);
    this.name = "ClaudeAgentError";
    this.status = status;
    this.code = code;
  }
}

function requireOwner(role, ownerId) {
  if (role !== "owner" || typeof ownerId !== "string" || !ownerId.trim()) {
    throw new ClaudeAgentError(
      "Връзката към Claude агента е през личния акаунт на собственика и е достъпна само за него.",
      403,
      "CLAUDE_AGENT_OWNER_REQUIRED",
    );
  }
}

function configuration(env) {
  const routineId = String(env.CLAUDE_AGENT_ROUTINE_ID || "").trim();
  const token = String(env.CLAUDE_AGENT_ROUTINE_TOKEN || "").trim();
  // One switch for both ways: without the right to return a result no session
  // is started, and turning it off also stops results from being accepted.
  // Only the name of the setting is said, never its value or a part of it.
  const wrong = [
    [ROUTINE_ID.test(routineId), "номерът на задачата (CLAUDE_AGENT_ROUTINE_ID)"],
    [TOKEN.test(token), "разрешението за старт (CLAUDE_AGENT_ROUTINE_TOKEN)"],
    [env.MCP_CLAUDE_AGENT_RESULT_ENABLED === "true", "приемането на резултат (MCP_CLAUDE_AGENT_RESULT_ENABLED)"],
  ]
    .filter(([right]) => !right)
    .map(([, name]) => name);
  if (wrong.length) {
    throw new ClaudeAgentError(
      `Claude не е пускан. В настройките на сървъра липсва или не е в правилния вид: ${wrong.join(", ")}. Поправи го в Google Cloud и възложи задачата пак.`,
      503,
      "CLAUDE_AGENT_NOT_CONFIGURED",
    );
  }
  return { routineId, token };
}

// What is missing, in words that are safe to show, or "" when all is set.
export function claudeAgentConfigurationProblem(env = process.env) {
  try {
    configuration(env);
    return "";
  } catch (error) {
    return error.message;
  }
}

export function isClaudeAgentConfigured(env = process.env) {
  return !claudeAgentConfigurationProblem(env);
}

function canonicalSession(value) {
  const match = SESSION_ID.exec(typeof value === "string" ? value.trim() : "");
  return match ? `session_${match[1]}` : "";
}

// The one-time grant for one start of one task. It is derived, never stored,
// and dies with the attempt: a stopped, refused or newer attempt rejects it.
// Together with the owner's connector it correlates a result with a start; it
// is not a cryptographic proof of who wrote the text.
function ticketFor(token, ownerId, taskId, { runId, attemptId }) {
  return createHmac("sha256", token)
    .update(["claude-agent-result-v2", ownerId, runId, taskId, attemptId].join("\0"))
    .digest("hex");
}

function sameTicket(left, right) {
  return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

function runIdFor(ownerId, taskId) {
  const hex = createHash("sha256")
    .update(["claude-agent-run-v1", ownerId, taskId].join("\0"))
    .digest("hex");
  return `run-${[hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join("-")}`;
}

function sessionUrl(sessionId) {
  return `https://claude.ai/code/${sessionId}`;
}

// The existing task, run, conversation and grant collections in one database,
// so that one commit can cover all of them.
function openStores(env, documentStore) {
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
        throw new ClaudeAgentError(
          "Задачата не е намерена. Не създавам нова.",
          404,
          "CLAUDE_AGENT_TASK_NOT_FOUND",
        );
      }
      return row;
    },
    async run(ownerId, taskId, runId = runIdFor(ownerId, taskId)) {
      const row = await read(collections.runs, runId);
      if (!row) return null;
      if (
        row.data?.ownerHash !== ownerHash(ownerId) ||
        row.data.mode !== CLAUDE_AGENT_RUN_MODE ||
        row.data.claudeAgent?.taskId !== taskId
      ) {
        throw new ClaudeAgentError(
          "Изпълнението не съответства на задачата.",
          409,
          "CLAUDE_AGENT_RUN_MISMATCH",
        );
      }
      return row;
    },
    runById: (runId) => read(collections.runs, runId),
    // One record per owner: who holds the single agent turn and what is
    // approved. Every start rewrites it, so two servers cannot both commit.
    async slot(ownerId) {
      const hash = ownerHash(ownerId);
      const id = `claude-agent-slot-${hash.slice(0, 32)}`;
      const row = await read(collections.runs, id);
      let holders = row?.data.holders;
      if (!row) {
        // Starts made before this record existed: read every run of the owner
        // once, page by page, so that none that is still working is missed.
        holders = (await listAllOwnerDocuments(db, collections.runs, hash))
          .filter(({ data }) => data.mode === CLAUDE_AGENT_RUN_MODE && holdsTurn({ data }))
          .map(({ id: runId, data }) => ({ runId, taskId: data.claudeAgent.taskId }));
      }
      const queue = row?.data.queue || [];
      // Approved runs that were started and still await acceptance.
      const watch = row?.data.watch || [];
      return {
        holders,
        queue,
        watch,
        write: (changes) => ({
          type: "set",
          collection: collections.runs,
          id,
          data: { serviceOwnerHash: hash, mode: AGENT_SLOT_MODE, turn: randomUUID(), holders, queue, watch, ...changes },
          ...(row ? { updateTime: row.updateTime } : { createOnly: true }),
        }),
      };
    },
    watchRun: (runId, onRow, onError) => db.watch(collections.runs, runId, onRow, onError),
    grant: (grantId) => read(collections.grants, grantId),
    ownerGrants: (ownerId) =>
      db.queryEqual(collections.grants, "memoryOwnerId", ownerId, 1_000, {
        includeMetadata: true,
      }),
  };
}

function withCheckpoint(data, { at, status, message, source, agent, ...changes }) {
  return {
    ...data,
    ...changes,
    status,
    claudeAgent: { ...data.claudeAgent, ...agent },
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

// Answers after which a session may exist. A reached limit is one of them:
// nothing documents that it is always answered before a session is made.
const UNCLEAR_STARTS = new Set(["CLAUDE_AGENT_START_UNCERTAIN", "CLAUDE_AGENT_LIMIT"]);

// Only a definite refusal by Claude or the owner's own stop frees the task.
// An unknown start stays locked however much time passes. An approved task
// has not been started at all.
function mayStartAgain(row) {
  const { data } = row;
  return !holdsTurn(row) && (data.status === "cancelled" || ["refused", "approved"].includes(data.claudeAgent.state));
}

function receiptFor(row, extra = {}) {
  const { taskId, state, agentSessionId, result } = row.data.claudeAgent;
  return Object.freeze({
    taskId,
    taskTitle: row.data.steps[0].title,
    runId: row.id,
    state,
    ...(agentSessionId
      ? { agentSessionId, agentSessionUrl: sessionUrl(agentSessionId) }
      : {}),
    ...(result ? { result } : {}),
    ...extra,
  });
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

async function fire({ routineId, token }, text, fetchImpl) {
  const uncertain = (status) =>
    new ClaudeAgentError(
      "Не е сигурно дали Claude сесията е започнала. Не пускам втора. Ако няма резултат, провери и спри сесията в https://claude.ai/code , после напиши „Потвърждавам, че сесията по задача task-… за Claude агента е спряна“.",
      status,
      "CLAUDE_AGENT_START_UNCERTAIN",
    );
  let response;
  try {
    response = await fetchImpl(
      `${FIRE_ORIGIN}/v1/claude_code/routines/${routineId}/fire`,
      {
        method: "POST",
        redirect: "error",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "anthropic-version": API_VERSION,
          "anthropic-beta": BETA,
        },
        body: JSON.stringify({ text }),
        signal: AbortSignal.timeout(30_000),
      },
    );
  } catch (error) {
    throw uncertain(error?.name === "TimeoutError" ? 504 : 503);
  }
  if (!response.ok) {
    if (response.status >= 500 || response.status === 408)
      throw uncertain(response.status);
    const [message, code] =
      {
        400: ["Claude не прие заявката и не започна работа. Провери в https://claude.ai/code/routines дали записаната задача е включена, после възложи пак.", "CLAUDE_AGENT_REJECTED"],
        401: ["Claude не започна работа: разрешението за старт е невалидно или сменено. Направи нов токен в https://claude.ai/code/routines , сложи го в Secret Manager и възложи пак.", "CLAUDE_AGENT_AUTH_FAILED"],
        403: ["Claude не започна работа: акаунтът няма право да пуска агент. Провери плана и достъпа в https://claude.ai/code , после възложи пак.", "CLAUDE_AGENT_FORBIDDEN"],
        404: ["Claude не започна работа: записаната задача за старт не съществува. Провери я в https://claude.ai/code/routines и поправи номера ѝ в настройките на сървъра.", "CLAUDE_AGENT_ROUTINE_NOT_FOUND"],
        429: ["Claude отговори, че лимитът за стартове или употреба е достигнат. Не е сигурно дали сесия е започнала, затова не пускам втора. Провери в https://claude.ai/code ; ако няма сесия, напиши „Потвърждавам, че сесията по задача task-… за Claude агента е спряна“ и възложи пак, когато лимитът се поднови.", "CLAUDE_AGENT_LIMIT"],
      }[response.status] || ["Claude отказа старта и не започна работа. Провери записаната задача в https://claude.ai/code/routines , после възложи пак.", "CLAUDE_AGENT_REJECTED"];
    throw new ClaudeAgentError(message, response.status, code);
  }
  const payload = await response.json().catch(() => null);
  const sessionId = canonicalSession(payload?.claude_code_session_id);
  if (payload?.type !== "routine_fire" || !sessionId) throw uncertain(502);
  return sessionId;
}

const RESULT_SCOPES = [MCP_READ_SCOPE, MCP_AGENT_RESULT_SCOPE];

function mayReturnResult(grant, ownerId, now) {
  return Boolean(
    grant &&
      !grant.revokedAt &&
      !grant.deleted &&
      Date.parse(grant.expiresAt) > now() &&
      grant.role === "owner" &&
      grant.memoryOwnerId === ownerId &&
      isClaudeClientId(grant.clientId) &&
      RESULT_SCOPES.every((scope) => grant.scopes?.includes(scope)),
  );
}

function verifyGrant(stores, row) {
  return {
    type: "verify",
    collection: stores.collections.grants,
    id: row.id,
    updateTime: row.updateTime,
  };
}

// The task, its text and the connection that will carry the result, as they
// are right now. The versions read here are re-checked when the start is saved.
async function readyToStart(stores, { ownerId, taskId, now }) {
  const task = await stores.task(ownerId, taskId);
  if (["completed", "cancelled"].includes(task.data.status)) {
    throw new ClaudeAgentError(
      "Задачата вече е приключена.",
      409,
      "CLAUDE_AGENT_TASK_CLOSED",
    );
  }
  // Checked on the very read whose version the start verifies.
  if (task.data.status === "blocked") {
    throw new ClaudeAgentError(
      "Задачата е блокирана. Първо отстрани пречката.",
      409,
      "CLAUDE_AGENT_TASK_BLOCKED",
    );
  }
  const assignment = assignmentFor(task.data);
  if (SECRET_PATTERN.test(assignment)) {
    throw new ClaudeAgentError(
      "Задачата прилича на съдържание с тайна или ключ. Не я изпращам.",
      400,
      "CLAUDE_AGENT_SECRET_BLOCKED",
    );
  }
  const grant = (await stores.ownerGrants(ownerId)).find(({ data }) =>
    mayReturnResult(data, ownerId, now),
  );
  if (!grant) {
    throw new ClaudeAgentError(
      "Не пускам Claude: връзката му няма активно право да върне резултат. Свържи пак конектора NOVARIUMAI в Claude.",
      409,
      "CLAUDE_AGENT_RETURN_NOT_CONNECTED",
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
      verifyGrant(stores, grant),
    ],
  };
}

// From the moment a start may have reached Claude, only Claude ends the turn
// (a result or a definite refusal) or the owner's separate confirmation that
// the session is stopped. A local stop alone does not: the session may work on.
// A reservation that was stopped before it was sent holds nothing.
function holdsTurn({ data }) {
  const agent = data.claudeAgent;
  if (!agent || agent.released) return false;
  if (["sending", "uncertain", "started"].includes(agent.state)) return true;
  return agent.state === "reserved" && data.status !== "cancelled";
}

async function activeHolders(stores, slot) {
  const rows = await Promise.all(slot.holders.map(({ runId }) => stores.runById(runId)));
  return slot.holders.filter((_, index) => rows[index] && holdsTurn(rows[index]));
}

// Accepted far enough for work that builds on it: reviewed text with no code,
// or code tried on the live site.
const SATISFYING_STAGES = new Set(["reviewed", "live"]);

// The verify operations of the accepted dependencies, or null when one waits.
async function dependencyChecks(stores, ownerId, dependsOn = []) {
  const checks = [];
  for (const id of dependsOn) {
    const task = await ownTask(stores, ownerId, id);
    const run = task && (await stores.run(ownerId, id));
    const agent = run?.data.claudeAgent;
    const accepted = agent?.acceptance;
    // The acceptance must be for the task as it is now, under the same approval.
    if (
      task?.data.status !== "completed" ||
      !SATISFYING_STAGES.has(accepted?.stage) ||
      accepted.taskHash !== assignmentHashFor(task.data) ||
      (accepted.approvalHash && accepted.approvalHash !== agent.approvalHash) ||
      resultIsStale(agent, task.data)
    )
      return null;
    checks.push(
      { type: "verify", collection: stores.collections.tasks, id, updateTime: task.updateTime },
      { type: "verify", collection: stores.collections.runs, id: run.id, updateTime: run.updateTime },
    );
  }
  return checks;
}

async function ownTask(stores, ownerId, taskId) {
  try {
    return await stores.task(ownerId, taskId);
  } catch (error) {
    if (error.code === "CLAUDE_AGENT_TASK_NOT_FOUND") return null;
    throw error;
  }
}

// What the owner approved: the text that will be sent, what it waits for and,
// when one was named, the exact definition of the live check that accepts it.
function approvalHashFor(task, dependsOn, plan) {
  return createHash("sha256")
    .update(JSON.stringify([assignmentFor(task), dependsOn, ...(plan ? [acceptanceContractDigest(plan.id)] : [])]))
    .digest("hex");
}

// The exact text a start sends, so a result is never taken for another one.
function assignmentHashFor(task) {
  return createHash("sha256").update(assignmentFor(task)).digest("hex");
}

// True when the task is no longer what was sent or approved for this run.
function resultIsStale(agent, task) {
  return Boolean(
    (agent.assignmentHash && agent.assignmentHash !== assignmentHashFor(task)) ||
      (agent.approvalHash && agent.approvalHash !== approvalHashFor(task, agent.dependsOn, agent.plan)),
  );
}

function newRun({ ownerId, taskId, sessionId, runId, task, at }) {
  return newTaskRunDocument(
    {
      ownerId,
      sessionId,
      projectId: task.data.projectId || "",
      title: task.data.title,
      mode: CLAUDE_AGENT_RUN_MODE,
      steps: [{ stepKey: taskId, title: task.data.title }],
    },
    { now: () => at, createId: () => runId.slice("run-".length) },
  );
}

function isApprovedWaiting(data) {
  return data.claudeAgent.state === "approved" && ["queued", "running"].includes(data.status);
}

// Nothing more will ever be reconciled for such a run.
async function isFinished(stores, ownerId, { runId, taskId }) {
  const row = await stores.runById(runId);
  const agent = row?.data.claudeAgent;
  if (!agent) return true;
  if (agent.state !== "completed") return !holdsTurn(row);
  if (SATISFYING_STAGES.has(agent.acceptance?.stage)) return true;
  const task = await ownTask(stores, ownerId, taskId);
  return !task || ["completed", "cancelled"].includes(task.data.status);
}

// The watch list with this run in it, or null when it is full of tasks that
// still await acceptance. Only finished ones ever leave it.
async function watchedWith(stores, ownerId, slot, runId, taskId) {
  let list = slot.watch.filter((item) => item.runId !== runId);
  if (list.length >= MAX_WATCH) {
    const finished = await Promise.all(list.map((item) => isFinished(stores, ownerId, item)));
    list = list.filter((_, index) => !finished[index]);
  }
  return list.length >= MAX_WATCH ? null : [...list, { runId, taskId }];
}

const watchFull = () =>
  new ClaudeAgentError(
    `${MAX_WATCH} пуснати задачи чакат приемане. Не пускам следваща, докато не приемеш или не приключиш някоя.`,
    409,
    "CLAUDE_AGENT_WATCH_FULL",
  );

function reservedRun({ current, ownerId, taskId, sessionId, runId, task, now }) {
  const at = new Date(now()).toISOString();
  const attemptId = randomUUID();
  // The approval this start honours stays with the run: its result is later
  // reconciled only while the task is still the approved one.
  const approval = current && isApprovedWaiting(current.data)
    ? {
        approvalHash: current.data.claudeAgent.approvalHash,
        dependsOn: current.data.claudeAgent.dependsOn,
        ...(current.data.claudeAgent.plan ? { plan: current.data.claudeAgent.plan } : {}),
      }
    : {};
  const agent = {
    taskId, attemptId, state: "reserved", reservedAt: at,
    assignmentHash: assignmentHashFor(task.data), ...approval,
  };
  const base = current?.data || newRun({ ownerId, taskId, sessionId, runId, task, at });
  const data = withCheckpoint(
    {
      ...base,
      title: `Claude агент: ${task.data.title}`.slice(0, 240),
      steps: [{ ...base.steps[0], title: task.data.title }],
      claudeAgent: {},
    },
    {
      at,
      status: "running",
      message: "Задачата е запазена за един старт на Claude агент.",
      source: "orchestrator",
      agent,
      sessionId: sessionId || base.sessionId || "",
      nextAction: "Чакам резултата от Claude сесията.",
    },
  );
  return { data, attemptId };
}

async function reserve(stores, { ownerId, taskId, sessionId, runId, now }) {
  for (let attempt = 1; ; attempt += 1) {
    const slot = await stores.slot(ownerId);
    const current = await stores.run(ownerId, taskId);
    if (current && !mayStartAgain(current)) return { row: current, won: false };
    const busy = (await activeHolders(stores, slot)).filter((holder) => holder.runId !== runId);
    if (busy.length) {
      if ((await stores.runById(busy[0].runId))?.data.claudeAgent.state === "sending") {
        throw new ClaudeAgentError(
          `Не пускам втора сесия: задача ${busy[0].taskId} още се изпраща. ${SEND_IN_FLIGHT}`,
          409,
          "CLAUDE_AGENT_BUSY",
        );
      }
      throw new ClaudeAgentError(
        `Claude още работи по задача ${busy[0].taskId}. Не пускам втора сесия. Изчакай резултата или спри сесията в https://claude.ai/code и напиши „Потвърждавам, че сесията по задача ${busy[0].taskId} за Claude агента е спряна“.`,
        409,
        "CLAUDE_AGENT_BUSY",
      );
    }
    const approved = current?.data.claudeAgent.state === "approved" && current.data.status !== "cancelled";
    const dependencies = approved
      ? await dependencyChecks(stores, ownerId, current.data.claudeAgent.dependsOn)
      : [];
    if (!dependencies) {
      throw new ClaudeAgentError(
        "Задачата е одобрена да чака други задачи, които още не са приети. Не я пускам.",
        409,
        "CLAUDE_AGENT_DEPENDENCY_WAITING",
      );
    }
    if (approved && !["queued", "running"].includes(current.data.status)) {
      throw new ClaudeAgentError(
        "Одобрената задача е на пауза. Не я пускам, докато не я продължиш или не я одобриш пак.",
        409,
        "CLAUDE_AGENT_PAUSED",
      );
    }
    const { task, assignment, checks } = await readyToStart(stores, {
      ownerId,
      taskId,
      now,
    });
    // Compared with the very read whose version the commit verifies.
    if (approved && current.data.claudeAgent.approvalHash !== approvalHashFor(task.data, current.data.claudeAgent.dependsOn, current.data.claudeAgent.plan)) {
      throw new ClaudeAgentError(
        "Задачата е променена след одобрението. Одобри я пак, преди да я пуснеш.",
        409,
        "CLAUDE_AGENT_APPROVAL_CHANGED",
      );
    }
    const watch = approved ? await watchedWith(stores, ownerId, slot, runId, taskId) : slot.watch;
    if (!watch) throw watchFull();
    const { data, attemptId } = reservedRun({ current, ownerId, taskId, sessionId, runId, task, now });
    try {
      await stores.commit([
        ...checks,
        ...dependencies,
        slot.write({
          holders: [{ runId, taskId }],
          queue: slot.queue.filter((item) => item.runId !== runId),
          watch,
        }),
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
      if (saved?.data.claudeAgent.attemptId === attemptId)
        return { row: saved, assignment, won: true };
      if (!isFirestoreWriteConflict(error) || attempt >= MAX_ATTEMPTS) {
        throw new ClaudeAgentError(
          "Стартът не можа да бъде запазен. Claude не е пускан.",
          503,
          "CLAUDE_AGENT_RESERVATION_FAILED",
        );
      }
    }
  }
}

// Saves what is known about the start. Returns the saved run, or null when it
// could not be saved or the attempt is no longer the current one.
async function recordStart(stores, { ownerId, taskId, attemptId, now }, change) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    try {
      const row = await stores.run(ownerId, taskId);
      const agent = row?.data.claudeAgent;
      if (agent?.attemptId !== attemptId || agent.released) return null;
      // Already saved by an earlier try, or the session was faster.
      if (!["reserved", "sending"].includes(agent.state)) return row;
      const data = withCheckpoint(row.data, {
        at: new Date(now()).toISOString(),
        ...change,
        // A stop or pause stays; what Claude answered is still kept.
        ...(["cancelled", "paused"].includes(row.data.status) ? { status: row.data.status } : {}),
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

// The durable fence before the request leaves: "sending" is saved only over a
// reservation that nobody stopped or paused. From then on the turn is held even
// if this server dies or the answer never comes.
async function markSending(stores, { ownerId, taskId, attemptId, now }) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const row = await stores.run(ownerId, taskId).catch(() => null);
    const agent = row?.data.claudeAgent;
    // Another attempt, or the owner has already confirmed there is no session.
    if (agent?.attemptId !== attemptId || agent.released) return false;
    const stopped = ["cancelled", "paused"].includes(row.data.status);
    // Our own write whose answer was lost: send only if nobody stopped it since.
    if (agent.state === "sending" && !stopped) return true;
    if (!["reserved", "sending"].includes(agent.state)) return false;
    const next = stopped ? { state: "refused" } : { state: "sending", sentAt: new Date(now()).toISOString() };
    try {
      await stores.commit([{ type: "set", collection: stores.collections.runs, id: row.id, updateTime: row.updateTime,
        data: { ...row.data, claudeAgent: { ...agent, ...next } } }]);
      return !stopped;
    } catch {
      // Read again: a stop, a pause or our own saved write.
    }
  }
  return false;
}

// The one start request for a reservation this call has won.
async function startSession(stores, config, { ownerId, taskId, row, assignment, fetchImpl, now }) {
  const runId = row.id;
  const { attemptId } = row.data.claudeAgent;
  const own = { ownerId, taskId, attemptId, now };
  const ticket = ticketFor(config.token, ownerId, taskId, { runId, attemptId });
  if (!(await markSending(stores, own))) {
    throw new ClaudeAgentError(
      "Изпълнението беше спряно или стартът не можа да се запази преди изпращането. Claude не е пускан.",
      409,
      "CLAUDE_AGENT_STOPPED_BEFORE_START",
    );
  }
  let agentSessionId;
  try {
    agentSessionId = await fire(
      config,
      [`taskId: ${taskId}`, `runId: ${runId}`, `ticket: ${ticket}`, "", assignment].join("\n"),
      fetchImpl,
    );
  } catch (error) {
    const uncertain = UNCLEAR_STARTS.has(error.code);
    // Its result may still come: the open conversation waits for it.
    if (uncertain) error.runId = runId;
    await recordStart(stores, own, {
      status: uncertain ? "running" : "failed",
      message: error.message,
      source: "orchestrator",
      agent: { state: uncertain ? "uncertain" : "refused" },
    });
    throw error;
  }
  const saved = await recordStart(stores, own, {
    status: "running",
    message: `Claude Code започна работа: ${agentSessionId}`,
    source: SOURCE,
    agent: { state: "started", agentSessionId, sessionSource: "start-answer" },
  });
  // The session exists either way, so the person always gets its number.
  return saved
    ? receiptFor(saved)
    : receiptFor(row, {
        state: "started",
        agentSessionId,
        agentSessionUrl: sessionUrl(agentSessionId),
        notSaved: true,
      });
}

// --- The approved queue -------------------------------------------------
// Nothing here runs on a timer. It moves only on a real event: the owner's
// approval, acceptance or „продължи“ in the chat, or the result a Claude
// session sends through the connector. Each event starts at most one session,
// and only of a task the owner approved, unchanged since then, after every
// task it depends on was accepted.

// Refusals that concern one task only: the queue notes it and looks at the
// next one. Every other refusal (rights, quota, unknown) stops the whole pass.
const TASK_LOCAL_REFUSALS = new Map([
  ["CLAUDE_AGENT_TASK_BLOCKED", "closed"],
  ["CLAUDE_AGENT_TASK_CLOSED", "closed"],
  ["CLAUDE_AGENT_SECRET_BLOCKED", "secret"],
]);
const MAX_DEPENDENCIES = 5;
const MAX_QUEUE = 20;
const MAX_WATCH = 20;

const refusal = (message, code, status = 409) => new ClaudeAgentError(message, status, code);

// Claude offers no way to read the remaining quota or whether paid usage
// credits are on (the fire answer carries neither), and with credits on a run
// goes on at a price. So nothing starts by itself: only the owner's own
// „Продължи“ or „Възложи“ sends a start.
const NO_QUOTA_GATE =
  "Автоматичният старт е спрян: Claude не дава начин да се провери квотата и дали платеното доплащане е изключено. Напиши „Продължи одобрените задачи за Claude агента“, за да пуснеш следващата сам.";
async function noQuotaGate() {
  return { allowed: false, reason: NO_QUOTA_GATE };
}

async function note(stores, row, nextAction, now) {
  await stores
    .commit([{ type: "set", collection: stores.collections.runs, id: row.id, updateTime: row.updateTime,
      data: { ...row.data, nextAction, updatedAt: new Date(now()).toISOString() } }])
    .catch(() => {});
}

// --- Reconciliation -----------------------------------------------------
// On an authenticated event (a returned result or an owner command) the server
// reads GitHub itself for each approved, started, unaccepted task and saves what
// it observed. The agent's text only names what to look up; it proves nothing.
// Merged, green and published never mean live: a dependent task is released
// only by independent review and live evidence bound to that exact task, head
// and merge commit.

// The one pull request of this repository and the commits the result names.
function receiptLink(result) {
  const repository = getConfiguredRepository().replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const pulls = new Set(
    [...result.matchAll(new RegExp(`github\\.com/${repository}/pull/(\\d{1,6})(?!\\d)`, "giu"))].map((match) => Number(match[1])),
  );
  const shas = (result.match(/(?<![a-f0-9])[a-f0-9]{40}(?![a-f0-9])/giu) || []).map((sha) => sha.toLowerCase());
  return pulls.size === 1 && shas.length ? { pull: [...pulls][0], shas } : null;
}

// One spelling for one identity: a bot is the same with or without „[bot]“.
const canonicalIdentity = (value) =>
  String(value ?? "").normalize("NFKC").trim().toLowerCase().replace(/^app\//u, "").replace(/\[bot\]$/u, "");

// A live proof counts only when it names every identity of what was observed
// (repository, owner, task, run, pull request, head, merge commit and approved
// version) exactly, comes from the server's own check, and its verifier is
// neither the reviewer nor an executor. A value missing on either side refuses.
export function liveProven(evidence, expected, review) {
  const known = (value) => (typeof value === "string" && value !== "") || Number.isInteger(value);
  const who = canonicalIdentity(evidence?.live?.reviewer);
  return Boolean(
    evidence &&
      Object.entries(expected).every(([key, value]) => known(value) && evidence[key] === value) &&
      evidence.live?.verdict === "passed" &&
      evidence.live.source === SERVER_CHECK_SOURCE &&
      review?.reviewer &&
      who !== "" &&
      ![canonicalIdentity(review.reviewer), canonicalIdentity(review.reviewerId)].includes(who) &&
      !/copilot|claude/u.test(who),
  );
}

const CHECK_FAILURES = {
  "unknown-plan": "Планът за приемане вече не е в кода. Одобри задачата отново.",
  scope: "PR-ът променя файлове извън обхвата на проверката. Потвърди живата проба.",
  commit: "Сайтът не отговаря с точния слят commit. Проверката не е приета.",
  contract: "Проверката на живо не мина.",
  unreadable: "Проверката на живо не можа да прочете сайта.",
};

// The server's own evidence: the approved contract, run now against the live
// commit. Returns { proof } or { reason }.
async function serverLiveProof({ plan, pull, expected, fetchImpl }) {
  if (!withinContractScope(plan.id, pull.files, pull.changedFiles)) return { reason: "scope" };
  const checked = await runAcceptanceContract(plan.id, { commitSha: expected.mergeSha, fetchImpl });
  if (!checked.passed) return { reason: checked.reason };
  return {
    proof: {
      ...expected,
      live: { verdict: "passed", source: SERVER_CHECK_SOURCE, reviewer: `novarium-acceptance-check:${plan.id}` },
    },
    result: checked.result,
  };
}

// Reviewer identities the owner approved, as GitHub's API names them. One of
// them counts only when its numeric id is also configured.
export const TRUSTED_REVIEWERS = Object.freeze({
  175728472: Object.freeze({ login: "copilot-pull-request-reviewer[bot]", type: "Bot" }),
});

// Files that tell the reviewer how to judge or build the place it judges in.
// Copilot reads them from the branch under review, so a pull request that
// changes them could instruct its own reviewer.
// https://docs.github.com/en/copilot/how-tos/use-copilot-agents/use-code-review
const REVIEWER_INSTRUCTIONS =
  /^(?:\.github\/|\.claude\/|\.agents\/|\.copilot\/)|(?:^|\/)(?:AGENTS|CLAUDE|GEMINI|REVIEW|SKILL)\.md$|\.instructions\.md$|^docs\/(?:MANIFESTO|CONTEXT)\.md$/iu;
const EXECUTOR = /copilot/iu;

// A formal approval of exactly this head by the approved reviewer. It does not
// count when that account wrote any of the work, when the repository's owner
// (whom the Claude agent writes as) is the account, or when the pull request
// changes the reviewer's instructions. Its latest decision counts; comments
// are not decisions, and a dismissed one leaves no approval.
async function trustedReview(pull, { env, readReviews, readCommits }) {
  const reviewerId = Number(env.CLAUDE_AGENT_REVIEWER_GITHUB_ID || 0);
  if (!reviewerId) return undefined;
  const reviewer = TRUSTED_REVIEWERS[reviewerId];
  if (!reviewer || !pull.authorId || !pull.baseOwnerId || [pull.authorId, pull.baseOwnerId].includes(reviewerId)) return null;
  // Every changed path must be in hand, or nothing can be said about them.
  if (!Array.isArray(pull.files) || pull.files.length !== pull.changedFiles) return null;
  if (pull.files.some(({ path, previousPath }) => [path, previousPath].some((name) => name && REVIEWER_INSTRUCTIONS.test(name)))) {
    return null;
  }
  const wrote = (commit) =>
    [commit.author?.login, commit.committer?.login].some((login) => EXECUTOR.test(login || "")) ||
    /co-authored-by:[^\n]*copilot/iu.test(commit.commit?.message || "");
  if (EXECUTOR.test(pull.authorLogin || "") || (await readCommits(pull.number)).some(wrote)) return null;
  const latest = (await readReviews(pull.number))
    .filter(({ user, state }) => user?.id === reviewerId && state !== "COMMENTED" && state !== "PENDING")
    .at(-1);
  return latest?.state === "APPROVED" && latest.commit_id === pull.headShaFull &&
    latest.user.type === reviewer.type && latest.user.login === reviewer.login
    ? { reviewerId, reviewer: reviewer.login, reviewId: latest.id }
    : null;
}

async function observe({ run, task, readPullRequest, readStatuses, readReviews, readCommits, env }) {
  const agent = run.data.claudeAgent;
  const waiting = (blocker, extra = {}) => ({ stage: "waiting", ...extra, blocker });
  if (resultIsStale(agent, task.data)) {
    return waiting("Задачата е променена след одобрението. Резултатът е за старото задание и не се приема.");
  }
  const accepted = agent.acceptance?.pull ? agent.acceptance : null;
  const link = accepted ? { pull: accepted.pull, shas: [accepted.headSha] } : receiptLink(agent.result);
  if (!link) {
    return waiting("Резултатът не назовава точно един PR на хранилището и неговия head SHA. Приеми го ръчно.");
  }
  const pull = await readPullRequest(link.pull);
  if (!link.shas.includes(pull.headShaFull)) {
    return waiting(`Head на PR #${link.pull} вече не е този от резултата. Приеми новия head ръчно.`, { pull: link.pull });
  }
  // The version of the task these facts were observed against.
  const seen = { pull: link.pull, headSha: pull.headShaFull, taskHash: assignmentHashFor(task.data) };
  if (!requiredChecksGreen(pull.checks)) return waiting(`Задължителните CI проверки на PR #${link.pull} не са всички успешни.`, seen);
  if (!pull.merged || pull.base !== "main") return waiting(`PR #${link.pull} още не е слят в main.`, seen);
  const published = await isPublished(pull.mergeSha, readStatuses);
  const review = await trustedReview({ ...pull, number: link.pull }, { env, readReviews, readCommits });
  const missing = {
    undefined: "Няма независима проверка на прегледа и на работата на живо за точно тази задача. Потвърди живата проба.",
    null: "Няма одобрен преглед от доверения проверяващ за точно този head. Няма и доверен източник за проба на живо.",
  }[review] || "Прегледът е от доверения проверяващ. Няма доверен източник за проба на живо. Потвърди живата проба.";
  return {
    stage: published ? "published" : "merged",
    ...seen,
    mergeSha: pull.mergeSha || null,
    ...(review === undefined ? {} : { review }),
    blocker: published ? missing : "Пускането на слетия commit още не е потвърдено от пробата на сайта.",
    files: pull.files,
    changedFiles: pull.changedFiles,
  };
}

async function reconcileRun(stores, context, { runId, taskId }) {
  const {
    ownerId, now, env, readPullRequest, readStatuses,
    readReviews = (number) => listPullRequestReviews(number),
    readCommits = (number) => listPullRequestCommits(number),
    fetchImpl,
  } = context;
  const run = await stores.run(ownerId, taskId, runId);
  const agent = run?.data.claudeAgent;
  // Only a returned result of an approved start; an unknown run proves nothing.
  if (agent?.state !== "completed" || !agent.approvalHash || SATISFYING_STAGES.has(agent.acceptance?.stage)) return null;
  const task = await ownTask(stores, ownerId, taskId);
  if (!task || ["completed", "cancelled", "blocked"].includes(task.data.status)) return null;
  const { files, changedFiles, ...observation } =
    await observe({ run, task, readPullRequest, readStatuses, readReviews, readCommits, env });
  let acceptance;
  // Both halves: the trusted review read from GitHub, and the approved live
  // check run by the server itself.
  if (observation.stage === "published" && observation.review) {
    if (!agent.plan) {
      observation.blocker = "Одобрението няма план за приемане на живо. Потвърди живата проба.";
    } else {
      const expected = {
        repository: getConfiguredRepository(), ownerId, taskId, runId, pull: observation.pull,
        headSha: observation.headSha, mergeSha: observation.mergeSha, approvalHash: agent.approvalHash,
      };
      const checked = await serverLiveProof({ plan: agent.plan, pull: { files, changedFiles }, expected, fetchImpl });
      if (liveProven(checked.proof, expected, observation.review)) {
        acceptance = {
          stage: "live", by: SERVER_CHECK_SOURCE, at: new Date(now()).toISOString(),
          pull: observation.pull, headSha: observation.headSha, mergeSha: observation.mergeSha,
          taskHash: observation.taskHash, approvalHash: agent.approvalHash,
          reviewer: observation.review.reviewer, reviewId: observation.review.reviewId,
          liveReviewer: checked.proof.live.reviewer,
          check: { plan: agent.plan.id, ...checked.result },
        };
        observation.blocker = null;
      } else {
        observation.blocker = CHECK_FAILURES[checked.reason] || CHECK_FAILURES.contract;
      }
    }
  }
  const { observedAt, ...known } = agent.observation || {};
  // The same facts again write nothing.
  if (!acceptance && isDeepStrictEqual(known, observation)) return { taskId, ...observation };
  const at = new Date(now()).toISOString();
  const data = withCheckpoint(run.data, {
    at,
    status: "completed",
    message: acceptance ? STAGE_TEXT.live_evidence : `Проверка в GitHub: ${observation.blocker}`,
    source: "orchestrator",
    nextAction: observation.blocker,
    agent: { observation: { ...observation, observedAt: at }, ...(acceptance ? { acceptance } : {}) },
  });
  await stores.commit([
    { type: "set", collection: stores.collections.runs, id: run.id, data, updateTime: run.updateTime },
    acceptance
      ? { type: "set", collection: stores.collections.tasks, id: taskId, updateTime: task.updateTime,
          data: { ...task.data, status: "completed", updatedAt: at } }
      : { type: "verify", collection: stores.collections.tasks, id: taskId, updateTime: task.updateTime },
  ]);
  return { taskId, ...observation, ...(acceptance ? { stage: "live" } : {}) };
}

// A read or write that fails changes nothing; the next event reads again. The
// failure is marked, so that an event can ask to be sent once more.
async function reconcile(stores, context) {
  const observed = [];
  try {
    const slot = await stores.slot(context.ownerId);
    for (const item of slot.watch) {
      const seen = await reconcileRun(stores, context, item).catch(() => ({ taskId: item.taskId, failed: true }));
      if (seen) observed.push(seen);
    }
  } catch {
    observed.push({ failed: true });
  }
  return observed;
}

async function advanceQueue(stores, context) {
  const { ownerId, env, fetchImpl, now, executeWrite, ownerStart, quotaGate = noQuotaGate } = context;
  const config = configuration(env);
  const slot = await stores.slot(ownerId);
  const [active] = await activeHolders(stores, slot);
  if (active) return { outcome: "busy", activeTaskId: active.taskId };
  const waiting = [];
  for (const { runId, taskId } of slot.queue) {
    const current = await stores.run(ownerId, taskId, runId);
    if (current?.data.claudeAgent.state !== "approved" || !["queued", "running"].includes(current.data.status)) continue;
    const { dependsOn, approvalHash } = current.data.claudeAgent;
    const own = await ownTask(stores, ownerId, taskId);
    if (!own || ["completed", "cancelled", "blocked"].includes(own.data.status)) {
      waiting.push({ taskId, reason: "closed" });
      continue;
    }
    const dependencies = await dependencyChecks(stores, ownerId, dependsOn);
    if (!dependencies) {
      waiting.push({ taskId, reason: "dependency" });
      continue;
    }
    let ready;
    try {
      ready = await readyToStart(stores, { ownerId, taskId, now });
    } catch (error) {
      if (!(error instanceof ClaudeAgentError)) throw error;
      // Said on the run itself; it stays approved until the next event.
      await note(stores, current, error.message, now);
      if (TASK_LOCAL_REFUSALS.has(error.code)) {
        waiting.push({ taskId, reason: TASK_LOCAL_REFUSALS.get(error.code) });
        continue;
      }
      return { outcome: "blocked", taskId, reason: error.message };
    }
    // Compared with the very read whose version the reservation verifies, so
    // an edit between two reads cannot send another assignment.
    if (approvalHash !== approvalHashFor(ready.task.data, dependsOn, current.data.claudeAgent.plan)) {
      await note(stores, current, "Задачата е променена след одобрението. Одобри я пак.", now);
      waiting.push({ taskId, reason: "changed" });
      continue;
    }
    if (!ownerStart) {
      const gate = await quotaGate({ ownerId, taskId });
      if (gate?.allowed !== true) {
        const reason = gate?.reason || NO_QUOTA_GATE;
        await note(stores, current, reason, now);
        return { outcome: "blocked", taskId, reason };
      }
    }
    const watch = await watchedWith(stores, ownerId, slot, runId, taskId);
    if (!watch) {
      const reason = watchFull().message;
      await note(stores, current, reason, now);
      return { outcome: "blocked", taskId, reason };
    }
    const { sessionId } = current.data;
    return executeWrite({
      action: CLAUDE_AGENT_ACTION,
      capability: CLAUDE_AGENT_CAPABILITY,
      actor: "novarium-claude-agent",
      ownerId,
      sessionId,
      resource: taskId,
      details: `claude-agent-continuation:${taskId}`,
      auditDecision: "allowed",
      execute: async () => {
        const { data, attemptId } = reservedRun({
          current, ownerId, taskId, sessionId, runId, task: ready.task, now,
        });
        const row = { id: runId, data };
        try {
          await stores.commit([
            ...ready.checks,
            ...dependencies,
            slot.write({
              holders: [{ runId, taskId }],
              queue: slot.queue.filter((item) => item.runId !== runId),
              watch,
            }),
            { type: "set", collection: stores.collections.runs, id: runId, data, updateTime: current.updateTime },
          ]);
        } catch (error) {
          // A lost answer to a saved write is still this call's reservation.
          const saved = await stores.run(ownerId, taskId).catch(() => null);
          if (saved?.data.claudeAgent.attemptId !== attemptId) {
            if (isFirestoreWriteConflict(error)) return { outcome: "raced", taskId };
            throw refusal("Стартът не можа да бъде запазен. Claude не е пускан.", "CLAUDE_AGENT_RESERVATION_FAILED", 503);
          }
        }
        try {
          const receipt = await startSession(stores, config, {
            ownerId, taskId, row, assignment: ready.assignment, fetchImpl, now,
          });
          return { outcome: "started", taskId, receipt, sessionId };
        } catch (error) {
          return { outcome: "failed", taskId, reason: error.message, runId: error.runId, sessionId };
        }
      },
    });
  }
  return { outcome: "idle", waiting };
}

// An event must stand even when the next start cannot: the failure is told,
// never thrown over the approval, acceptance or result already saved.
async function advanceSafely(stores, context) {
  // First what was done, then what may start: no start setting or quota gate
  // stands in the way of the checking.
  const observed = await reconcile(stores, context);
  try {
    return { ...(await advanceQueue(stores, context)), observed };
  } catch (error) {
    return {
      observed,
      outcome: "blocked",
      reason: error instanceof ClaudeAgentError
        ? error.message
        : "Следващата задача не можа да се провери. Напиши „Продължи одобрените задачи за Claude агента“.",
    };
  }
}

// One token is worked on by one call at a time. The claim is a record created
// or replaced under a precondition before anything is read. It ends as "done",
// or as "retry" when the work could not be finished; a claim left behind by a
// server that died can be taken over after the lease.
const SIGNAL_LEASE_MS = 120_000;

async function claimSignal(stores, id, fields, now) {
  const row = await stores.runById(id);
  if (row?.data.state === "done") return { status: "replayed" };
  if (row?.data.state === "processing" && now() - Date.parse(row.data.claimedAt) < SIGNAL_LEASE_MS) {
    return { status: "in_progress" };
  }
  const data = { ...fields, state: "processing", claim: randomUUID(), claimedAt: new Date(now()).toISOString() };
  try {
    await stores.commit([
      { type: "set", collection: stores.collections.runs, id, data,
        ...(row ? { updateTime: row.updateTime } : { createOnly: true }) },
    ]);
  } catch (error) {
    // The answer of our own write may be lost although it was saved.
    if ((await stores.runById(id))?.data.claim !== data.claim) {
      if (isFirestoreWriteConflict(error)) return { status: "in_progress" };
      throw error;
    }
  }
  return { claim: data.claim };
}

// A claim that cannot be closed here stays until its lease ends.
async function closeSignal(stores, id, claim, state) {
  try {
    const row = await stores.runById(id);
    if (row?.data.claim !== claim) return;
    await stores.commit([
      { type: "set", collection: stores.collections.runs, id, updateTime: row.updateTime, data: { ...row.data, state } },
    ]);
  } catch {
    // Nothing to undo: processing the same facts again changes nothing.
  }
}

// A verified „this merge passed the smoke check“ from GitHub Actions. It proves
// nothing by itself: the commit's status is read back from GitHub, then the
// same reconciliation runs as on any other event. A token is used up only by
// work that finished.
export async function reconcilePublication(
  { ownerId, commitSha, jti } = {},
  {
    env = process.env,
    now = Date.now,
    documentStore,
    fetchImpl = fetch,
    executeWrite = executeAuditedWriteAction,
    readPullRequest = (number) => getPullRequestDetails(number),
    readStatuses = (sha) => getCommitStatuses(sha),
    readReviews,
    readCommits,
    quotaGate,
  } = {},
) {
  const db = documentStore || createFirestoreDocumentStore({ env });
  const stores = openStores(env, db);
  const id = `claude-agent-signal-${createHash("sha256").update(jti).digest("hex").slice(0, 32)}`;
  const { claim, status } = await claimSignal(
    stores, id, { serviceOwnerHash: ownerHash(ownerId), mode: AGENT_SIGNAL_MODE, commitSha }, now,
  );
  if (!claim) return { status };
  let finished = false;
  try {
    if (await isPublished(commitSha, readStatuses).catch(() => false)) {
      const next = await advanceSafely(stores, {
        ownerId, env, fetchImpl, now, executeWrite, readPullRequest, readStatuses, readReviews,
        readCommits, quotaGate,
      });
      finished = !next.observed.some(({ failed }) => failed);
    }
  } finally {
    await closeSignal(stores, id, claim, finished ? "done" : "retry");
  }
  return { status: finished ? "processed" : "not_confirmed" };
}

async function approveTask(stores, { ownerId, sessionId, intent, now }) {
  const { taskId, dependsOn } = intent;
  const plan = intent.plan ? { id: intent.plan } : undefined;
  if (plan && !acceptanceContractDigest(plan.id)) {
    throw refusal(
      `Няма такава проверка за приемане. Налични: ${Object.keys(ACCEPTANCE_CONTRACTS).join(", ")}.`,
      "CLAUDE_AGENT_PLAN_UNKNOWN",
      400,
    );
  }
  const slot = await stores.slot(ownerId);
  const current = await stores.run(ownerId, taskId);
  if (current && !mayStartAgain(current)) return receiptFor(current, { action: "approve", repeated: true });
  const { task, checks } = await readyToStart(stores, { ownerId, taskId, now });
  if (dependsOn.length > MAX_DEPENDENCIES) {
    throw refusal("Най-много 5 зависимости за една задача.", "CLAUDE_AGENT_DEPENDENCY_INVALID", 400);
  }
  for (const id of dependsOn) {
    const dependency = await ownTask(stores, ownerId, id);
    if (!dependency || dependency.data.status === "cancelled") {
      throw refusal(`Зависимостта ${id} липсва или е отказана. Не одобрявам задачата.`, "CLAUDE_AGENT_DEPENDENCY_MISSING");
    }
  }
  const seen = new Set();
  const reaches = async (id) => {
    if (id === taskId) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    for (const next of (await stores.run(ownerId, id))?.data.claudeAgent.dependsOn || []) {
      if (await reaches(next)) return true;
    }
    return false;
  };
  for (const id of dependsOn) {
    if (!(await reaches(id))) continue;
    throw refusal("Зависимостите се въртят в кръг.", "CLAUDE_AGENT_DEPENDENCY_INVALID", 400);
  }
  const at = new Date(now()).toISOString();
  const runId = runIdFor(ownerId, taskId);
  const approvalHash = approvalHashFor(task.data, dependsOn, plan);
  // The same approval again changes nothing and keeps the task's turn.
  const agent = current?.data.claudeAgent;
  if (agent?.state === "approved" && current.data.status === "queued" && agent.approvalHash === approvalHash) {
    return receiptFor(current, { action: "approve", repeated: true });
  }
  const queue = slot.queue.filter((item) => item.runId !== runId);
  // Entries of released runs make room first.
  if (queue.length >= MAX_QUEUE) {
    const rows = await Promise.all(queue.map((item) => stores.runById(item.runId)));
    queue.splice(0, queue.length, ...queue.filter((_, index) =>
      rows[index]?.data.claudeAgent?.state === "approved" && rows[index].data.status !== "cancelled"));
  }
  if (queue.length >= MAX_QUEUE) {
    throw refusal(`Най-много ${MAX_QUEUE} одобрени задачи чакат наведнъж.`, "CLAUDE_AGENT_QUEUE_FULL");
  }
  queue.push({ runId, taskId });
  const base = current?.data || newRun({ ownerId, taskId, sessionId, runId, task, at });
  const data = withCheckpoint(
    { ...base, title: `Claude агент: ${task.data.title}`.slice(0, 240), claudeAgent: {} },
    {
      at,
      status: "queued",
      message: "Одобрена за автономно продължаване. Още не е пускана.",
      source: "user",
      agent: { taskId, attemptId: randomUUID(), state: "approved", approvedAt: at, approvalHash, dependsOn: [...dependsOn], ...(plan ? { plan } : {}) },
      sessionId: sessionId || base.sessionId || "",
      nextAction: dependsOn.length ? `Чака приемане на: ${dependsOn.join(", ")}` : "Чака реда си.",
    },
  );
  await stores.commit([
    ...checks,
    slot.write({ queue }),
    { type: "set", collection: stores.collections.runs, id: runId, data,
      ...(current ? { updateTime: current.updateTime } : { createOnly: true }) },
  ]);
  return receiptFor({ id: runId, data }, { action: "approve", ...(plan ? { plan: plan.id } : {}) });
}

// The checks a pull request of this repository must show as successful; a
// skipped, neutral or missing one is not a pass.
export const REQUIRED_CHECKS = Object.freeze([
  "test (22)",
  "test (22.22.2)",
  "robot",
  "Analyze JavaScript and TypeScript (javascript-typescript)",
  "CodeQL",
]);
const SMOKE_CONTEXT = "synchron/production-smoke";

function requiredChecksGreen(checks) {
  return Boolean(
    checks &&
      REQUIRED_CHECKS.every((name) => checks.some((check) => check.name === name)) &&
      checks.every((check) =>
        check.status === "completed" &&
        (REQUIRED_CHECKS.includes(check.name) ? ["success"] : ["success", "neutral", "skipped"]).includes(check.conclusion)),
  );
}

async function fromGitHub(read) {
  try {
    return await read();
  } catch {
    throw refusal("GitHub не отговори, затова не приемам нищо. Опитай пак.", "CLAUDE_AGENT_ACCEPT_UNVERIFIED", 503);
  }
}

// Published means the production smoke check passed for the merged commit.
async function isPublished(mergeSha, readStatuses) {
  if (!/^[a-f0-9]{40}$/u.test(mergeSha || "")) return false;
  const statuses = await fromGitHub(() => readStatuses(mergeSha));
  return statuses.some((status) => status.context === SMOKE_CONTEXT && status.state === "success");
}

// Which pull request belongs to the task is the owner's statement, and the
// agent's own result has to name it too. GitHub is then read for that exact
// head: merged into main with every required check successful.
async function verifiedPull(intent, result, { readPullRequest, readStatuses }) {
  const named = [...result.matchAll(/(?:\/pull\/|\bPR\s*#?\s*)(\d{1,6})/giu)].map((match) => Number(match[1]));
  if (intent.noCode) {
    if (named.length) {
      throw refusal("Резултатът сочи Pull Request. Не го приемам като „без код“.", "CLAUDE_AGENT_ACCEPT_NEEDS_PR");
    }
    return { stage: "reviewed" };
  }
  if (!intent.pull) {
    throw refusal(
      "Кажи какво приемаш: „… за Claude агента без код“ или „… с PR #… на <40 знака head SHA>“.",
      "CLAUDE_AGENT_ACCEPT_NEEDS_PR",
    );
  }
  if (!named.includes(intent.pull)) {
    throw refusal(`Резултатът не сочи PR #${intent.pull}.`, "CLAUDE_AGENT_ACCEPT_PR_MISMATCH");
  }
  const pull = await fromGitHub(() => readPullRequest(intent.pull));
  if (pull.headShaFull !== intent.sha) {
    throw refusal(`Head на PR #${intent.pull} не е ${intent.sha}.`, "CLAUDE_AGENT_ACCEPT_PR_MISMATCH");
  }
  if (!requiredChecksGreen(pull.checks)) {
    throw refusal(`Задължителните CI проверки на PR #${intent.pull} не са всички успешни.`, "CLAUDE_AGENT_ACCEPT_CI");
  }
  if (!pull.merged || pull.base !== "main") {
    throw refusal(
      `PR #${intent.pull} още не е слят в main. Зависимата задача чака; сливане не правя.`,
      "CLAUDE_AGENT_ACCEPT_NOT_MERGED",
    );
  }
  return {
    stage: (await isPublished(pull.mergeSha, readStatuses)) ? "published" : "merged",
    pull: intent.pull,
    headSha: intent.sha,
    mergeSha: pull.mergeSha || null,
  };
}

const STAGE_TEXT = {
  reviewed: "Приет от собственика след преглед, без код.",
  merged: "Кодът е прегледан и слят, CI е успешен. Още не е потвърдено пускането; зависимите задачи чакат.",
  published: "Слят и пуснат (пробата на сайта след пускане мина). Чака твоята жива проба; зависимите задачи чакат.",
  live: "Пуснат и потвърден от собственика с жива проба.",
  live_evidence: "Приет: одобрен от проверяващия и минал проверката на живо от сървъра.",
};

async function acceptTask(stores, { ownerId, intent, now, readPullRequest, readStatuses }) {
  const { taskId } = intent;
  const task = await stores.task(ownerId, taskId);
  const run = await stores.run(ownerId, taskId);
  const agent = run?.data.claudeAgent;
  let before = agent?.acceptance;
  // The live test may follow what the server itself already saw as merged.
  const seen = agent?.observation;
  if (!before && intent.action === "live" && ["merged", "published"].includes(seen?.stage)) {
    const { stage, pull, headSha, mergeSha, taskHash } = seen;
    before = { stage, pull, headSha, mergeSha, taskHash };
  }
  const action = intent.action;
  if (before && SATISFYING_STAGES.has(before.stage)) return receiptFor(run, { action, repeated: true, acceptance: before });
  if (!run || agent.state !== "completed") {
    throw refusal("Няма върнат резултат от Claude по тази задача. Не приемам нищо.", "CLAUDE_AGENT_ACCEPT_NO_RESULT");
  }
  if (["cancelled", "blocked"].includes(task.data.status)) {
    throw refusal("Задачата е отказана или блокирана. Не я приемам.", "CLAUDE_AGENT_TASK_BLOCKED");
  }
  // Checked against the very read whose version the commit verifies: an edit
  // before it refuses here, an edit after it fails the write.
  const taskHash = assignmentHashFor(task.data);
  const stale = () =>
    refusal(
      "Задачата е променена след старта или след проверката. Резултатът не е за сегашното задание и не я приемам.",
      "CLAUDE_AGENT_ACCEPT_STALE",
    );
  if (resultIsStale(agent, task.data) || (before && before.taskHash !== taskHash)) throw stale();
  const at = new Date(now()).toISOString();
  let acceptance;
  if (action === "live") {
    if (!before) {
      throw refusal("Първо приеми кода с PR и head SHA, после потвърди живата проба.", "CLAUDE_AGENT_ACCEPT_NEEDS_PR");
    }
    // The observed pull request is read again, not trusted from the record.
    const pull = await fromGitHub(() => readPullRequest(before.pull));
    if (
      pull.headShaFull !== before.headSha || pull.mergeSha !== before.mergeSha ||
      !pull.merged || pull.base !== "main" || !requiredChecksGreen(pull.checks)
    ) {
      throw refusal(
        `PR #${before.pull} вече не отговаря на провереното (head, сливане или CI). Не отбелязвам жива проба.`,
        "CLAUDE_AGENT_ACCEPT_PR_MISMATCH",
      );
    }
    if (!(await isPublished(before.mergeSha, readStatuses))) {
      throw refusal(
        "Пускането на този commit още не е потвърдено от пробата на сайта. Не отбелязвам жива проба.",
        "CLAUDE_AGENT_ACCEPT_NOT_PUBLISHED",
      );
    }
    acceptance = { ...before, stage: "live", at };
  } else {
    // A code task once accepted with its pull request cannot turn into text.
    if (before && (intent.pull !== before.pull || intent.sha !== before.headSha)) {
      throw refusal(`Тази задача вече е приета с PR #${before.pull} на ${before.headSha}.`, "CLAUDE_AGENT_ACCEPT_PR_MISMATCH");
    }
    acceptance = { at, taskHash, ...(await verifiedPull(intent, agent.result, { readPullRequest, readStatuses })) };
  }
  const data = withCheckpoint(run.data, {
    at,
    status: "completed",
    message: STAGE_TEXT[acceptance.stage],
    source: "user",
    agent: { acceptance },
  });
  await stores.commit([
    { type: "set", collection: stores.collections.runs, id: run.id, data, updateTime: run.updateTime },
    SATISFYING_STAGES.has(acceptance.stage)
      ? { type: "set", collection: stores.collections.tasks, id: taskId, updateTime: task.updateTime,
          data: { ...task.data, status: "completed", updatedAt: at } }
      : { type: "verify", collection: stores.collections.tasks, id: taskId, updateTime: task.updateTime },
  ]);
  return receiptFor({ id: run.id, data }, { action, acceptance });
}

// Said wherever a run is still "sending": why it cannot be freed and what ends it.
const SEND_IN_FLIGHT =
  "Заявката към Claude се изпраща и още няма определен отговор: тя може тепърва да стигне. Затова задачата не се освобождава. Отговорът идва до половин минута. Ако сървърът е спрял по средата, няма как да се докаже какво е изпратено: задачата остава заета, докато сесията върне резултат, и втора не пускам.";

// The owner's separate statement that the session at Claude is stopped. Only
// this, a result or a definite refusal ends a turn after a start was sent. It
// also kills the old ticket. It says nothing about a request still on its way,
// so it is not accepted while one is: no time limit changes that.
async function releaseTask(stores, { ownerId, intent, now }) {
  const { taskId } = intent;
  const run = await stores.run(ownerId, taskId);
  if (!run || !holdsTurn({ data: { ...run.data, status: "running" } })) {
    throw refusal("По тази задача няма сесия, която да държи реда. Не променям нищо.", "CLAUDE_AGENT_NOTHING_TO_RELEASE");
  }
  // The same write is conditional, so the sender's fence and this cannot both win.
  if (run.data.claudeAgent.state === "sending") {
    throw refusal(SEND_IN_FLIGHT, "CLAUDE_AGENT_SEND_IN_FLIGHT");
  }
  const at = new Date(now()).toISOString();
  const data = withCheckpoint(run.data, {
    at,
    status: "cancelled",
    message: "Собственикът потвърди, че сесията в Claude е спряна. Задачата е освободена.",
    source: "user",
    nextAction: null,
    agent: { released: { at } },
  });
  await stores.commit([
    { type: "set", collection: stores.collections.runs, id: run.id, data, updateTime: run.updateTime },
  ]);
  return { action: "release", taskId };
}

// The stop empties the queue and cancels what was not started. A start that
// wins the same moment makes it read again, so the stop is not lost.
async function stopQueue(stores, { ownerId, now }) {
  for (let attempt = 1; ; attempt += 1) {
    const at = new Date(now()).toISOString();
    const slot = await stores.slot(ownerId);
    const rows = await Promise.all(slot.queue.map((item) => stores.runById(item.runId)));
    const approved = rows.filter(
      (row) => row?.data.claudeAgent.state === "approved" && row.data.status !== "cancelled",
    );
    const running = (await activeHolders(stores, slot)).map(({ taskId }) => taskId);
    try {
      await stores.commit([
        slot.write({ queue: [] }),
        ...approved.map((row) => ({
          type: "set", collection: stores.collections.runs, id: row.id, updateTime: row.updateTime,
          data: withCheckpoint(row.data, { at, status: "cancelled", message: "Спряна от собственика преди старт.", source: "user", nextAction: null }),
        })),
      ]);
      return { action: "stop", stopped: approved.length, running };
    } catch (error) {
      if (!isFirestoreWriteConflict(error) || attempt >= MAX_ATTEMPTS) throw error;
    }
  }
}

async function queueCommand(intent, context) {
  const { ownerId, sessionId, env, documentStore, executeWrite, now, readPullRequest, readStatuses } = context;
  const stores = openStores(env, documentStore);
  // Stopping must work even when the start settings are broken.
  if (!["stop", "release"].includes(intent.action)) configuration(env);
  const audited = (execute) =>
    executeWrite({
      action: CLAUDE_AGENT_ACTION,
      capability: CLAUDE_AGENT_CAPABILITY,
      actor: "novarium-claude-agent",
      ownerId,
      sessionId,
      resource: intent.taskId || "approved-queue",
      details: `claude-agent-${intent.action}:${intent.taskId || "queue"}`,
      auditDecision: "allowed",
      execute,
    });
  let receipt;
  try {
    if (intent.action === "approve") receipt = await audited(() => approveTask(stores, { ownerId, sessionId, intent, now }));
    if (["accept", "live"].includes(intent.action)) {
      receipt = await audited(() => acceptTask(stores, { ownerId, intent, now, readPullRequest, readStatuses }));
    }
    if (intent.action === "stop") return await audited(() => stopQueue(stores, { ownerId, now }));
    if (intent.action === "release") return await audited(() => releaseTask(stores, { ownerId, intent, now }));
  } catch (error) {
    if (!isFirestoreWriteConflict(error)) throw error;
    throw refusal("Нещо се промени в същия момент. Нищо не е записано; напиши командата пак.", "CLAUDE_AGENT_QUEUE_CONFLICT");
  }
  // „Продължи“ is the owner's own start, like „Възложи“.
  const next = await advanceSafely(stores, { ...context, ownerStart: intent.action === "continue" });
  // The open conversation waits only for a session that will answer into it.
  const follow =
    next.sessionId === sessionId ? next.receipt?.runId || next.runId : undefined;
  const { runId, state, ...rest } = receipt || { action: intent.action };
  return Object.freeze({
    ...rest,
    ...(follow ? { runId: follow, state: "started" } : {}),
    ...(receipt ? { queuedState: state } : {}),
    next,
  });
}

function formatObserved(observed = []) {
  return observed
    .filter(({ failed }) => !failed)
    .map(({ taskId, stage, blocker }) =>
      stage === "live" ? `\n${taskId}: приета по независима проверка.` : `\n${taskId}: ${blocker}`)
    .join("");
}

function formatNext(next) {
  if (next.outcome === "started") {
    return `Пуснах следващата одобрена задача „${next.receipt.taskTitle}“ (${next.taskId}). Сесия: ${next.receipt.agentSessionId}\n${next.receipt.agentSessionUrl}`;
  }
  if (next.outcome === "busy") return `Claude още работи по ${next.activeTaskId}; следващата чака резултата.`;
  if (next.outcome === "failed" || next.outcome === "blocked") return `Следващата задача не е пусната: ${next.reason}`;
  if (next.outcome === "raced") return "Нещо се промени в същия момент (задачата или друг старт), затова не пуснах нищо. Напиши „Продължи одобрените задачи за Claude агента“ пак.";
  const why = { dependency: "чака приета зависимост", closed: "е затворена или блокирана", changed: "е променена след одобрението", secret: "прилича на съдържание с тайна и не се изпраща" };
  return next.waiting.length
    ? `Нищо не тръгва: ${next.waiting.map(({ taskId, reason }) => `${taskId} ${why[reason]}`).join("; ")}.`
    : "Няма друга одобрена задача.";
}

function formatQueue(receipt) {
  if (receipt.action === "release") {
    return `Освободих задача ${receipt.taskId} по твоето потвърждение. Нищо не е пуснато.`;
  }
  if (receipt.action === "stop") {
    const running = receipt.running.length ? ` Още работи: ${receipt.running.join(", ")}.` : "";
    return `Спрях ${receipt.stopped} одобрени, още непуснати задачи.${running} Вече пуснатите сесии се спират от https://claude.ai/code .`;
  }
  const first = {
    approve: () => receipt.repeated
      ? receipt.queuedState === "approved"
        ? `„${receipt.taskTitle}“ вече е одобрена.`
        : `„${receipt.taskTitle}“ вече е при Claude (${receipt.queuedState}). Не я одобрявам втори път.`
      : `Одобрих „${receipt.taskTitle}“ (${receipt.taskId}) за автономно продължаване.${receipt.plan ? ` Приемане на живо: ${receipt.plan}.` : ""}`,
    accept: () => `„${receipt.taskTitle}“: ${STAGE_TEXT[receipt.acceptance.stage]}`,
    live: () => `„${receipt.taskTitle}“: ${STAGE_TEXT[receipt.acceptance.stage]}`,
    continue: () => "Проверих одобрените задачи.",
  }[receipt.action]();
  return `${first}\n${formatNext(receipt.next)}${formatObserved(receipt.next.observed)}`;
}

export async function dispatchClaudeAgentTask(
  { ownerId, role, sessionId, message } = {},
  {
    env = process.env,
    fetchImpl = fetch,
    now = Date.now,
    documentStore,
    executeWrite = executeAuditedWriteAction,
    readPullRequest = (number) => getPullRequestDetails(number),
    readStatuses = (sha) => getCommitStatuses(sha),
    quotaGate,
    readReviews,
    readCommits,
  } = {},
) {
  requireOwner(role, ownerId);
  const intent = claudeAgentTaskIntent(message);
  if (intent?.kind !== "existing") {
    throw new ClaudeAgentError(
      "Посочи точно една съществуваща задача, например „Възложи задача task-… на Claude агента“.",
      400,
      "CLAUDE_AGENT_TASK_AMBIGUOUS",
    );
  }
  if (intent.action) {
    return queueCommand(intent, {
      ownerId, sessionId, env, documentStore, executeWrite, now, fetchImpl, readPullRequest, readStatuses, quotaGate,
      readReviews, readCommits,
    });
  }
  const config = configuration(env);
  const { taskId } = intent;
  const stores = openStores(env, documentStore);
  await stores.task(ownerId, taskId);
  const existing = await stores.run(ownerId, taskId);
  if (existing && !mayStartAgain(existing))
    return receiptFor(existing, { repeated: true });
  // Checked before anything is written; the reservation checks it again.
  await readyToStart(stores, { ownerId, taskId, now });
  return executeWrite({
    action: CLAUDE_AGENT_ACTION,
    capability: CLAUDE_AGENT_CAPABILITY,
    actor: "novarium-claude-agent",
    ownerId,
    sessionId,
    resource: taskId,
    details: `claude-agent-assignment:${taskId}`,
    auditDecision: "allowed",
    execute: async () => {
      const runId = runIdFor(ownerId, taskId);
      const { row, assignment, won } = await reserve(stores, {
        ownerId,
        taskId,
        sessionId,
        runId,
        now,
      });
      if (!won) return receiptFor(row, { repeated: true });
      return startSession(stores, config, { ownerId, taskId, row, assignment, fetchImpl, now });
    },
  });
}

export function formatClaudeAgentDispatch(receipt) {
  if (receipt.action) return formatQueue(receipt);
  const session = receipt.agentSessionId
    ? [`Сесия: ${receipt.agentSessionId}`, receipt.agentSessionUrl]
    : [];
  const task = `Задача: ${receipt.taskId}`;
  if (receipt.repeated && receipt.state === "completed") {
    return [
      `Claude вече върна резултат по „${receipt.taskTitle}“. Не пускам втора сесия.`,
      receipt.result,
      task,
      ...session,
    ].join("\n");
  }
  if (receipt.repeated) {
    return [
      receipt.agentSessionId
        ? `Claude вече работи по „${receipt.taskTitle}“. Не пускам втора сесия.`
        : `Вече има старт на Claude по „${receipt.taskTitle}“, но още не е потвърдено дали сесията е тръгнала. Не пускам втора.`,
      task,
      ...session,
      receipt.state === "sending"
        ? SEND_IN_FLIGHT
        : `Внимание: „Освободи“ при изпълнението не спира сесията в Claude и не освобождава задачата за нов старт. Първо спри сесията в https://claude.ai/code , после напиши „Потвърждавам, че сесията по задача ${receipt.taskId} за Claude агента е спряна“.`,
    ].join("\n");
  }
  return [
    `Възложих задачата на истински Claude Code агент: „${receipt.taskTitle}“.`,
    task,
    `Сесия: ${receipt.agentSessionId}`,
    receipt.notSaved
      ? "Внимание: сесията е започнала, но номерът ѝ не можа да се запише при задачата. Не пускай втора."
      : "Работата е започнала, но още няма резултат. Той ще се появи сам в този разговор и ще се запише в същата задача.",
    receipt.agentSessionUrl,
  ].join("\n");
}

const ENGLISH_FAILURES = {
  CLAUDE_AGENT_TASK_BLOCKED: "The task is blocked or cancelled. Nothing was started, approved or accepted.",
  CLAUDE_AGENT_DEPENDENCY_INVALID: "The dependencies are circular or more than five. Nothing was approved.",
  CLAUDE_AGENT_DEPENDENCY_MISSING: "A dependency is missing or cancelled. Nothing was approved.",
  CLAUDE_AGENT_ACCEPT_NEEDS_PR: "Say what you accept: a result with no code, or the PR number and the exact head SHA.",
  CLAUDE_AGENT_ACCEPT_PR_MISMATCH: "The pull request or head SHA does not match. Nothing was accepted.",
  CLAUDE_AGENT_ACCEPT_UNVERIFIED: "GitHub did not answer, so nothing was accepted. Try again.",
  CLAUDE_AGENT_ACCEPT_CI: "CI on the pull request is not green. Nothing was accepted.",
  CLAUDE_AGENT_ACCEPT_NOT_MERGED: "The pull request is not merged into main yet. The dependent task waits; I do not merge.",
  CLAUDE_AGENT_ACCEPT_NO_RESULT: "Claude has returned no result for this task. Nothing was accepted.",
  CLAUDE_AGENT_BUSY: "Claude is still working on another task, so no second session was started.",
  CLAUDE_AGENT_DEPENDENCY_WAITING: "The task was approved to wait for tasks that are not accepted yet. It was not started.",
  CLAUDE_AGENT_STOPPED_BEFORE_START: "The run was stopped or could not be checked before the start. Claude was not started.",
  CLAUDE_AGENT_SEND_IN_FLIGHT: "The request to Claude is being sent and has no definite answer yet, so the task is not released. If the server stopped midway, it stays held until the session returns a result.",
  CLAUDE_AGENT_WATCH_FULL: "Too many started tasks still await acceptance. Accept or close one before the next start.",
  CLAUDE_AGENT_PLAN_UNKNOWN: "There is no such acceptance check. Nothing was approved.",
  CLAUDE_AGENT_PAUSED: "The approved task is paused. Resume it or approve it again before it can start.",
  CLAUDE_AGENT_APPROVAL_CHANGED: "The task changed after its approval. Approve it again before it can start.",
  CLAUDE_AGENT_NOTHING_TO_RELEASE: "No session holds the turn for this task. Nothing was changed.",
  CLAUDE_AGENT_QUEUE_FULL: "Too many approved tasks are already waiting.",
  CLAUDE_AGENT_ACCEPT_STALE: "The task changed after the start or the check, so the result is not for its present text. Nothing was accepted.",
  CLAUDE_AGENT_ACCEPT_NOT_PUBLISHED: "Publishing of that commit is not confirmed yet, so no live test was recorded.",
  CLAUDE_AGENT_QUEUE_CONFLICT: "Something changed at the same moment. Nothing was saved; send the command again.",
  CLAUDE_AGENT_OWNER_REQUIRED: "The Claude agent works through the owner's own account and only for the owner.",
  CLAUDE_AGENT_NOT_CONFIGURED: "Claude was not started: its settings on the server are missing or not in the right form. Fix them in Google Cloud, then assign the task again.",
  CLAUDE_AGENT_TASK_NOT_FOUND: "The task was not found. Claude was not started and no new task was made.",
  CLAUDE_AGENT_TASK_AMBIGUOUS: "Name exactly one existing task by its number. Claude was not started.",
  CLAUDE_AGENT_TASK_CLOSED: "The task is already closed. Claude was not started.",
  CLAUDE_AGENT_RUN_MISMATCH: "The saved run does not match the task. Claude was not started.",
  CLAUDE_AGENT_SECRET_BLOCKED: "The task looks like it holds a key or a password, so it was not sent to Claude. Remove it and assign the task again.",
  CLAUDE_AGENT_RETURN_NOT_CONNECTED: "Claude was not started: its connection has no active right to return a result. Connect NOVARIUMAI in Claude again, then assign the task again.",
  CLAUDE_AGENT_RESERVATION_FAILED: "The start could not be saved, so Claude was not started. Assign the task again in a moment.",
  CLAUDE_AGENT_REJECTED: "Claude refused the start and did no work. Check the saved routine at https://claude.ai/code/routines , then assign the task again.",
  CLAUDE_AGENT_AUTH_FAILED: "Claude did not start: the start permission is invalid or was replaced. Make a new token at https://claude.ai/code/routines , put it in Secret Manager and assign the task again.",
  CLAUDE_AGENT_FORBIDDEN: "Claude did not start: the account may not start an agent. Check the plan and access at https://claude.ai/code , then assign the task again.",
  CLAUDE_AGENT_ROUTINE_NOT_FOUND: "Claude did not start: the saved routine does not exist. Check it at https://claude.ai/code/routines and correct its number in the server settings.",
  CLAUDE_AGENT_LIMIT: "Claude says its start or usage limit is reached. It is not certain whether a session started, so no second one is started. Check https://claude.ai/code ; if there is none, write “Confirm the session of task task-… for the Claude agent is stopped” and assign the task again when the limit renews.",
  CLAUDE_AGENT_START_UNCERTAIN: "It is not certain whether the Claude session started. No second one is started. If no result comes, check and stop the session at https://claude.ai/code , then write “Confirm the session of task task-… for the Claude agent is stopped” before assigning it again.",
};

// Why an assignment did not go through and what to do next, never the raw
// error. An error from anywhere else can only come from before the start.
export function claudeAgentFailureText(error, english = false) {
  const code = error?.code === "CAPABILITY_NOT_CONFIGURED" ? "CLAUDE_AGENT_NOT_CONFIGURED" : error?.code;
  if (error instanceof ClaudeAgentError || code === "CLAUDE_AGENT_NOT_CONFIGURED")
    return english ? ENGLISH_FAILURES[code] || "Claude was not started." : error.message;
  if (isAuditSafetyError(error)) {
    if (error.code === "AUDIT_UNAVAILABLE")
      return english
        ? "The action log is not available, so Claude was not started. Assign the task again in a moment."
        : "Журналът на действията не е достъпен, затова Claude не е пускан. Възложи задачата пак след малко.";
    return english
      ? "Claude may have started, but the end of the action could not be logged. Do not assign the task again before you check https://claude.ai/code ."
      : "Claude може да е започнал, но краят на действието не можа да се запише в журнала. Не възлагай пак, преди да провериш в https://claude.ai/code .";
  }
  return english
    ? "The task could not be read or saved, so Claude was not started. Assign it again in a moment."
    : "Задачата не можа да се прочете или запази, затова Claude не е пускан. Възложи я пак след малко.";
}

// The run whose result the open conversation should wait for, if any.
export function claudeAgentRunToFollow({ result, error } = {}) {
  const receipt = result?.metadata || error?.result;
  if (receipt?.runId) return ["completed", "approved"].includes(receipt.state) ? "" : receipt.runId;
  return error?.runId || error?.cause?.runId || "";
}

// The connector grant that carries the result, read fresh and re-checked in
// the same commit, so a revoked connection cannot write.
async function activeGrant(stores, identity, now) {
  const refused = () =>
    new ClaudeAgentError(
      "Връзката на Claude няма право да върне резултат по възложена задача.",
      403,
      "CLAUDE_AGENT_GRANT_REQUIRED",
    );
  if (!identity.grantId || !RESULT_SCOPES.every((scope) => identity.scopes?.includes(scope)))
    throw refused();
  const row = await stores.grant(identity.grantId);
  const grant = row?.data;
  if (
    !mayReturnResult(grant, identity.memoryOwnerId, now) ||
    grant.subject !== (identity.subject || identity.id) ||
    grant.clientId !== identity.clientId
  )
    throw refused();
  return verifyGrant(stores, { ...row, id: identity.grantId });
}

const resultMessageId = (attemptId) => `claude-agent-${attemptId}`;

// What an open conversation may know about its run: the state and, at the end,
// which saved message holds the result. Null for anyone else's run or another
// conversation, checked again at every change.
function runStateFor(row, { ownerId, sessionId }) {
  const run = row?.data;
  if (
    run?.ownerHash !== ownerHash(ownerId) ||
    run.sessionId !== sessionId ||
    run.mode !== CLAUDE_AGENT_RUN_MODE ||
    !run.claudeAgent
  )
    return null;
  const { state, attemptId } = run.claudeAgent;
  if (state === "completed") return { state, ended: true, messageId: resultMessageId(attemptId) };
  return { state: run.status === "cancelled" ? "cancelled" : state, ended: mayStartAgain(row) };
}

// Calls onState with the current state and then with each change. Returns
// the function that stops it.
export function watchClaudeAgentRun(
  { ownerId, sessionId, runId } = {},
  onState,
  onError,
  { env = process.env, documentStore } = {},
) {
  if (!ownerId || !sessionId || typeof sessionId !== "string" || !RUN_ID.test(runId || "")) {
    onState(null);
    return () => {};
  }
  return openStores(env, documentStore).watchRun(
    runId,
    (row) => onState(runStateFor(row, { ownerId, sessionId })),
    onError,
  );
}

function resultMessage({ ownerId, run, agentSessionId, attemptId, text, at }) {
  const { sessionId } = run.data;
  return {
    id: resultMessageId(attemptId),
    data: {
      ownerId,
      sessionId,
      role: "assistant",
      content: [
        `Claude Code агентът върна резултат по „${run.data.steps[0].title}“:`,
        "",
        text,
        "",
        `Задача: ${run.data.claudeAgent.taskId}`,
        `Изпълнение: ${run.id}`,
        `Сесия: ${sessionUrl(agentSessionId)}`,
        "Това е отговорът на агента. NovariumAI не е проверил съдържанието му.",
      ].join("\n"),
      source: SOURCE,
      createdAt: at,
      ...buildCognitiveMemoryMetadata({
        recordType: "conversation",
        source: SOURCE,
        externalData: true,
        sourceRefs: [{ type: "conversation", id: sessionId }],
      }),
    },
  };
}

// Called by the Claude session itself through the owner's MCP connector. The
// run, the note in the task and the message in the chat that gave the task are
// one commit: all three are there or none is.
export async function completeClaudeAgentTask(
  identity,
  { taskId, runId, ticket, sessionId, result } = {},
  {
    env = process.env,
    now = Date.now,
    documentStore,
    fetchImpl = fetch,
    executeWrite = executeAuditedWriteAction,
    quotaGate,
    readPullRequest = (number) => getPullRequestDetails(number),
    readStatuses = (sha) => getCommitStatuses(sha),
    readReviews,
    readCommits,
  } = {},
) {
  const ownerId = identity?.memoryOwnerId;
  requireOwner(identity?.role, ownerId);
  if (!isClaudeClientId(identity?.clientId)) {
    throw new ClaudeAgentError(
      "Резултатът се приема само през Claude конектора на собственика.",
      403,
      "CLAUDE_AGENT_CLIENT_FORBIDDEN",
    );
  }
  const { token } = configuration(env);
  const agentSessionId = canonicalSession(sessionId);
  const denied = () =>
    new ClaudeAgentError(
      "Резултатът не съответства на възложена задача.",
      409,
      "CLAUDE_AGENT_RESULT_REJECTED",
    );
  if (
    !TASK_ID.test(taskId || "") ||
    !RUN_ID.test(runId || "") ||
    !TICKET.test(ticket || "") ||
    !agentSessionId ||
    runId !== runIdFor(ownerId, taskId)
  ) {
    throw denied();
  }
  const text =
    typeof result === "string"
      ? result.replace(/\r\n?/gu, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/gu, " ").trim()
      : "";
  if (!text || text.length > MAX_RESULT_LENGTH) {
    throw new ClaudeAgentError(
      `Резултатът трябва да е от 1 до ${MAX_RESULT_LENGTH} знака.`,
      400,
      "CLAUDE_AGENT_RESULT_INVALID",
    );
  }
  if (SECRET_PATTERN.test(text)) {
    throw new ClaudeAgentError(
      "Резултатът прилича на съдържание с тайна или ключ. Не го записвам.",
      400,
      "CLAUDE_AGENT_SECRET_BLOCKED",
    );
  }
  const stores = openStores(env, documentStore);
  const answer = (row, repeated) =>
    Object.freeze({
      status: "completed",
      taskId,
      runId,
      agentSessionId: row.data.claudeAgent.agentSessionId,
      result: row.data.claudeAgent.result,
      completedAt: row.data.claudeAgent.completedAt,
      repeated,
    });
  // The saved result is the provider's own event: the slot is free now, so
  // the next approved task may start. A repeat of the result recovers a start
  // that was missed; it cannot start the same one twice.
  const saved = async (value) => {
    await advanceSafely(stores, {
      ownerId, env, fetchImpl, now, executeWrite, quotaGate, readPullRequest, readStatuses,
      readReviews, readCommits,
    });
    return value;
  };
  // Everything that decides about the result is read again on every try.
  const current = async () => {
    const row = await stores.run(ownerId, taskId, runId);
    const agent = row?.data.claudeAgent;
    if (
      !agent ||
      !sameTicket(ticket, ticketFor(token, ownerId, taskId, { runId, attemptId: agent.attemptId })) ||
      mayStartAgain(row) ||
      (agent.agentSessionId && agent.agentSessionId !== agentSessionId)
    )
      throw denied();
    return row;
  };
  for (let attempt = 1; ; attempt += 1) {
    const verify = await activeGrant(stores, identity, now);
    const run = await current();
    const agent = run.data.claudeAgent;
    // A repeat after a lost answer returns the first result, never a new one.
    if (agent.state === "completed") return saved(answer(run, true));
    if (["reserved", "sending"].includes(agent.state) && now() - Date.parse(agent.reservedAt) < START_ANSWER_MS) {
      throw new ClaudeAgentError(
        "Стартът още се записва. Върни същия резултат пак след една минута.",
        409,
        "CLAUDE_AGENT_SESSION_PENDING",
      );
    }
    const task = await stores.task(ownerId, taskId);
    const at = new Date(now()).toISOString();
    const known = Boolean(agent.agentSessionId);
    const data = withCheckpoint(run.data, {
      at,
      status: "completed",
      message: text,
      source: SOURCE,
      pausedReason: null,
      nextAction: null,
      missingInputs: [],
      agent: {
        state: "completed",
        agentSessionId,
        sessionSource: known ? agent.sessionSource : "agent-report",
        result: text,
        completedAt: at,
      },
      // Says how the text arrived, not that it is true.
      verificationEvidence: [
        {
          source: sessionUrl(agentSessionId),
          facts: [
            known
              ? "Резултатът дойде през Claude конектора на собственика за сесията, която стартът върна."
              : "Резултатът дойде през Claude конектора на собственика; номерът на сесията е съобщен от нея.",
          ],
          verified: false,
        },
      ],
    });
    const message = run.data.sessionId
      ? resultMessage({ ownerId, run, agentSessionId, attemptId: agent.attemptId, text, at })
      : null;
    try {
      await stores.commit([
        verify,
        { type: "set", collection: stores.collections.runs, id: runId, data, updateTime: run.updateTime },
        {
          type: "set",
          collection: stores.collections.tasks,
          id: taskId,
          data: {
            ...task.data,
            notes: boundedNotes([
              ...(Array.isArray(task.data.notes) ? task.data.notes : []),
              {
                text: `Резултат от Claude агент (${agentSessionId}): ${text.replace(/\s*\n\s*/gu, " ")}`,
                createdAt: at,
              },
            ], task.data.createdAt),
            updatedAt: at,
          },
          updateTime: task.updateTime,
        },
        ...(message
          ? [{ type: "set", collection: stores.collections.messages, ...message, createOnly: true }]
          : []),
      ]);
      return saved(answer({ data }, false));
    } catch (error) {
      if (isFirestoreWriteConflict(error) && attempt < MAX_ATTEMPTS) continue;
      // The answer of the commit may be lost although it was saved.
      const written = await current().catch(() => null);
      if (written?.data.claudeAgent.state === "completed") return saved(answer(written, true));
      throw new ClaudeAgentError(
        "Резултатът не е потвърден като записан. Върни същия резултат пак.",
        503,
        "CLAUDE_AGENT_RESULT_NOT_SAVED",
      );
    }
  }
}
