import { createHash, randomUUID } from "node:crypto";

import { resolvePersistenceBackend } from "../config/memoryBackend.js";
import { createFirestoreTaskRunStore } from "./firestoreTaskRunStore.js";
import { isSensitiveMemoryText } from "./memoryCandidateService.js";
import { suggestMemory, listMemorySuggestions } from "./memorySuggestionService.js";
import { learningSignal, observeLearningCheckpoint, proposeRepeatedOutcome } from "./outcomeLearningService.js";
import { hasVerifiedOutcomeEvidence } from "./cognitiveMetaCognitionService.js";

const MAX_TITLE_LENGTH = 240;
const MAX_SESSION_ID_LENGTH = 160;
const MAX_PROJECT_ID_LENGTH = 160;
const MAX_REASON_LENGTH = 1_000;
const MAX_CHECKPOINT_MESSAGE_LENGTH = 2_000;
const MAX_STEPS = 50;
const MAX_CHECKPOINTS = 100;
const MISSING_VERIFICATION_INPUT =
  "Проверен източник и поне един потвърден факт.";
const INVALID_MISSING_INPUTS =
  "Списъкът с липсващи входове е невалиден и трябва да бъде проверен.";
const SAFE_ID_PATTERN = /^[a-z0-9][a-z0-9:_-]{0,159}$/iu;

export const TASK_RUN_STATUSES = Object.freeze([
  "queued",
  "planning",
  "running",
  "paused",
  "waiting_confirmation",
  "waiting_input",
  "partial",
  "completed",
  "failed",
  "cancelled",
]);

const STATUS_SET = new Set(TASK_RUN_STATUSES);
// The lock record of the Claude agent queue lives beside the runs (so account
// deletion takes it too) but is not a run of the person.
export const AGENT_SLOT_MODE = "claude-agent-slot";
export const AGENT_SIGNAL_MODE = "claude-agent-signal";
const isRun = ({ data }) => ![AGENT_SLOT_MODE, AGENT_SIGNAL_MODE].includes(data?.mode);
const TERMINAL_STATUSES = new Set(["completed", "cancelled"]);
const TRANSITIONS = Object.freeze({
  queued: new Set(["planning", "running", "paused", "waiting_input", "cancelled"]),
  planning: new Set(["running", "paused", "waiting_input", "failed", "cancelled"]),
  running: new Set([
    "planning",
    "paused",
    "waiting_confirmation",
    "waiting_input",
    "partial",
    "completed",
    "failed",
    "cancelled",
  ]),
  waiting_input: new Set(["planning", "running", "paused", "completed", "cancelled"]),
  paused: new Set(["planning", "running", "cancelled"]),
  waiting_confirmation: new Set([
    "planning",
    "running",
    "paused",
    "waiting_input",
    "partial",
    "completed",
    "failed",
    "cancelled",
  ]),
  failed: new Set(["planning", "running", "paused", "cancelled"]),
  partial: new Set(["planning", "running", "paused", "cancelled"]),
  completed: new Set(),
  cancelled: new Set(),
});

let firestoreStore = null;
let firestoreConfiguration = null;
let firestoreStoreOverride = null;

export class TaskRunError extends Error {
  constructor(message, status = 400, code = "TASK_RUN_ERROR") {
    super(message);
    this.name = "TaskRunError";
    this.status = status;
    this.code = code;
  }
}

export function setFirestoreTaskRunStoreForTests(store) {
  firestoreStoreOverride = store || null;
  firestoreStore = null;
  firestoreConfiguration = null;
}

function cleanText(value, maxLength, label, { required = false } = {}) {
  const clean =
    typeof value === "string"
      ? value.replace(/[\u0000-\u001f\u007f]/gu, " ").trim()
      : "";
  if (required && !clean) {
    throw new TaskRunError(`Липсва ${label}.`, 400, "TASK_RUN_FIELD_MISSING");
  }
  if (clean.length > maxLength) {
    throw new TaskRunError(
      `${label} е прекалено дълго.`,
      400,
      "TASK_RUN_FIELD_TOO_LONG",
    );
  }
  return clean;
}

