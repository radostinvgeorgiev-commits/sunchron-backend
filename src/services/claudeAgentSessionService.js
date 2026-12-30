import { createHmac, timingSafeEqual } from "node:crypto";

import { claudeAgentTaskIntent } from "./claudeAgentIntent.js";
import { executeAuditedWriteAction } from "./permissionService.js";
import { addTaskNote, listTasks } from "./taskManagementService.js";
import {
  createTaskRun,
  getTaskRun,
  listTaskRuns,
  recordTaskRunCheckpoint,
} from "./taskRunService.js";

// Hands one existing NovariumAI task to a real Claude Code cloud session on
// the owner's own claude.ai plan (no Anthropic Messages API call, no model
// route). The session is started through the documented fire endpoint of one
// saved routine; the session itself returns the result over NovariumAI MCP.
// https://platform.claude.com/docs/en/api/claude-code/routines-fire
export const CLAUDE_AGENT_CAPABILITY = "code.claude-agent-task";
export const CLAUDE_AGENT_ACTION = "claude.agent.assignment";
export const CLAUDE_AGENT_RUN_MODE = "claude-agent";

const SOURCE = "claude-agent";
const FIRE_ORIGIN = "https://api.anthropic.com";
const API_VERSION = "2023-06-01";
const BETA = "experimental-cc-routine-2026-04-01";
const ACTIVE_MS = 6 * 60 * 60 * 1000;
const MAX_RESULT_LENGTH = 1_500;
const ROUTINE_ID = /^trig_[A-Za-z0-9]{8,80}$/u;
const TOKEN = /^sk-ant-oat01-[A-Za-z0-9_-]{16,400}$/u;
const TASK_ID = /^task-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const RUN_ID = /^run-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const TICKET = /^[a-f0-9]{64}$/u;
const SESSION_ID = /^(?:session|cse)_([A-Za-z0-9]{8,80})$/u;
const RECORDED_SESSION = /\bsession_[A-Za-z0-9]{8,80}\b/u;
const SECRET_PATTERN =
  /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AIza[\w-]{20,}|ya29\.[\w-]{20,})|(?:password|парола|api[\s_-]*key|secret|токен|token)\s*[:=]\s*\S+)/iu;
// One worker must not start two sessions for one task; the durable run is the
// check across instances.
const dispatching = new Set();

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
  if (!ROUTINE_ID.test(routineId) || !TOKEN.test(token)) {
    throw new ClaudeAgentError(
      "Claude агентът още не е свързан: липсва еднократното разрешение за старт от акаунта на собственика.",
      503,
      "CLAUDE_AGENT_NOT_CONFIGURED",
    );
  }
  return { routineId, token };
}

export function isClaudeAgentConfigured(env = process.env) {
  try {
    configuration(env);
    return true;
  } catch {
    return false;
  }
}

function canonicalSession(value) {
  const match = SESSION_ID.exec(typeof value === "string" ? value.trim() : "");
  return match ? `session_${match[1]}` : "";
}

// The ticket proves that a result belongs to one dispatched run and task. It
// is derived, never stored, and stops working when the routine token rotates.
function ticketFor(token, ownerId, runId, taskId) {
  return createHmac("sha256", token)
    .update(["claude-agent-result-v1", ownerId, runId, taskId].join("\0"))
    .digest("hex");
}

function sessionFromRun(run) {
  for (const { source, message } of run.checkpoints) {
    if (source !== SOURCE) continue;
    const match = RECORDED_SESSION.exec(message || "");
    if (match) return match[0];
  }
  return "";
}

function sessionUrl(sessionId) {
  return `https://claude.ai/code/${sessionId}`;
}

async function findTask(ownerId, taskId, list, options) {
  const tasks = await list({ ownerId, limit: 100 }, options);
  const task = tasks.find(({ id }) => id === taskId);
  if (!task) {
    throw new ClaudeAgentError(
      "Задачата не е намерена. Не създавам нова.",
      404,
      "CLAUDE_AGENT_TASK_NOT_FOUND",
    );
  }
  return task;
}

function assignmentText(task, { runId, ticket }) {
  return [
    `taskId: ${task.id}`,
    `runId: ${runId}`,
    `ticket: ${ticket}`,
    "",
    `Задание: ${task.title}`,
    ...task.notes.slice(-5).map(({ text }) => `Бележка: ${text}`),
  ].join("\n");
}

