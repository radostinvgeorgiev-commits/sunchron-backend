// Runs one allowlisted Make scenario for one existing task, once. The input is
// fixed synthetic text: nothing about the person or the task is sent. Success
// is only an output that carries this run's own number back.
import { createHash, randomUUID } from "node:crypto";

import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import { isFirestoreWriteConflict } from "./firestoreMcpOAuthStore.js";
import { createFirestoreTaskRunStore } from "./firestoreTaskRunStore.js";
import { createFirestoreTaskStore } from "./firestoreTaskStore.js";
import { makeScenarioTaskIntent } from "./makeAgentIntent.js";
import { createMakeMcpClient, MakeMcpError } from "./makeMcpClient.js";
import { getMakeAccessToken, makeConfigurationProblem } from "./makeOAuthService.js";
import { executeAuditedWriteAction } from "./permissionService.js";
import { ASSISTANT_RELAY_TASK_TYPE } from "./taskManagementService.js";
import { newTaskRunDocument, ownerHash } from "./taskRunService.js";

export const MAKE_SCENARIO_CAPABILITY = "agent.make-scenario";
export const MAKE_SCENARIO_ACTION = "make.scenario.run";
export const MAKE_SCENARIO_RUN_MODE = "make-scenario";
export const MAKE_SYNTHETIC_INPUT = Object.freeze({
  text: "Пратката пристигна навреме и всичко в нея е здраво.",
  criterion: "Тонът положителен ли е или отрицателен? label: positive или negative.",
});
const EXPECTED_LABEL = "positive";
const LABELS = new Set(["positive", "negative"]);
const MAX_NOTES = 50;

const fail = (message, code, status = 409) =>
  new MakeMcpError(message, status, code, { definite: true });

function runIdFor(ownerId, taskId) {
  const hex = createHash("sha256").update(["make-scenario-run-v1", ownerId, taskId].join("\0")).digest("hex");
  return `run-${[hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join("-")}`;
}

// The declared inputs of the scenario must be exactly ones we can fill.
function argumentsFor(tool, runId) {
  const values = { ...MAKE_SYNTHETIC_INPUT, requestId: runId };
  const properties = tool.inputSchema?.properties || {};
  const required = tool.inputSchema?.required || [];
  if (
    !Object.keys(values).every((key) => Object.hasOwn(properties, key)) ||
    !required.every((key) => Object.hasOwn(values, key))
  ) {
    throw fail(
      "Разрешеният Make сценарий трябва да има точно входовете requestId, text и criterion. Не го пускам.",
      "MAKE_SCENARIO_CONTRACT",
    );
  }
  return values;
}

function parsedResult(result) {
  if (result.structuredContent && typeof result.structuredContent === "object")
    return result.structuredContent;
  try {
    return JSON.parse(result.content?.find((part) => part.type === "text")?.text);
  } catch {
    return null;
  }
}

// completed, or pending when Make only accepted or answered something else.
export function readScenarioResult(result, runId) {
  const body = parsedResult(result || {});
  const outputs = body?.outputs || body;
  const executionId = String(body?.executionId || "").match(/^[A-Za-z0-9_-]{1,80}$/u)?.[0] || "";
  if (!result?.isError && outputs?.requestId === runId && LABELS.has(outputs.label)) {
    return { state: "completed", label: outputs.label, executionId };
  }
  return { state: "pending", executionId };
}

