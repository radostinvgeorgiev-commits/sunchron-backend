import { createHmac, timingSafeEqual } from "node:crypto";

import {
  agentChatMessage,
  agentResultOperations,
  agentRunIdFor,
  AGENT_SECRET_PATTERN as SECRET_PATTERN,
  CLAUDE_RUN_KIND,
  mayStartAgain,
  openAgentStores,
  readAssignableTask,
  recordAgentStart,
  reserveAgentRun,
  watchAgentRun,
  withAgentCheckpoint,
} from "./agentRunCore.js";
import { claudeAgentTaskIntent } from "./claudeAgentIntent.js";
import { isFirestoreWriteConflict } from "./firestoreMcpOAuthStore.js";
import {
  isClaudeClientId,
  MCP_AGENT_RESULT_SCOPE,
  MCP_READ_SCOPE,
} from "./mcpOAuthService.js";
import { executeAuditedWriteAction, isAuditSafetyError } from "./permissionService.js";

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
export const CLAUDE_AGENT_RUN_MODE = CLAUDE_RUN_KIND.mode;

const SOURCE = "claude-agent";
const FIRE_ORIGIN = "https://api.anthropic.com";
const API_VERSION = "2023-06-01";
const BETA = "experimental-cc-routine-2026-04-01";
const MAX_ATTEMPTS = 3;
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
export class ClaudeAgentError extends Error {
  constructor(message, status = 502, code = "CLAUDE_AGENT_ERROR") {
    super(message);
    this.name = "ClaudeAgentError";
    this.status = status;
    this.code = code;
  }
}

const KIND = Object.freeze({
  ...CLAUDE_RUN_KIND,
  error: (message, status, suffix) =>
    new ClaudeAgentError(message, status, `CLAUDE_AGENT_${suffix}`),
});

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

const runIdFor = (ownerId, taskId) => agentRunIdFor(KIND, ownerId, taskId);

function sessionUrl(sessionId) {
  return `https://claude.ai/code/${sessionId}`;
}

// Answers after which a session may exist. A reached limit is one of them:
// nothing documents that it is always answered before a session is made.
const UNCLEAR_STARTS = new Set(["CLAUDE_AGENT_START_UNCERTAIN", "CLAUDE_AGENT_LIMIT"]);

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

async function fire({ routineId, token }, text, fetchImpl) {
  const uncertain = (status) =>
    new ClaudeAgentError(
      "Не е сигурно дали Claude сесията е започнала. Не пускам втора. Ако няма резултат, провери и спри сесията в https://claude.ai/code , после натисни „Освободи“ при това изпълнение, преди да възложиш пак.",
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
        429: ["Claude отговори, че лимитът за стартове или употреба е достигнат. Не е сигурно дали сесия е започнала, затова не пускам втора. Провери в https://claude.ai/code ; ако няма сесия, натисни „Освободи“ при това изпълнение и възложи пак, когато лимитът се поднови.", "CLAUDE_AGENT_LIMIT"],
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
  const ready = await readAssignableTask(stores, KIND, { ownerId, taskId });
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
  return { ...ready, checks: [...ready.checks, verifyGrant(stores, grant)] };
}

export async function dispatchClaudeAgentTask(
  { ownerId, role, sessionId, message } = {},
  {
    env = process.env,
    fetchImpl = fetch,
    now = Date.now,
    documentStore,
    executeWrite = executeAuditedWriteAction,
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
  const config = configuration(env);
  const { taskId } = intent;
  const stores = openAgentStores(KIND, { env, documentStore });
  await stores.task(ownerId, taskId);
  const existing = await stores.run(ownerId, taskId);
  if (existing && !mayStartAgain(KIND, existing))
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
      const { row, assignment, won } = await reserveAgentRun(stores, KIND, {
        ownerId,
        taskId,
        sessionId,
        runId,
        now,
        ready: () => readyToStart(stores, { ownerId, taskId, now }),
      });
      if (!won) return receiptFor(row, { repeated: true });
      const { attemptId } = row.data.claudeAgent;
      const own = { ownerId, taskId, attemptId, now };
      const ticket = ticketFor(config.token, ownerId, taskId, { runId, attemptId });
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
        await recordAgentStart(stores, KIND, own, {
          status: uncertain ? "running" : "failed",
          message: error.message,
          source: "orchestrator",
          agent: { state: uncertain ? "uncertain" : "refused" },
        });
        throw error;
      }
      const saved = await recordAgentStart(stores, KIND, own, {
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
    },
  });
}

