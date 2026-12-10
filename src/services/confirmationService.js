import { createHash, randomUUID } from "node:crypto";
import { resolvePersistenceBackend } from "../config/memoryBackend.js";
import { logSafeError } from "../utils/safeLogging.js";
import {
  decryptGitHubSession,
  encryptGitHubSession,
} from "./githubOAuthService.js";
import { createFirestoreOperationalStore } from "./firestoreOperationalStore.js";

const CONFIRMATION_TTL_MS = 10 * 60 * 1000; // 10 minutes
// A stored pending action is removed when it is used or cancelled, and when
// it is found expired. One never touched again is removed 15 minutes after it
// was made (5 minutes after it expired): by a cleanup at server start and
// every 10 minutes after, and when a new one is saved (at most once every 10
// minutes). One cleanup removes up to 20 batches of 50.
const STALE_CONFIRMATION_AGE_MS = 15 * 60 * 1000;
export const STALE_CLEANUP_INTERVAL_MS = 10 * 60 * 1000;
const STALE_CLEANUP_BATCH_SIZE = 50;
const STALE_CLEANUP_MAX_BATCHES = 20;

// Only explicitly listed, narrow write flows may create confirmations.
// Legacy direct GitHub writes and arbitrary infrastructure writes stay blocked.
const ALLOWED_ACTIONS = new Set([
  "github.write:code_task",
  "github.write:copilot_assignment",
  "github.write:delete_merged_branches",
  "calendar.write:create_event",
  "memory.write:save_profile",
  "memory.write:update_profile",
  "memory.write:knowledge_import",
  "memory.delete:profile",
  "tasks.write:update_status",
  "mail.send:draft",
  "mail.send:message",
  "mail.delete:message",
  "contacts.write:create",
  "contacts.write:update",
  "github.write:create_branch",
  "github.write:create_file",
  "github.write:update_file",
  "github.write:create_pr",
  "github.write:merge_pr",
  "github.write:close_issue",
  "infrastructure.write:grant_project_role",
  "infrastructure.write:revoke_project_role",
  "infrastructure.write:update_cloud_run_service_account",
  "infrastructure.write:use_latest_secret_version",
  "infrastructure.write:enable_google_sign_in",
  "infrastructure.write:enable_github_sign_in",
  "infrastructure.write:enable_google_api",
  "infrastructure.write:run_cloud_build_trigger",
  // A task-level confirmation groups the exact, already-prepared write
  // operations of one task. It is never a blanket approval for future work.
  "task.write:execute",
]);

export const TASK_CONFIRMATION_ACTION = "task.write:execute";

// Fields that must never be stored in a confirmation (audit safety)
const SENSITIVE_PARAM_KEYS = new Set([
  "token",
  "password",
  "secret",
  "apiKey",
  "api_key",
  "authorization",
  "Authorization",
]);

const pendingConfirmations = new Map();
let lastStaleCleanup = 0;
let firestoreOperationalStore = null;
let firestoreOperationalConfiguration = null;
let firestoreOperationalStoreOverride = null;

export function setFirestoreConfirmationStoreForTests(store) {
  firestoreOperationalStoreOverride = store || null;
  firestoreOperationalStore = null;
  firestoreOperationalConfiguration = null;
}

function persistenceError() {
  const error = new Error(
    "Потвърждението не може да бъде запазено или проверено устойчиво.",
  );
  error.code = "CONFIRMATION_PERSISTENCE_FAILED";
  return error;
}

export function requiresPersistentConfirmations(env = process.env) {
  return env.NODE_ENV === "production";
}

function persistenceBackendOrThrow() {
  const backend = resolvePersistenceBackend(process.env);
  if (!backend) throw persistenceError();
  return backend;
}

function getFirestoreOperationalStoreOrThrow() {
  if (firestoreOperationalStoreOverride) {
    return firestoreOperationalStoreOverride;
  }
  const configuration = [
    process.env.GOOGLE_CLOUD_PROJECT,
    process.env.GCLOUD_PROJECT,
    process.env.GCP_PROJECT_ID,
    process.env.FIRESTORE_DATABASE_ID,
    process.env.FIRESTORE_CONFIRMATION_COLLECTION,
  ].join("\0");
  if (
    !firestoreOperationalStore ||
    firestoreOperationalConfiguration !== configuration
  ) {
    firestoreOperationalStore = createFirestoreOperationalStore({
      env: process.env,
    });
    firestoreOperationalConfiguration = configuration;
  }
  return firestoreOperationalStore;
}