function cleanId(value, label, { optional = false } = {}) {
  const clean = cleanText(value, 160, label, { required: !optional });
  if (!clean && optional) return "";
  if (!SAFE_ID_PATTERN.test(clean)) {
    throw new TaskRunError(`Невалидно ${label}.`, 400, "TASK_RUN_ID_INVALID");
  }
  return clean;
}

function cleanStatus(value) {
  const status = cleanText(value, 40, "статус", { required: true });
  if (!STATUS_SET.has(status)) {
    throw new TaskRunError(
      "Неподдържан статус на изпълнение.",
      400,
      "TASK_RUN_STATUS_INVALID",
    );
  }
  return status;
}

export function ownerHash(ownerId) {
  const cleanOwnerId = cleanText(ownerId, 200, "проверен профил", {
    required: true,
  });
  return createHash("sha256")
    .update("synchron-task-owner-v1\0")
    .update(cleanOwnerId)
    .digest("hex");
}

function getStore(env = process.env) {
  if (firestoreStoreOverride) return firestoreStoreOverride;
  const configuration = [
    env.GOOGLE_CLOUD_PROJECT,
    env.GCLOUD_PROJECT,
    env.GCP_PROJECT_ID,
    env.FIRESTORE_DATABASE_ID,
    env.FIRESTORE_TASK_RUN_COLLECTION,
  ].join("\0");
  if (!firestoreStore || firestoreConfiguration !== configuration) {
    firestoreStore = createFirestoreTaskRunStore({ env });
    firestoreConfiguration = configuration;
  }
  return firestoreStore;
}

function requireFirestore(env) {
  // A store set by a test stands in for Firestore whatever the environment.
  if (firestoreStoreOverride) return firestoreStoreOverride;
  if (resolvePersistenceBackend(env) !== "firestore") {
    throw new TaskRunError(
      "Устойчивите изпълнения временно изискват Firestore.",
      503,
      "TASK_RUN_STORAGE_UNAVAILABLE",
    );
  }
  return getStore(env);
}

function normalizeSteps(steps) {
  if (!Array.isArray(steps)) return [];
  return steps.slice(0, MAX_STEPS).map((step, index) => {
    const title =
      typeof step === "string"
        ? step
        : step?.title || step?.message || `Стъпка ${index + 1}`;
    return {
      id: `step-${index + 1}`,
      stepKey:
        step && typeof step === "object" && (step.stepKey || step.id)
          ? cleanId(step.stepKey || step.id, "stepKey")
          : `step-${index + 1}`,
      title: cleanText(title, MAX_CHECKPOINT_MESSAGE_LENGTH, "стъпка", {
        required: true,
      }),
      status: "pending",
    };
  });
}

function checkpointFromInput({ status, stepIndex, message, source, at, stepKey }) {
  return Object.freeze({
    at,
    status,
    stepIndex,
    ...(stepKey ? { stepKey } : {}),
    message: cleanText(message, MAX_CHECKPOINT_MESSAGE_LENGTH, "описание", {
      required: true,
    }),
    source: cleanText(source, 80, "източник") || "orchestrator",
  });
}

function safeWaitingConfirmation(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const action = cleanText(value.action, 120, "действие");
  const resource = cleanText(value.resource, 240, "ресурс");
  const summary = cleanText(value.summary || value.message, 1_000, "описание");
  if (!action && !resource && !summary) return null;
  return Object.freeze({
    ...(action ? { action } : {}),
    ...(resource ? { resource } : {}),
    ...(summary ? { summary } : {}),
  });
}

function safeMissingInputs(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return [INVALID_MISSING_INPUTS];
  if (value.length > MAX_STEPS || value.some((item) => typeof item !== "string")) {
    return [INVALID_MISSING_INPUTS];
  }
  return value
    .map((item) => cleanText(item, MAX_CHECKPOINT_MESSAGE_LENGTH, "липсващ вход"))
    .filter(Boolean);
}

