import { createHash, randomUUID } from "node:crypto";

import { resolvePersistenceBackend } from "../config/memoryBackend.js";
import {
  createDurableConfirmation,
  markDurableConfirmationUsed,
  validateDurableConfirmation,
} from "./confirmationService.js";
import { executeAuditedWriteAction } from "./permissionService.js";
import { isFirestoreWriteConflict } from "./firestoreMcpOAuthStore.js";
import { createFirestoreTaskStore } from "./firestoreTaskStore.js";
import { loadWorkspaceState } from "./workspaceStateService.js";

export const ASSISTANT_RELAY_TASK_TYPE = "assistant-roundtrip-v1";
const TASK_STATUS_ACTION = "tasks.write:update_status";
const VALID_STATUSES = new Set([
  "draft",
  "ready",
  "in_progress",
  "blocked",
  "completed",
  "cancelled",
]);
const TERMINAL_STATUSES = new Set(["completed", "cancelled"]);
const MAX_WRITE_ATTEMPTS = 5;
const SAFE_ID_PATTERN = /^[a-z0-9][a-z0-9:_-]{0,159}$/iu;
let firestoreStore = null;
let firestoreConfiguration = null;
let firestoreStoreOverride = null;

export function setFirestoreTaskStoreForTests(store) {
  firestoreStoreOverride = store || null;
  firestoreStore = null;
  firestoreConfiguration = null;
}

export class TaskManagementError extends Error {
  constructor(message, status = 400, code = "TASK_MANAGEMENT_ERROR") {
    super(message);
    this.name = "TaskManagementError";
    this.status = status;
    this.code = code;
  }
}

function cleanText(value, maxLength, label, { required = false } = {}) {
  const clean =
    typeof value === "string"
      ? value.replace(/[\u0000-\u001f\u007f]/gu, " ").trim()
      : "";
  if (required && !clean) {
    throw new TaskManagementError(
      `Липсва ${label}.`,
      400,
      "TASK_FIELD_MISSING",
    );
  }
  if (clean.length > maxLength) {
    throw new TaskManagementError(
      `${label} е прекалено дълго.`,
      400,
      "TASK_FIELD_TOO_LONG",
    );
  }
  return clean;
}

function cleanId(value, label, { optional = false } = {}) {
  const clean = cleanText(value, 160, label, { required: !optional });
  if (!clean && optional) return "";
  if (!SAFE_ID_PATTERN.test(clean)) {
    throw new TaskManagementError(
      `Невалидно ${label}.`,
      400,
      "TASK_ID_INVALID",
    );
  }
  return clean;
}

function cleanStatus(value) {
  const status = cleanText(value, 40, "статус", { required: true });
  if (!VALID_STATUSES.has(status)) {
    throw new TaskManagementError(
      "Неподдържан статус на задача.",
      400,
      "TASK_STATUS_INVALID",
    );
  }
  return status;
}

function ownerFingerprint(ownerId) {
  const cleanOwnerId = cleanText(ownerId, 200, "проверен профил", {
    required: true,
  });
  return createHash("sha256")
    .update("synchron-task-owner-v1\0")
    .update(cleanOwnerId)
    .digest("hex");
}

function getFirestoreStore(env = process.env) {
  if (firestoreStoreOverride) return firestoreStoreOverride;
  const configuration = [
    env.GOOGLE_CLOUD_PROJECT,
    env.GCLOUD_PROJECT,
    env.GCP_PROJECT_ID,
    env.FIRESTORE_DATABASE_ID,
    env.FIRESTORE_TASK_COLLECTION,
  ].join("\0");
  if (!firestoreStore || firestoreConfiguration !== configuration) {
    firestoreStore = createFirestoreTaskStore({ env });
    firestoreConfiguration = configuration;
  }
  return firestoreStore;
}

// `client` is an optional Firestore-style store ({ get, set, listByOwner })
// for tests; production uses the Firestore collection.
function taskStore({ client, env = process.env } = {}) {
  if (client) return client;
  if (!resolvePersistenceBackend(env)) {
    throw new TaskManagementError(
      "Задачите имат невалидна storage конфигурация.",
      503,
      "TASK_STORAGE_UNAVAILABLE",
    );
  }
  return getFirestoreStore(env);
}