async function removeStaleConfirmationsQuietly(store, { force = false } = {}) {
  const now = Date.now();
  if (typeof store.removeStaleConfirmations !== "function") return 0;
  if (!force && now - lastStaleCleanup < STALE_CLEANUP_INTERVAL_MS) return 0;
  lastStaleCleanup = now;
  const before = new Date(now - STALE_CONFIRMATION_AGE_MS).toISOString();
  let removed = 0;
  try {
    for (let batch = 0; batch < STALE_CLEANUP_MAX_BATCHES; batch += 1) {
      const count = await store.removeStaleConfirmations(
        before,
        STALE_CLEANUP_BATCH_SIZE,
      );
      removed += count;
      if (count < STALE_CLEANUP_BATCH_SIZE) break;
    }
  } catch (error) {
    // Whatever is left goes at the next cleanup.
    logSafeError("[Confirmation] Stale cleanup failure", error);
  }
  return removed;
}

/**
 * Removes stored pending actions that nobody used (made over 15 minutes ago).
 * The server runs it at start and every 10 minutes. Never throws.
 */
export async function removeStaleConfirmations() {
  if (!resolvePersistenceBackend(process.env)) return 0;
  let store;
  try {
    store = getFirestoreOperationalStoreOrThrow();
  } catch (error) {
    logSafeError("[Confirmation] Stale cleanup failure", error);
    return 0;
  }
  return removeStaleConfirmationsQuietly(store, { force: true });
}

// Stored copies are kept in production and when a test sets a store.
function storedConfirmationsInUse() {
  return Boolean(firestoreOperationalStoreOverride) || requiresPersistentConfirmations();
}

// Best effort: the stored copy of a cancelled or expired action goes at once;
// the cleanup removes any that remain.
function forgetStoredConfirmation(confirmationId) {
  if (!storedConfirmationsInUse() || !resolvePersistenceBackend(process.env)) return;
  let store;
  try {
    store = getFirestoreOperationalStoreOrThrow();
  } catch (error) {
    logSafeError("[Confirmation] Delete failure", error);
    return;
  }
  Promise.resolve()
    .then(() => store.deleteConfirmation(confirmationId))
    .catch((error) => logSafeError("[Confirmation] Delete failure", error));
}

async function persistConfirmation(confirmation) {
  persistenceBackendOrThrow();
  const store = getFirestoreOperationalStoreOrThrow();
  await store.saveConfirmation(confirmation.id, encryptGitHubSession(confirmation));
  await removeStaleConfirmationsQuietly(store);
  return true;
}

async function loadStoredConfirmation(id) {
  persistenceBackendOrThrow();
  try {
    const document =
      await getFirestoreOperationalStoreOrThrow().getConfirmation(id);
    return document ? decryptGitHubSession(document.data) : null;
  } catch {
    throw persistenceError();
  }
}

async function removeStoredConfirmation(id) {
  persistenceBackendOrThrow();
  try {
    return await getFirestoreOperationalStoreOrThrow().deleteConfirmation(id);
  } catch {
    throw persistenceError();
  }
}

function purgeExpired() {
  const now = Date.now();
  for (const [id, conf] of pendingConfirmations) {
    if (conf.expiresAt < now) {
      pendingConfirmations.delete(id);
    }
  }
}

function sanitizeParams(params) {
  if (!params || typeof params !== "object") return {};
  const clean = {};
  for (const [key, value] of Object.entries(params)) {
    if (!SENSITIVE_PARAM_KEYS.has(key)) {
      clean[key] = value;
    }
  }
  return clean;
}

function ownerFingerprint(ownerId) {
  const clean = typeof ownerId === "string" ? ownerId.trim() : "";
  if (!clean) return "";
  return createHash("sha256")
    .update("synchron-task-confirmation-owner-v1\0")
    .update(clean)
    .digest("hex");
}