function normalizeMissingInputsInput(value) {
  if (
    !Array.isArray(value) ||
    value.length > MAX_STEPS ||
    value.some((item) => typeof item !== "string")
  ) {
    throw new TaskRunError(
      "Липсващите входове трябва да са списък от текстове.",
      400,
      "TASK_RUN_MISSING_INPUT_INVALID",
    );
  }
  return safeMissingInputs(value);
}

function safeVerificationEvidence(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_STEPS).flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const source = cleanText(item.source, 500, "източник");
    const facts = (Array.isArray(item.facts) ? item.facts : [])
      .slice(0, MAX_STEPS)
      .map((fact) => cleanText(fact, MAX_CHECKPOINT_MESSAGE_LENGTH, "потвърден факт"))
      .filter(Boolean);
    if (!source && !facts.length) return [];
    return [{ source, facts, verified: item.verified === true }];
  });
}

function isRuntimeVerifiedOutcome(outcome) {
  return outcome?.verified === true &&
    outcome.verificationAuthority === "runtime-finalizer";
}

function taskRunFromData(id, data = {}) {
  const outcomes = Array.isArray(data.outcomes)
    ? data.outcomes.map((outcome) =>
        Object.freeze({
          ...outcome,
          sourceRefs: Object.freeze(
            Array.isArray(outcome.sourceRefs)
              ? outcome.sourceRefs.map((reference) =>
                  Object.freeze({ ...reference }),
                )
              : [],
          ),
        }),
      )
    : [];
  return Object.freeze({
    id,
    title: data.title || "AI задача",
    sessionId: data.sessionId || null,
    projectId: data.projectId || null,
    mode: data.mode || "chat",
    status: STATUS_SET.has(data.status) ? data.status : "queued",
    currentStep: Number.isInteger(data.currentStep) ? data.currentStep : 0,
    pausedReason: data.pausedReason || null,
    waitingConfirmation: safeWaitingConfirmation(data.waitingConfirmation),
    missingInputs: Object.freeze(safeMissingInputs(data.missingInputs)),
    dueAt: data.dueAt || null,
    nextAction: data.nextAction || null,
    verificationEvidence: Object.freeze(
      safeVerificationEvidence(data.verificationEvidence).map((item) =>
        Object.freeze({ ...item, facts: Object.freeze(item.facts) }),
      ),
    ),
    stepKey: data.stepKey || null,
    completedStepKeys: Object.freeze(
      Array.isArray(data.completedStepKeys) ? data.completedStepKeys.slice(0, MAX_STEPS) : [],
    ),
    steps: Object.freeze(
      (Array.isArray(data.steps) ? data.steps : []).map((step) =>
        Object.freeze({
          id: step.id,
          title: step.title,
          status: step.status || "pending",
        }),
      ),
    ),
    checkpoints: Object.freeze(
      (Array.isArray(data.checkpoints) ? data.checkpoints : []).map((item) =>
        Object.freeze({ ...item }),
      ),
    ),
    outcomes: Object.freeze(outcomes),
    latestVerifiedOutcome:
      outcomes.filter(isRuntimeVerifiedOutcome).at(-1) || null,
    resumeOutcome: isRuntimeVerifiedOutcome(data.resumeOutcome) ? data.resumeOutcome : null,
    createdAt: data.createdAt || null,
    updatedAt: data.updatedAt || null,
  });
}

async function loadOwnedTaskRun(ownerId, runId, env) {
  const id = cleanId(runId, "runId");
  const document = await requireFirestore(env).get(id, { includeMetadata: true });
  if (!document || document.data?.ownerHash !== ownerHash(ownerId)) {
    throw new TaskRunError(
      "Изпълнението не е намерено.",
      404,
      "TASK_RUN_NOT_FOUND",
    );
  }
  return { id, data: document.data, updateTime: document.updateTime || null };
}