export async function runMakeScenarioTask(
  { ownerId, role, sessionId, message } = {},
  {
    env = process.env,
    fetchImpl = fetch,
    now = Date.now,
    documentStore,
    executeWrite = executeAuditedWriteAction,
    requireConfirmed = false,
  } = {},
) {
  if (role !== "owner" || !ownerId) {
    throw fail("Пилотът с Make е само за собственика.", "MAKE_SCENARIO_OWNER_REQUIRED", 403);
  }
  const taskId = makeScenarioTaskIntent(message)?.taskId;
  if (!taskId) {
    throw fail("Напиши например „Пусни Make сценария по задача task-…“.", "MAKE_SCENARIO_TASK_AMBIGUOUS", 400);
  }
  const problem = makeConfigurationProblem(env);
  if (problem) throw fail(problem, "MAKE_MCP_NOT_CONFIGURED", 503);

  const db = documentStore || createFirestoreDocumentStore({ env });
  const tasks = createFirestoreTaskStore({ env, documentStore: db }).collection;
  const runs = createFirestoreTaskRunStore({ env, documentStore: db }).collection;
  const read = (collection, id) => db.get(collection, id, { includeMetadata: true });
  const runId = runIdFor(ownerId, taskId);
  const readTask = async () => {
    const row = await read(tasks, taskId);
    if (!row || row.data.ownerHash !== ownerHash(ownerId) || row.data.type === ASSISTANT_RELAY_TASK_TYPE)
      throw fail("Задачата не е намерена. Не създавам нова.", "MAKE_SCENARIO_TASK_NOT_FOUND", 404);
    return row;
  };
  const receipt = (data, extra = {}) => {
    const result = Object.freeze({ taskId, runId, taskTitle: data.steps[0].title, ...data.makeScenario, ...extra });
    // The chat and its durable write audit must agree on unconfirmed outcomes.
    if (requireConfirmed && result.state !== "completed") {
      throw new MakeMcpError(formatMakeScenarioRun(result), 409, "MAKE_SCENARIO_UNCONFIRMED");
    }
    return result;
  };
  // Local cancellation cannot revoke a dispatched call. Only a proven refusal frees this slot.
  const locked = (row) => row && row.data.makeScenario.state !== "refused";

  const task = await readTask();
  const existing = await read(runs, runId);
  if (locked(existing)) return receipt(existing.data, { repeated: true });
  if (["completed", "cancelled"].includes(task.data.status))
    throw fail("Задачата вече е приключена.", "MAKE_SCENARIO_TASK_CLOSED");

  return executeWrite({
    action: MAKE_SCENARIO_ACTION,
    capability: MAKE_SCENARIO_CAPABILITY,
    actor: "novarium-make-agent",
    ownerId,
    sessionId,
    resource: taskId,
    details: `make-scenario:${taskId}`,
    auditDecision: "allowed",
    execute: async () => {
      // Everything that can fail without running anything comes first.
      const accessToken = await getMakeAccessToken(ownerId, { env, fetchImpl, documentStore: db, now });
      const client = createMakeMcpClient({ accessToken, fetchImpl });
      await client.connect();
      const name = env.MAKE_MCP_SCENARIO_TOOL;
      const tool = (await client.listTools()).find((item) => item.name === name);
      if (!tool) {
        throw fail(
          "Разрешеният сценарий не се вижда в Make. Провери дали е активен и „on demand“.",
          "MAKE_SCENARIO_NOT_FOUND",
          404,
        );
      }
      const args = argumentsFor(tool, runId);

      const at = () => new Date(now()).toISOString();
      const started = at();
      const attemptId = randomUUID();
      const base =
        existing?.data ||
        newTaskRunDocument(
          {
            ownerId,
            sessionId,
            projectId: task.data.projectId || "",
            title: task.data.title,
            mode: MAKE_SCENARIO_RUN_MODE,
            steps: [{ stepKey: taskId, title: task.data.title }],
          },
          { now: () => started, createId: () => runId.slice("run-".length) },
        );
      const change = (data, status, note, makeScenario, extra = {}) => ({
        ...data,
        ...extra,
        status,
        makeScenario: { ...data.makeScenario, ...makeScenario },
        steps: data.steps.map((step) => ({ ...step, status: status === "failed" ? step.status : status })),
        checkpoints: [
          ...data.checkpoints,
          { at: at(), status, stepIndex: 0, stepKey: data.stepKey, message: note, source: "make" },
        ].slice(-100),
        updatedAt: at(),
      });
      const reserved = change(
        { ...base, title: `Make сценарий: ${task.data.title}`.slice(0, 240), makeScenario: {} },
        "running",
        "Задачата е запазена за един старт на Make сценария.",
        { attemptId, state: "reserved" },
        { sessionId: sessionId || base.sessionId || "" },
      );
      try {
        await db.commitOperations([
          { type: "verify", collection: tasks, id: taskId, updateTime: task.updateTime },
          {
            type: "set",
            collection: runs,
            id: runId,
            data: reserved,
            ...(existing ? { updateTime: existing.updateTime } : { createOnly: true }),
          },
        ]);
      } catch (error) {
        const saved = await read(runs, runId).catch(() => null);
        if (saved?.data.makeScenario.attemptId !== attemptId) {
          if (isFirestoreWriteConflict(error) && locked(saved)) return receipt(saved.data, { repeated: true });
          throw fail("Стартът не можа да бъде запазен. Make не е пускан.", "MAKE_SCENARIO_RESERVATION_FAILED", 503);
        }
      }

      // Writes the outcome only over this attempt's own, still running, run.
      const save = async (status, note, makeScenario, taskNote) => {
        const row = await read(runs, runId);
        if (row?.data.makeScenario.attemptId !== attemptId || row.data.status === "cancelled")
          throw new Error("The run is no longer this attempt.");
        const data = change(row.data, status, note, makeScenario);
        const current = taskNote ? await readTask() : null;
        await db.commitOperations([
          { type: "set", collection: runs, id: runId, data, updateTime: row.updateTime },
          ...(current
            ? [{
                type: "set",
                collection: tasks,
                id: taskId,
                data: {
                  ...current.data,
                  notes: [...(current.data.notes || []), { text: taskNote, createdAt: at() }].slice(-MAX_NOTES),
                  updatedAt: at(),
                },
                updateTime: current.updateTime,
              }]
            : []),
        ]);
        return data;
      };

      let outcome;
      try {
        outcome = readScenarioResult(await client.callTool(name, args), runId);
      } catch (error) {
        const state = error.definite ? "refused" : "uncertain";
        await save(state === "refused" ? "failed" : "running", error.message, { state }).catch(() => {});
        if (state === "refused") throw error;
        return receipt(reserved, { state });
      }
      const completed = outcome.state === "completed";
      const made = {
        ...outcome,
        ...(completed ? { matchesExpected: outcome.label === EXPECTED_LABEL } : {}),
      };
      const note = completed
        ? `Резултат от Make сценария: label=${outcome.label} (очакван ${EXPECTED_LABEL}), изпълнение ${runId}.`
        : "Make прие пускането, но няма потвърден резултат.";
      let data;
      try {
        data = await save(
          completed ? "completed" : "running",
          note,
          made,
          completed ? note : "",
        );
      } catch {
        return receipt(reserved, { ...made, notSaved: true });
      }
      return receipt(data);
    },
  });
}

export function formatMakeScenarioRun(receipt) {
  const lines = [`Задача: ${receipt.taskId}`, `Изпълнение: ${receipt.runId}`];
  if (receipt.executionId) lines.push(`Make executionId: ${receipt.executionId}`);
  if (receipt.state === "completed") {
    return [
      `${receipt.repeated ? "Вече има резултат от Make (не пускам втори път)" : "Make сценарият върна резултат"} по „${receipt.taskTitle}“: label=${receipt.label}, очакван ${EXPECTED_LABEL} — ${receipt.matchesExpected ? "съвпада" : "НЕ съвпада"}.`,
      "Входът беше синтетичен пробен текст, без лични данни.",
      ...(receipt.notSaved ? ["Внимание: резултатът не можа да се запише при задачата."] : []),
      ...lines,
    ].join("\n");
  }
  return [
    `Няма потвърден резултат от Make по „${receipt.taskTitle}“, затова не отчитам успех и не пускам втори път.`,
    "Провери изпълнението в историята на сценария в Make. Спирането тук не спира Make и не разрешава повторно пускане.",
    ...lines,
  ].join("\n");
}