export function formatClaudeAgentDispatch(receipt) {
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
      "Внимание: „Освободи“ при това изпълнение освобождава задачата само тук и не спира сесията в Claude. Ако възложиш пак, може да работят две сесии. Първо спри старата в https://claude.ai/code , после натисни „Освободи“ и възложи задачата отново.",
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
  CLAUDE_AGENT_LIMIT: "Claude says its start or usage limit is reached. It is not certain whether a session started, so no second one is started. Check https://claude.ai/code ; if there is none, press “Освободи” (release) on this run and assign the task again when the limit renews.",
  CLAUDE_AGENT_START_UNCERTAIN: "It is not certain whether the Claude session started. No second one is started. If no result comes, check and stop the session at https://claude.ai/code , then press “Освободи” (release) on this run before assigning the task again.",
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
  if (receipt?.runId) return receipt.state === "completed" ? "" : receipt.runId;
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

// Kept under its own name for the page route and the two-server check.
export const watchClaudeAgentRun = watchAgentRun;

function resultMessage({ ownerId, run, agentSessionId, attemptId, text, at }) {
  return agentChatMessage(KIND, {
    ownerId,
    run,
    attemptId,
    at,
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
  });
}

// Called by the Claude session itself through the owner's MCP connector. The
// run, the note in the task and the message in the chat that gave the task are
// one commit: all three are there or none is.
export async function completeClaudeAgentTask(
  identity,
  { taskId, runId, ticket, sessionId, result } = {},
  { env = process.env, now = Date.now, documentStore } = {},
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
  const stores = openAgentStores(KIND, { env, documentStore });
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
  // Everything that decides about the result is read again on every try.
  const current = async () => {
    const row = await stores.run(ownerId, taskId, runId);
    const agent = row?.data.claudeAgent;
    if (
      !agent ||
      !sameTicket(ticket, ticketFor(token, ownerId, taskId, { runId, attemptId: agent.attemptId })) ||
      mayStartAgain(KIND, row) ||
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
    if (agent.state === "completed") return answer(run, true);
    if (agent.state === "reserved" && now() - Date.parse(agent.reservedAt) < START_ANSWER_MS) {
      throw new ClaudeAgentError(
        "Стартът още се записва. Върни същия резултат пак след една минута.",
        409,
        "CLAUDE_AGENT_SESSION_PENDING",
      );
    }
    const task = await stores.task(ownerId, taskId);
    const at = new Date(now()).toISOString();
    const known = Boolean(agent.agentSessionId);
    const data = withAgentCheckpoint(KIND, run.data, {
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
        ...agentResultOperations(stores, {
          run,
          runData: data,
          taskId,
          task,
          note: `Резултат от Claude агент (${agentSessionId}): ${text.replace(/\s*\n\s*/gu, " ")}`,
          message,
          at,
        }),
      ]);
      return answer({ data }, false);
    } catch (error) {
      if (isFirestoreWriteConflict(error) && attempt < MAX_ATTEMPTS) continue;
      // The answer of the commit may be lost although it was saved.
      const saved = await current().catch(() => null);
      if (saved?.data.claudeAgent.state === "completed") return answer(saved, true);
      throw new ClaudeAgentError(
        "Резултатът не е потвърден като записан. Върни същия резултат пак.",
        503,
        "CLAUDE_AGENT_RESULT_NOT_SAVED",
      );
    }
  }
}