function saveTaskRun(id, data, env, options = {}) {
  return requireFirestore(env).set(id, data, options);
}

async function saveTaskRunOutcome(id, ownerId, outcome, env, now) {
  const latest = await loadOwnedTaskRun(ownerId, id, env);
  const outcomes = Array.isArray(latest.data.outcomes)
    ? [...latest.data.outcomes]
    : [];
  const index = outcomes.findIndex((item) => item?.id === outcome.id);
  if (index >= 0) outcomes[index] = outcome;
  else outcomes.push(outcome);
  const updated = {
    ...latest.data,
    outcomes: outcomes.slice(-20),
    updatedAt: timestamp(now),
  };
  await saveTaskRun(id, updated, env, {
    ...(latest.updateTime ? { updateTime: latest.updateTime } : {}),
  });
  return updated;
}

function timestamp(now) {
  const value = now();
  return typeof value === "string" ? value : new Date(value).toISOString();
}

function safeDueAt(value) {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new TaskRunError("Невалиден срок.", 400, "TASK_RUN_DUE_AT_INVALID");
  }
  return new Date(parsed).toISOString();
}

// The stored form of a new run. A caller that needs an atomic first write
// (the Claude agent reservation) commits it itself with createOnly.
export function newTaskRunDocument(
  {
    ownerId,
    sessionId,
    projectId = "",
    title,
    mode = "chat",
    steps = [],
    dueAt = null,
    nextAction,
  } = {},
  { now = () => new Date().toISOString(), createId = randomUUID } = {},
) {
  const id = cleanId(`run-${createId()}`, "runId");
  const at = timestamp(now);
  const normalizedSteps = normalizeSteps(steps);
  const cleanProjectId = cleanText(
    projectId,
    MAX_PROJECT_ID_LENGTH,
    "проект",
  );
  const data = {
    id,
    ownerHash: ownerHash(ownerId),
    sessionId: cleanText(sessionId, MAX_SESSION_ID_LENGTH, "sessionId"),
    ...(cleanProjectId ? { projectId: cleanProjectId } : {}),
    title: cleanText(title, MAX_TITLE_LENGTH, "заглавие", { required: true }),
    mode: cleanText(mode, 40, "режим") || "chat",
    status: "queued",
    currentStep: 0,
    pausedReason: null,
    waitingConfirmation: null,
    missingInputs: [],
    dueAt: null,
    nextAction: normalizedSteps[0]?.title || null,
    verificationEvidence: [],
    stepKey: normalizedSteps[0]?.stepKey || null,
    completedStepKeys: [],
    steps: normalizedSteps,
    checkpoints: [
      checkpointFromInput({
        at,
        status: "queued",
        stepIndex: 0,
        message: "Задачата е създадена и чака планиране.",
        source: "orchestrator",
      }),
    ],
    createdAt: at,
    updatedAt: at,
  };
  data.dueAt = safeDueAt(dueAt);
  if (nextAction !== undefined) {
    data.nextAction =
      cleanText(nextAction, MAX_CHECKPOINT_MESSAGE_LENGTH, "следващо действие") ||
      null;
  }
  return data;
}

export async function createTaskRun(
  input,
  {
    env = process.env,
    now = () => new Date().toISOString(),
    createId = randomUUID,
  } = {},
) {
  const data = newTaskRunDocument(input, { now, createId });
  await saveTaskRun(data.id, data, env);
  return taskRunFromData(data.id, data);
}

export async function listTaskRuns(
  { ownerId, status, projectId, limit = 50 } = {},
  { env = process.env } = {},
) {
  const cleanStatusValue = status ? cleanStatus(status) : "";
  const cleanProjectId = cleanText(
    projectId,
    MAX_PROJECT_ID_LENGTH,
    "проект",
  );
  const projectFiltered = projectId !== undefined && projectId !== null;
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const documents = await requireFirestore(env).listByOwner(
    ownerHash(ownerId),
    1_000,
  );
  const runs = documents
    .filter(isRun)
    .map(({ id, data }) => taskRunFromData(id, data))
    .filter((run) => !cleanStatusValue || run.status === cleanStatusValue)
    .filter(
      (run) =>
        !projectFiltered ||
        (run.projectId || "") === cleanProjectId,
    )
    .sort((left, right) =>
      String(right.updatedAt || "").localeCompare(String(left.updatedAt || "")),
    )
    .slice(0, safeLimit);
  return Object.freeze(runs);
}