async function fire({ routineId, token }, text, fetchImpl) {
  const uncertain = (status) =>
    new ClaudeAgentError(
      "Не е сигурно дали Claude сесията е започнала. Провери списъка със сесии преди повторен опит.",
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
    if (response.status >= 500) throw uncertain(response.status);
    const [message, code] =
      {
        400: ["Claude не прие заявката или задачата за старт е спряна.", "CLAUDE_AGENT_REJECTED"],
        401: ["Разрешението за старт на Claude е невалидно или сменено.", "CLAUDE_AGENT_AUTH_FAILED"],
        403: ["Акаунтът няма достъп до старт на Claude агент.", "CLAUDE_AGENT_FORBIDDEN"],
        404: ["Записаната задача за старт на Claude не съществува.", "CLAUDE_AGENT_ROUTINE_NOT_FOUND"],
        429: ["Достигнат е лимитът на Claude за стартове или употреба.", "CLAUDE_AGENT_LIMIT"],
      }[response.status] || ["Claude отказа старта.", "CLAUDE_AGENT_REJECTED"];
    throw new ClaudeAgentError(message, response.status, code);
  }
  const payload = await response.json().catch(() => null);
  const sessionId = canonicalSession(payload?.claude_code_session_id);
  if (payload?.type !== "routine_fire" || !sessionId) throw uncertain(502);
  return sessionId;
}