export function isAllowedAction(action) {
  return ALLOWED_ACTIONS.has(action);
}

export function listAllowedActions() {
  return [...ALLOWED_ACTIONS];
}

/**
 * Creates a new pending confirmation.
 * @param {object} opts
 * @param {string} opts.sessionId
 * @param {string} opts.action  – must be in ALLOWED_ACTIONS
 * @param {object} opts.resource – repository, branch, path, etc.
 * @param {object} [opts.params] – action parameters (sanitized before storage)
 * @param {number} [opts.ttlMs]  – override for tests; defaults to 10 min
 */
export function createConfirmation({
  sessionId,
  action,
  resource,
  params = {},
  ttlMs = CONFIRMATION_TTL_MS,
}) {
  purgeExpired();

  if (typeof sessionId !== "string" || !sessionId.trim()) {
    const error = new Error("Липсва валидна сесия.");
    error.code = "MISSING_SESSION";
    throw error;
  }

  if (!ALLOWED_ACTIONS.has(action)) {
    const error = new Error(
      `Непознато действие: "${action ?? ""}". Блокирано по подразбиране.`,
    );
    error.code = "UNKNOWN_ACTION";
    throw error;
  }

  if (!resource || typeof resource !== "object" || Array.isArray(resource)) {
    const error = new Error("Липсва ресурс за действието.");
    error.code = "MISSING_RESOURCE";
    throw error;
  }

  const now = Date.now();
  const confirmation = {
    id: randomUUID(),
    sessionId: sessionId.trim(),
    action,
    resource: { ...resource },
    params: sanitizeParams(params),
    createdAt: new Date(now).toISOString(),
    expiresAt: now + ttlMs,
  };

  pendingConfirmations.set(confirmation.id, confirmation);
  return confirmation;
}

export async function createDurableConfirmation(options) {
  const confirmation = createConfirmation(options);
  let persisted = false;
  try {
    persisted = await persistConfirmation(confirmation);
  } catch (error) {
    if (requiresPersistentConfirmations()) {
      pendingConfirmations.delete(confirmation.id);
      throw persistenceError();
    }
    logSafeError("[Confirmation] Persistence failure", error);
  }

  if (!persisted && requiresPersistentConfirmations()) {
    pendingConfirmations.delete(confirmation.id);
    throw persistenceError();
  }
  return confirmation;
}

/**
 * Creates one confirmation for the exact prepared writes in a single task.
 * Individual action confirmations remain the source of truth; this token
 * only groups their ids and cannot approve a different task or future work.
 */
export async function createTaskConfirmation({
  ownerId,
  sessionId,
  taskId,
  items,
  ttlMs = CONFIRMATION_TTL_MS,
  createConfirmation: createConfirmationFn = createDurableConfirmation,
} = {}) {
  if (typeof ownerId !== "string" || !ownerId.trim()) {
    const error = new Error("Липсва проверен собственик за задачата.");
    error.code = "TASK_CONFIRMATION_OWNER_MISSING";
    throw error;
  }
  if (typeof taskId !== "string" || !taskId.trim()) {
    const error = new Error("Липсва идентификатор на задачата.");
    error.code = "TASK_CONFIRMATION_TASK_MISSING";
    throw error;
  }
  const safeItems = Array.isArray(items)
    ? items
        .filter(
          (item) =>
            item &&
            typeof item.confirmationId === "string" &&
            item.confirmationId.trim(),
        )
        .map((item) => ({
          confirmationId: item.confirmationId.trim(),
          capability:
            typeof item.capability === "string" ? item.capability.trim() : "",
          toolId: typeof item.toolId === "string" ? item.toolId.trim() : "",
          confirmationType:
            typeof item.confirmationType === "string"
              ? item.confirmationType.trim()
              : "capability",
        }))
    : [];
  if (!safeItems.length) {
    const error = new Error("Липсват подготвени операции за задачата.");
    error.code = "TASK_CONFIRMATION_ITEMS_MISSING";
    throw error;
  }
  const confirmation = await createConfirmationFn({
    sessionId,
    action: TASK_CONFIRMATION_ACTION,
    resource: {
      taskId: typeof taskId === "string" ? taskId.trim() : "",
      ownerFingerprint: ownerFingerprint(ownerId),
      items: safeItems,
    },
    params: {
      confirmationIds: safeItems.map((item) => item.confirmationId),
    },
    ttlMs,
  });
  return Object.freeze({
    confirmationId: confirmation.id,
    expiresAt: confirmation.expiresAt,
    taskId: confirmation.resource.taskId,
    items: Object.freeze(safeItems.map((item) => Object.freeze({ ...item }))),
  });
}