// The two calls below take the store as configured instead of requiring
// Firestore: local development keeps no runs, so the data download and
// account deletion still work there.

// The person's data download: every run with its title, steps and
// checkpoints, also past the 100 that listTaskRuns shows. Newest change first.
export async function exportTaskRuns(ownerId, { env = process.env } = {}) {
  const documents = await getStore(env).listAllByOwner(ownerHash(ownerId));
  return documents
    .filter(isRun)
    .map(({ id, data }) => taskRunFromData(id, data))
    .sort((left, right) =>
      String(right.updatedAt || "").localeCompare(String(left.updatedAt || "")),
    );
}

// Account deletion: every run of the person goes, with the chat text in its
// title and steps. Returns how many runs were deleted.
export async function clearTaskRuns(ownerId, { env = process.env } = {}) {
  return getStore(env).deleteByOwner(ownerHash(ownerId));
}

export async function getTaskRun(
  { ownerId, runId } = {},
  { env = process.env } = {},
) {
  const { id, data } = await loadOwnedTaskRun(ownerId, runId, env);
  return taskRunFromData(id, data);
}

export async function recordTaskRunCheckpoint(
  {
    ownerId,
    runId,
    status,
    stepIndex = 0,
    message,
    source = "orchestrator",
    waitingConfirmation = null,
    verified = false,
    verification = [],
    missingInputs,
    dueAt,
    nextAction,
    verificationEvidence,
    stepKey,
    stepCompleted = false,
    sessionId,
    resumeOutcome = null,
    learningLane, // Internal server finalizer only; never forwarded by public task routes.
  } = {},
  { env = process.env, now = () => new Date().toISOString() } = {},
) {
  const cleanNextStatus = cleanStatus(status);
  const safeStepIndex = Math.max(
    0,
    Math.min(Number(stepIndex) || 0, MAX_STEPS),
  );
  const { id, data: current, updateTime } = await loadOwnedTaskRun(ownerId, runId, env);
  const cleanStepKey = stepKey
    ? cleanId(stepKey, "stepKey")
    : current.steps?.[safeStepIndex]?.stepKey || null;
  if (
    cleanStepKey &&
    !current.steps?.some((step) => step.stepKey === cleanStepKey)
  ) {
    throw new TaskRunError("Стъпката не принадлежи на задачата.", 400, "TASK_RUN_STEP_KEY_INVALID");
  }
  const completedStepKeys = Array.isArray(current.completedStepKeys)
    ? current.completedStepKeys
    : [];
  if (cleanStepKey && completedStepKeys.includes(cleanStepKey)) {
    return taskRunFromData(id, current);
  }
  let cleanMissingInputs =
    missingInputs === undefined
      ? safeMissingInputs(current.missingInputs)
      : normalizeMissingInputsInput(missingInputs);
  const cleanEvidence =
    verificationEvidence === undefined
      ? safeVerificationEvidence(current.verificationEvidence)
      : safeVerificationEvidence(verificationEvidence);
  const hasSourceBackedEvidence = cleanEvidence.some(
    (item) => item.verified && item.source && item.facts.length,
  );
  if (missingInputs === undefined && hasSourceBackedEvidence) {
    cleanMissingInputs = cleanMissingInputs.filter(
      (item) => item !== MISSING_VERIFICATION_INPUT,
    );
  }
  let effectiveStatus = cleanNextStatus;
  let effectiveMessage = message;
  if (
    cleanNextStatus === "completed" &&
    (cleanMissingInputs.length ||
      !hasSourceBackedEvidence)
  ) {
    effectiveStatus = "waiting_input";
    const missing = [
      ...cleanMissingInputs,
      ...(!hasSourceBackedEvidence ? [MISSING_VERIFICATION_INPUT] : []),
    ];
    cleanMissingInputs = [...new Set(missing)];
    effectiveMessage = `Задачата чака: ${cleanMissingInputs.join("; ")}`;
  }
  const currentStatus = STATUS_SET.has(current.status)
    ? current.status
    : "queued";
  if (
    effectiveStatus !== currentStatus &&
    !TRANSITIONS[currentStatus]?.has(effectiveStatus)
  ) {
    throw new TaskRunError(
      `Изпълнението не може да премине от ${currentStatus} към ${effectiveStatus}.`,
      409,
      "TASK_RUN_INVALID_TRANSITION",
    );
  }
  const at = timestamp(now);
  const checkpoint = checkpointFromInput({
    at,
    status: effectiveStatus,
    stepIndex: safeStepIndex,
    // Stopping here frees the task; it cannot stop a session at Claude.
    message:
      effectiveStatus === "cancelled" && current.claudeAgent
        ? current.claudeAgent.state === "reserved"
          ? "Спряно преди изпращането към Claude."
          : "Спряно само тук. Сесията в Claude може още да работи; спри я в claude.ai/code и го потвърди в чата, за да се освободи задачата."
        : effectiveMessage,
    source,
    stepKey: cleanStepKey,
  });
  const cleanDueAt =
    dueAt === undefined ? current.dueAt || null : safeDueAt(dueAt);
  const cleanNextAction =
    nextAction === undefined
      ? effectiveStatus === "completed"
        ? null
        : current.nextAction || null
      : cleanText(nextAction, MAX_CHECKPOINT_MESSAGE_LENGTH, "следващо действие") || null;
  const nextCompletedStepKeys =
    stepCompleted && cleanStepKey
      ? [...new Set([...completedStepKeys, cleanStepKey])].slice(-MAX_STEPS)
      : completedStepKeys;
  const steps = (Array.isArray(current.steps) ? current.steps : []).map(
    (step, index) => ({
      ...step,
      status:
        effectiveStatus === "completed"
          ? "completed"
          : stepCompleted && step.stepKey === cleanStepKey
            ? "completed"
          : index < safeStepIndex
            ? "completed"
            : index === safeStepIndex && effectiveStatus === "running"
              ? "running"
              : step.status || "pending",
    }),
  );
  const nextPendingStepIndex = steps.findIndex((step) => step.status !== "completed");
  const effectiveStepIndex =
    stepCompleted && nextPendingStepIndex >= 0
      ? nextPendingStepIndex
      : safeStepIndex;
  const updated = {
    ...current,
    id,
    ...(sessionId !== undefined
      ? { sessionId: cleanText(sessionId, MAX_SESSION_ID_LENGTH, "sessionId") || null }
      : {}),
    status: effectiveStatus,
    currentStep: effectiveStepIndex,
    pausedReason: effectiveStatus === "paused" ? checkpoint.message : null,
    waitingConfirmation:
      effectiveStatus === "waiting_confirmation"
        ? safeWaitingConfirmation(
            waitingConfirmation || current.waitingConfirmation,
          )
        : null,
    missingInputs: cleanMissingInputs,
    dueAt: cleanDueAt,
    nextAction:
      nextAction === undefined && stepCompleted
        ? steps[effectiveStepIndex]?.title || null
        : cleanNextAction,
    verificationEvidence: cleanEvidence,
    stepKey: cleanStepKey || current.stepKey || null,
    completedStepKeys: nextCompletedStepKeys,
    steps,
    checkpoints: [
      ...(Array.isArray(current.checkpoints) ? current.checkpoints : []),
      checkpoint,
    ].slice(-MAX_CHECKPOINTS),
    ...(resumeOutcome ? { resumeOutcome } : { resumeOutcome: null }),
    updatedAt: at,
  };
  const outcomeVerified = ["personal", "owner-review"].includes(learningLane) && hasVerifiedOutcomeEvidence({
    status: effectiveStatus,
    verified,
    message: checkpoint.message,
    source: checkpoint.source,
    evidence: verification,
  });
  if (outcomeVerified) {
    const verificationSteps = verification.slice(0, MAX_STEPS).map((step) => ({
      capability: cleanText(step?.capability, 120, "способност"),
      status: cleanText(step?.status, 40, "статус на стъпка"),
      ...(step?.tool
        ? { tool: cleanText(step.tool, 120, "инструмент") }
        : {}),
      ...(step?.error
        ? { error: cleanText(step.error, 80, "код на грешка") }
        : {}),
    }));
    const outcomeId = `${id}-outcome-${updated.checkpoints.length}`;
    const sourceRefs = [
      { type: "task-run", id },
      { type: "task-outcome", id: outcomeId },
    ];
    const lessonFact = cleanText(
      `Урок от задача „${current.title}“: резултатът е ${cleanNextStatus}. Проверено по checkpoint: ${checkpoint.message}`,
      500,
      "урок",
      { required: true },
    );
    const lesson = {
      fact: lessonFact,
      layer: "procedural",
      kind: "lesson",
      status: "proposed",
      confidence: "inferred",
      externalData: false,
      actionAuthority: "none",
      sourceRefs,
      inboxStatus: isSensitiveMemoryText(
        `${current.title} ${checkpoint.message}`,
      )
        ? "excluded-sensitive"
        : "pending",
    };
    const outcome = {
      id: outcomeId,
      status: "active",
      resultStatus: effectiveStatus,
      layer: "episodic",
      kind: "outcome",
      confidence: "observed",
      verified: true,
      verificationAuthority: "runtime-finalizer",
      verifiedAt: at,
      externalData: false,
      actionAuthority: "none",
      sourceRefs,
      evidence: {
        checkpointIndex: updated.checkpoints.length - 1,
        source: checkpoint.source,
        message: checkpoint.message,
        steps: verificationSteps,
        at,
      },
      lesson,
    };
    const signal = learningSignal(outcome, learningLane);
    if (signal) outcome.learningSignal = signal;
    const observations = observeLearningCheckpoint(current.learningObservations, {
      lane: learningLane, verification: verificationSteps, at, outcome,
    });
    if (observations.length) updated.learningObservations = observations;
    updated.outcomes = [
      ...(Array.isArray(current.outcomes) ? current.outcomes : []),
      outcome,
    ].slice(-20);
    await saveTaskRun(id, updated, env, { ...(updateTime ? { updateTime } : {}) });
    if (lesson.inboxStatus === "pending") {
      try {
        const proposal = await suggestMemory(
          {
            ownerId,
            fact: lessonFact,
            scope: current.projectId ? "project" : "personal",
            source: "novarium",
            reason:
              "Проверен резултат от задача. Прегледай урока и одобри изрично, преди да стане процедурна памет.",
            sourceRefs,
            projectId: current.projectId || "",
            layer: "procedural",
            memoryKind: "lesson",
          },
          { env },
        );
        outcome.lesson.inboxStatus = "proposed";
        outcome.lesson.suggestionId = proposal.id;
        Object.assign(
          updated,
          await saveTaskRunOutcome(id, ownerId, outcome, env, now),
        );
      } catch (error) {
        outcome.lesson.inboxStatus = "failed";
        outcome.lesson.proposalErrorCode =
          typeof error?.code === "string"
            ? error.code.slice(0, 80)
            : "MEMORY_SUGGESTION_FAILED";
        Object.assign(
          updated,
          await saveTaskRunOutcome(id, ownerId, outcome, env, now),
        );
        throw error;
      }
    }
    // Outcome learning is best-effort: a proposal must never change the
    // result of the already-durable task or its existing lesson.
    if (signal) {
      try {
        const projectId = current.projectId || "";
        // The store's owner query has no guaranteed time ordering. A capped
        // incomplete history must not be interpreted as a complete streak.
        const hash = ownerHash(ownerId);
        const documents = await requireFirestore(env).listByOwner(hash, 101);
        const runs = documents.length > 100 ? [] : documents
          .filter(({ data }) => data.ownerHash === hash)
          .map(({ id: runId, data }) => ({
            ...taskRunFromData(runId, data),
            learningObservations: data.learningObservations,
          }));
        const draft = proposeRepeatedOutcome({
          runs, currentRunId: id, projectId, signal, now: Date.parse(at),
        });
        if (draft) {
          const pending = await listMemorySuggestions(ownerId, { env, projectId });
          const existing = pending.find((item) => item.fact === draft.fact);
          const proposal = existing || await suggestMemory({
            ownerId,
            fact: draft.fact,
            scope: projectId ? "project" : "personal",
            source: "novarium",
            reason: draft.reason,
            projectId,
            sourceRefs: draft.sourceRefs,
            layer: "procedural",
            memoryKind: "lesson",
          }, { env });
          outcome.learningProposal = {
            key: draft.key, suggestionId: proposal.id,
            status: "proposed", actionAuthority: "none",
          };
          Object.assign(updated, await saveTaskRunOutcome(id, ownerId, outcome, env, now));
        }
      } catch {
        // Never expose raw provider/Firestore errors or fail an executed task.
        // The next eligible task can retry a proposal if the inbox is restored.
      }
    }
    return taskRunFromData(id, updated);
  }
  const observations = observeLearningCheckpoint(current.learningObservations, {
    lane: learningLane, verification, at,
  });
  if (observations.length) updated.learningObservations = observations;
  // A reserved agent run is a lock: a stop or pause must not overwrite a
  // result that arrived in the meantime.
  await saveTaskRun(id, updated, env, {
    ...(current.claudeAgent && updateTime ? { updateTime } : {}),
  });
  return taskRunFromData(id, updated);
}