export async function dispatchClaudeAgentTask(
  { ownerId, role, sessionId, message } = {},
  {
    env = process.env,
    fetchImpl = fetch,
    now = Date.now,
    list = listTasks,
    listRuns = listTaskRuns,
    createRun = createTaskRun,
    checkpoint = recordTaskRunCheckpoint,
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
  const key = `${ownerId}\0${taskId}`;
  if (dispatching.has(key)) {
    throw new ClaudeAgentError(
      "Същата задача вече се предава на Claude.",
      409,
      "CLAUDE_AGENT_ALREADY_RUNNING",
    );
  }
  dispatching.add(key);
  try {
    const task = await findTask(ownerId, taskId, list, { env });
    if (["completed", "cancelled"].includes(task.status)) {
      throw new ClaudeAgentError(
        "Задачата вече е приключена.",
        409,
        "CLAUDE_AGENT_TASK_CLOSED",
      );
    }
    if (SECRET_PATTERN.test([task.title, ...task.notes.map(({ text }) => text)].join("\n"))) {
      throw new ClaudeAgentError(
        "Задачата прилича на съдържание с тайна или ключ. Не я изпращам.",
        400,
        "CLAUDE_AGENT_SECRET_BLOCKED",
      );
    }
    const runs = await listRuns({ ownerId, limit: 100 }, { env });
    const active = runs.find(
      (run) =>
        run.mode === CLAUDE_AGENT_RUN_MODE &&
        run.stepKey === taskId &&
        ["queued", "running"].includes(run.status) &&
        now() - Date.parse(run.updatedAt) < ACTIVE_MS,
    );
    if (active) {
      throw new ClaudeAgentError(
        "Claude вече работи по същата задача. Не пускам втора сесия.",
        409,
        "CLAUDE_AGENT_ALREADY_RUNNING",
      );
    }
    return await executeWrite({
      action: CLAUDE_AGENT_ACTION,
      capability: CLAUDE_AGENT_CAPABILITY,
      actor: "novarium-claude-agent",
      ownerId,
      sessionId,
      resource: taskId,
      details: `claude-agent-assignment:${taskId}`,
      auditDecision: "allowed",
      execute: async () => {
        const run = await createRun(
          {
            ownerId,
            sessionId,
            projectId: task.projectId || "",
            title: `Claude агент: ${task.title}`.slice(0, 240),
            mode: CLAUDE_AGENT_RUN_MODE,
            steps: [{ stepKey: taskId, title: task.title }],
          },
          { env },
        );
        const ticket = ticketFor(config.token, ownerId, run.id, taskId);
        let agentSessionId;
        try {
          agentSessionId = await fire(
            config,
            assignmentText(task, { runId: run.id, ticket }),
            fetchImpl,
          );
        } catch (error) {
          // An uncertain start stays "running": the session may exist, so the
          // same task is not started again by itself.
          const uncertain = error.code === "CLAUDE_AGENT_START_UNCERTAIN";
          await checkpoint(
            { ownerId, runId: run.id, status: "running", message: error.message, source: "orchestrator" },
            { env },
          );
          if (!uncertain) {
            await checkpoint(
              { ownerId, runId: run.id, status: "failed", message: error.message, source: "orchestrator" },
              { env },
            );
          }
          throw error;
        }
        const receipt = Object.freeze({
          taskId,
          taskTitle: task.title,
          runId: run.id,
          agentSessionId,
          agentSessionUrl: sessionUrl(agentSessionId),
        });
        try {
          await checkpoint(
            {
              ownerId,
              runId: run.id,
              status: "running",
              message: `Claude Code започна работа: ${agentSessionId}`,
              source: SOURCE,
              nextAction: "Чакам резултата от Claude сесията.",
            },
            { env },
          );
        } catch {
          throw new ClaudeAgentError(
            `Claude сесията ${agentSessionId} започна, но номерът ѝ не е записан. Не пускай втора: ${receipt.agentSessionUrl}`,
            503,
            "CLAUDE_AGENT_SESSION_NOT_SAVED",
          );
        }
        return receipt;
      },
    });
  } finally {
    dispatching.delete(key);
  }
}

export function formatClaudeAgentDispatch(receipt) {
  return [
    `Възложих задачата на истински Claude Code агент: „${receipt.taskTitle}“.`,
    `Задача: ${receipt.taskId}`,
    `Сесия: ${receipt.agentSessionId}`,
    "Работата е започнала, но още няма резултат. Той ще се запише в същата задача.",
    receipt.agentSessionUrl,
  ].join("\n");
}

function sameTicket(left, right) {
  return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

// Called by the Claude session itself through the owner's MCP connector.
export async function completeClaudeAgentTask(
  identity,
  { taskId, runId, ticket, sessionId, result } = {},
  {
    env = process.env,
    isAgentClient = () => false,
    list = listTasks,
    getRun = getTaskRun,
    checkpoint = recordTaskRunCheckpoint,
    addNote = addTaskNote,
  } = {},
) {
  const ownerId = identity?.memoryOwnerId;
  requireOwner(identity?.role, ownerId);
  if (!isAgentClient(identity?.clientId)) {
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
    !sameTicket(ticket, ticketFor(token, ownerId, runId, taskId))
  ) {
    throw denied();
  }
  const text =
    typeof result === "string"
      ? result.replace(/[\u0000-\u001f\u007f]+/gu, " ").trim()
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
  const run = await getRun({ ownerId, runId }, { env });
  if (run.mode !== CLAUDE_AGENT_RUN_MODE || run.stepKey !== taskId) throw denied();
  const recorded = sessionFromRun(run);
  if (!recorded) {
    throw new ClaudeAgentError(
      "Номерът на сесията още не е записан. Опитай пак след няколко секунди.",
      409,
      "CLAUDE_AGENT_SESSION_PENDING",
    );
  }
  // The start endpoint told us which session it created; no other one counts.
  if (recorded !== agentSessionId) throw denied();
  if (!["running", "completed"].includes(run.status)) throw denied();

  // A repeat after a lost answer must return the first result, never a new one.
  let finalText = text;
  if (run.status === "completed") {
    finalText = run.checkpoints.findLast(
      (item) => item.source === SOURCE && item.status === "completed",
    )?.message;
    if (!finalText) throw denied();
  } else {
    await checkpoint(
      {
        ownerId,
        runId,
        status: "completed",
        message: text,
        source: SOURCE,
        verificationEvidence: [
          {
            source: sessionUrl(recorded),
            facts: [`Сесия ${recorded} върна резултат през Claude конектора на собственика.`],
            verified: true,
          },
        ],
      },
      { env },
    );
  }
  const note = `Резултат от Claude агент (${recorded}): ${finalText}`;
  const task = await findTask(ownerId, taskId, list, { env });
  if (!task.notes.some((item) => item.text === note)) {
    await addNote({ ownerId, taskId, note }, { env });
  }
  return Object.freeze({
    status: "completed",
    taskId,
    runId,
    agentSessionId: recorded,
    result: finalText,
  });
}