function statusCode(error) {
  return error?.statusCode || error?.meta?.statusCode || error?.status;
}

function taskFromHit(hit) {
  const source = hit?._source || {};
  return Object.freeze({
    id: hit?._id || source.id,
    title: source.title || "Задача",
    status: VALID_STATUSES.has(source.status) ? source.status : "draft",
    projectId: source.projectId || null,
    notes: Object.freeze(
      (Array.isArray(source.notes) ? source.notes : []).map((note) =>
        Object.freeze({
          text: note.text || "",
          createdAt: note.createdAt || null,
        }),
      ),
    ),
    createdAt: source.createdAt || null,
    updatedAt: source.updatedAt || null,
  });
}

async function loadOwnedTaskDocument(ownerId, taskId, { client, env } = {}) {
  const id = cleanId(taskId, "taskId");
  try {
    const document = await taskStore({ client, env }).get(id, {
      includeMetadata: true,
    });
    if (!document || document.data?.ownerHash !== ownerFingerprint(ownerId) || document.data?.type === ASSISTANT_RELAY_TASK_TYPE) {
      throw new TaskManagementError(
        "Задачата не е намерена.",
        404,
        "TASK_NOT_FOUND",
      );
    }
    return {
      task: taskFromHit({ _id: document.id || id, _source: document.data }),
      updateTime: document.updateTime || null,
    };
  } catch (error) {
    if (error instanceof TaskManagementError) throw error;
    if (statusCode(error) === 404) {
      throw new TaskManagementError(
        "Задачата не е намерена.",
        404,
        "TASK_NOT_FOUND",
      );
    }
    throw new TaskManagementError(
      "Задачата не можа да бъде прочетена.",
      503,
      "TASK_READ_FAILED",
    );
  }
}

async function loadOwnedTask(ownerId, taskId, options) {
  return (await loadOwnedTaskDocument(ownerId, taskId, options)).task;
}

async function saveTaskDocument(task, { client, env }, options) {
  await taskStore({ client, env }).set(task.id, task, options);
}

// The newest notes of a task, at most 50. The note written together with the
// task is its assignment and always stays.
export function boundedNotes(notes, taskCreatedAt, max = 50) {
  if (notes.length <= max) return notes;
  return notes[0]?.createdAt === taskCreatedAt
    ? [notes[0], ...notes.slice(1 - max)]
    : notes.slice(-max);
}

// Changes one task as it is at the moment of the write. When something else
// (a note, a status, an agent result) was saved in between, the change is
// made again on the new version, so neither write is lost.
async function changeOwnedTask(ownerId, taskId, { client, env, now }, change) {
  for (let attempt = 1; ; attempt += 1) {
    const { task, updateTime } = await loadOwnedTaskDocument(ownerId, taskId, {
      client,
      env,
    });
    const timestamp = now();
    const updated = {
      id: task.id,
      ownerHash: ownerFingerprint(ownerId),
      title: task.title,
      status: task.status,
      projectId: task.projectId,
      notes: task.notes,
      createdAt: task.createdAt,
      ...change(task, timestamp),
      updatedAt: timestamp,
    };
    try {
      await saveTaskDocument(
        updated,
        { client, env },
        updateTime ? { updateTime } : {},
      );
      return taskFromHit({ _id: task.id, _source: updated });
    } catch (error) {
      if (!isFirestoreWriteConflict(error)) throw error;
      if (attempt >= MAX_WRITE_ATTEMPTS) {
        throw new TaskManagementError(
          "Задачата се променя в момента. Опитай пак.",
          409,
          "TASK_WRITE_CONFLICT",
        );
      }
    }
  }
}