export async function pauseTaskRun(
  { ownerId, runId, reason } = {},
  options = {},
) {
  return recordTaskRunCheckpoint(
    {
      ownerId,
      runId,
      status: "paused",
      message: cleanText(reason, MAX_REASON_LENGTH, "причина за пауза", {
        required: true,
      }),
      source: "user",
    },
    options,
  );
}

export async function resumeTaskRun(
  { ownerId, runId, sessionId, missingInputs, verificationEvidence } = {},
  options = {},
) {
  const current = await getTaskRun({ ownerId, runId }, options);
  if (
    current.status === "waiting_input" &&
    current.missingInputs.length &&
    missingInputs === undefined
  ) {
    return current;
  }
  const nextStatus = current.status === "failed" ? "planning" : "running";
  const resumeOutcome = current.latestVerifiedOutcome;
  const resumeMessage = resumeOutcome
    ? `Задачата продължава от последния проверен резултат (${resumeOutcome.status}): ${resumeOutcome.evidence.message}`
    : "Задачата продължава от последния запазен checkpoint; няма резултат с потвърден произход от изпълнителя.";
  return recordTaskRunCheckpoint(
    {
      ownerId,
      runId,
      status: nextStatus,
      stepIndex: current.currentStep,
      message: resumeMessage,
      source: "user",
      resumeOutcome,
      sessionId,
      nextAction:
        Array.isArray(missingInputs) && missingInputs.length === 0
          ? current.steps[current.currentStep]?.title || current.nextAction
          : current.nextAction,
      ...(missingInputs !== undefined ? { missingInputs } : {}),
      ...(verificationEvidence !== undefined ? { verificationEvidence } : {}),
    },
    options,
  );
}

export async function cancelTaskRun({ ownerId, runId } = {}, options = {}) {
  return recordTaskRunCheckpoint(
    {
      ownerId,
      runId,
      status: "cancelled",
      message: "Задачата е спряна по искане на потребителя.",
      source: "user",
    },
    options,
  );
}