export async function validateTaskConfirmation(
  confirmationId,
  { ownerId, sessionId, taskId } = {},
) {
  const confirmation = await validateDurableConfirmation(
    confirmationId,
    sessionId,
  );
  if (confirmation.action !== TASK_CONFIRMATION_ACTION) {
    const error = new Error("Потвърждението не е за тази задача.");
    error.code = "TASK_CONFIRMATION_MISMATCH";
    throw error;
  }
  if (
    confirmation.resource?.ownerFingerprint !== ownerFingerprint(ownerId) ||
    (taskId && confirmation.resource?.taskId !== taskId)
  ) {
    const error = new Error(
      "Профилът или задачата не съответстват на потвърждението.",
    );
    error.code = "TASK_CONFIRMATION_OWNER_MISMATCH";
    throw error;
  }
  return confirmation;
}

/**
 * Validates a pending confirmation.
 * Throws with a typed error code on any failure.
 */
export function validateConfirmation(confirmationId, sessionId) {
  const conf = pendingConfirmations.get(confirmationId);

  if (!conf) {
    const error = new Error("Потвърждението не е намерено или вече е изтекло.");
    error.code = "CONFIRMATION_NOT_FOUND";
    throw error;
  }

  if (Date.now() > conf.expiresAt) {
    pendingConfirmations.delete(confirmationId);
    const error = new Error("Потвърждението е изтекло. Направи ново искане.");
    error.code = "CONFIRMATION_EXPIRED";
    throw error;
  }

  if (conf.sessionId !== sessionId) {
    const error = new Error("Сесията не съответства на потвърждението.");
    error.code = "SESSION_MISMATCH";
    throw error;
  }

  return conf;
}

export async function validateDurableConfirmation(confirmationId, sessionId) {
  if (!pendingConfirmations.has(confirmationId)) {
    const stored = await loadStoredConfirmation(confirmationId);
    if (stored) pendingConfirmations.set(stored.id, stored);
  }
  try {
    return validateConfirmation(confirmationId, sessionId);
  } catch (error) {
    if (error?.code === "CONFIRMATION_EXPIRED") forgetStoredConfirmation(confirmationId);
    throw error;
  }
}

/**
 * Marks a confirmation as used by removing it from the store immediately.
 * Must be called before executing the action to prevent double-execution.
 */
export function markConfirmationUsed(confirmationId) {
  pendingConfirmations.delete(confirmationId);
}

export async function markDurableConfirmationUsed(confirmationId) {
  if (requiresPersistentConfirmations()) {
    const removed = await removeStoredConfirmation(confirmationId);
    if (!removed) throw persistenceError();
  } else {
    try {
      await removeStoredConfirmation(confirmationId);
    } catch (error) {
      logSafeError("[Confirmation] Delete failure", error);
    }
  }
  markConfirmationUsed(confirmationId);
}

/**
 * Explicitly denies (cancels) a pending confirmation.
 */
export function denyConfirmation(confirmationId, sessionId) {
  const conf = pendingConfirmations.get(confirmationId);

  if (!conf) {
    const error = new Error("Потвърждението не е намерено.");
    error.code = "CONFIRMATION_NOT_FOUND";
    throw error;
  }

  if (conf.sessionId !== sessionId) {
    const error = new Error("Сесията не съответства на потвърждението.");
    error.code = "SESSION_MISMATCH";
    throw error;
  }

  pendingConfirmations.delete(confirmationId);
  forgetStoredConfirmation(confirmationId);
  return conf;
}

/** Test helper — clears all pending confirmations. */
export function resetConfirmationsForTests() {
  pendingConfirmations.clear();
  lastStaleCleanup = 0;
  setFirestoreConfirmationStoreForTests(null);
}