export async function listTasks(
  { ownerId, status, projectId, unfinished = false, limit = 50 } = {},
  { client, env = process.env } = {},
) {
  const cleanProjectId = cleanId(projectId, "projectId", { optional: true });
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);

  try {
    const documents = await taskStore({ client, env }).listByOwner(
      ownerFingerprint(ownerId),
      1_000,
    );
    let tasks = documents.filter(({ data }) => data?.type !== ASSISTANT_RELAY_TASK_TYPE).map(({ id, data }) =>
      taskFromHit({ _id: id, _source: data }),
    );
    if (status !== undefined && status !== null && status !== "") {
      const clean = cleanStatus(status);
      tasks = tasks.filter((task) => task.status === clean);
    }
    if (cleanProjectId) {
      tasks = tasks.filter((task) => task.projectId === cleanProjectId);
    }
    if (unfinished === true) {
      tasks = tasks.filter((task) => !TERMINAL_STATUSES.has(task.status));
    }
    return Object.freeze(
      tasks
        .sort((left, right) =>
          String(right.updatedAt || "").localeCompare(
            String(left.updatedAt || ""),
          ),
        )
        .slice(0, safeLimit),
    );
  } catch (error) {
    if (statusCode(error) === 404) return Object.freeze([]);
    if (error instanceof TaskManagementError) throw error;
    throw new TaskManagementError(
      "Задачите не можаха да бъдат прочетени.",
      503,
      "TASK_LIST_FAILED",
    );
  }
}

// The person's data download: every task with its notes, also past the 100
// that listTasks shows, without the owner key. Newest change first.
export async function exportTasks(ownerId, { client, env = process.env } = {}) {
  try {
    const documents = await taskStore({ client, env }).listAllByOwner(
      ownerFingerprint(ownerId),
    );
    return documents
      .map(({ id, data }) => data?.type === ASSISTANT_RELAY_TASK_TYPE ? { id, type: data.type, status: data.expiresAt <= Date.now() ? "expired" : data.status, createdAt: new Date(data.createdAt).toISOString(), expiresAt: new Date(data.expiresAt).toISOString() } : taskFromHit({ _id: id, _source: data }))
      .sort((left, right) =>
        String(right.updatedAt || "").localeCompare(
          String(left.updatedAt || ""),
        ),
      );
  } catch (error) {
    if (error instanceof TaskManagementError) throw error;
    throw new TaskManagementError(
      "Задачите не можаха да бъдат прочетени.",
      503,
      "TASK_EXPORT_FAILED",
    );
  }
}

// Account deletion: every task of the person goes, notes too. Returns how
// many tasks were deleted.
export async function clearTasks(ownerId, { client, env = process.env } = {}) {
  try {
    return await taskStore({ client, env }).deleteByOwner(
      ownerFingerprint(ownerId),
    );
  } catch (error) {
    if (error instanceof TaskManagementError) throw error;
    throw new TaskManagementError(
      "Задачите не можаха да бъдат изтрити.",
      503,
      "TASK_CLEAR_FAILED",
    );
  }
}

export async function createTaskDraft(
  { ownerId, title, projectId, note } = {},
  {
    client,
    env = process.env,
    now = () => new Date().toISOString(),
    createId = randomUUID,
  } = {},
) {
  const id = cleanId(`task-${createId()}`, "taskId");
  const timestamp = now();
  const cleanNote = cleanText(note, 2000, "бележка");
  const task = {
    id,
    ownerHash: ownerFingerprint(ownerId),
    title: cleanText(title, 240, "заглавие", { required: true }),
    status: "draft",
    projectId: cleanId(projectId, "projectId", { optional: true }) || null,
    notes: cleanNote ? [{ text: cleanNote, createdAt: timestamp }] : [],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  try {
    await saveTaskDocument(task, { client, env });
    return taskFromHit({ _id: id, _source: task });
  } catch (error) {
    if (error instanceof TaskManagementError) throw error;
    throw new TaskManagementError(
      "Черновата на задачата не можа да бъде запазена.",
      503,
      "TASK_DRAFT_SAVE_FAILED",
    );
  }
}

export async function addTaskNote(
  { ownerId, taskId, note } = {},
  { client, env = process.env, now = () => new Date().toISOString() } = {},
) {
  const text = cleanText(note, 2000, "бележка", { required: true });
  return changeOwnedTask(ownerId, taskId, { client, env, now }, (task, createdAt) => ({
    notes: boundedNotes([...task.notes, { text, createdAt }], task.createdAt),
  }));
}

export async function linkTaskToProject(
  { ownerId, taskId, projectId } = {},
  {
    client,
    env = process.env,
    now = () => new Date().toISOString(),
    loadWorkspace = loadWorkspaceState,
  } = {},
) {
  await loadOwnedTask(ownerId, taskId, {
    client,
    env,
  });
  const cleanProjectId = cleanId(projectId, "projectId");
  const workspace = await loadWorkspace(ownerId, { env });
  if (
    !Array.isArray(workspace?.state?.projects) ||
    !workspace.state.projects.some((project) => project.id === cleanProjectId)
  ) {
    throw new TaskManagementError(
      "Проектът не принадлежи на този профил.",
      404,
      "TASK_PROJECT_NOT_FOUND",
    );
  }
  return changeOwnedTask(ownerId, taskId, { client, env, now }, () => ({
    projectId: cleanProjectId,
  }));
}

export async function prepareTaskStatusChange(
  { ownerId, sessionId, taskId, status } = {},
  {
    client,
    env = process.env,
    createConfirmation = createDurableConfirmation,
  } = {},
) {
  const task = await loadOwnedTask(ownerId, taskId, { client, env });
  const nextStatus = cleanStatus(status);
  if (task.status === nextStatus) {
    throw new TaskManagementError(
      "Задачата вече е с този статус.",
      409,
      "TASK_STATUS_UNCHANGED",
    );
  }
  const confirmation = await createConfirmation({
    sessionId,
    action: TASK_STATUS_ACTION,
    resource: {
      taskId: task.id,
      ownerFingerprint: ownerFingerprint(ownerId),
      fromStatus: task.status,
      toStatus: nextStatus,
    },
    params: {},
  });
  return Object.freeze({
    confirmationId: confirmation.id,
    expiresAt: confirmation.expiresAt,
    taskId: task.id,
    title: task.title,
    fromStatus: task.status,
    toStatus: nextStatus,
  });
}

export async function confirmTaskStatusChange(
  { ownerId, sessionId, confirmationId } = {},
  {
    client,
    env = process.env,
    now = () => new Date().toISOString(),
    validateConfirmation = validateDurableConfirmation,
    consumeConfirmation = markDurableConfirmationUsed,
    executeWrite = executeAuditedWriteAction,
  } = {},
) {
  const confirmation = await validateConfirmation(confirmationId, sessionId);
  if (confirmation.action !== TASK_STATUS_ACTION) {
    throw new TaskManagementError(
      "Потвърждението не е за промяна на задача.",
      400,
      "TASK_CONFIRMATION_ACTION_MISMATCH",
    );
  }
  if (confirmation.resource?.ownerFingerprint !== ownerFingerprint(ownerId)) {
    throw new TaskManagementError(
      "Профилът не съответства на потвърдената задача.",
      403,
      "TASK_OWNER_MISMATCH",
    );
  }
  const task = await loadOwnedTask(ownerId, confirmation.resource.taskId, {
    client,
    env,
  });
  const assertUnchanged = ({ status }) => {
    if (status !== confirmation.resource.fromStatus) {
      throw new TaskManagementError(
        "Статусът на задачата е променен след подготовката.",
        409,
        "TASK_STATUS_CHANGED",
      );
    }
  };
  assertUnchanged(task);
  const nextStatus = cleanStatus(confirmation.resource.toStatus);
  await consumeConfirmation(confirmationId);
  return executeWrite({
    action: "tasks.update",
    capability: TASK_STATUS_ACTION,
    actor: "novarium-tasks",
    sessionId,
    confirmationId,
    resource: task.id,
    details: `${task.status}:${nextStatus}`,
    execute: () =>
      changeOwnedTask(ownerId, task.id, { client, env, now }, (current) => {
        assertUnchanged(current);
        return { status: nextStatus };
      }),
  });
}

export const TASK_MANAGEMENT_STATUSES = Object.freeze([...VALID_STATUSES]);
export const TASK_STATUS_CONFIRMATION_ACTION = TASK_STATUS_ACTION;
