import { createHash } from "node:crypto";

import { resolvePersistenceBackend } from "../config/memoryBackend.js";
import { createFirestoreWorkspaceStore } from "./firestoreWorkspaceStore.js";
import { listWorkAgentModels } from "./workModeService.js";

let firestoreStore = null;
let firestoreConfiguration = null;
let firestoreStoreOverride = null;

export function setFirestoreWorkspaceStoreForTests(store) {
  firestoreStoreOverride = store || null;
  firestoreStore = null;
  firestoreConfiguration = null;
}
const WORKSPACE_VERSION = 6;
const VALID_MODES = new Set(["chat", "work"]);
const VALID_STATUSES = new Set(["ready", "running", "needs-input", "blocked"]);
const VALID_ROLES = new Set([
  "general",
  "researcher",
  "organizer",
  "documents",
  "builder",
  "coder",
]);
const VALID_ENGINES = new Set(["novarium", "codex"]);
const VALID_RUN_STATUSES = new Set([
  "complete",
  "ready_for_next_step",
  "blocked",
]);
// Keep current explicit picker IDs, not just the Google models. Historical
// model names below still migrate for existing older workspaces.
const VALID_MODELS = new Set(listWorkAgentModels().map(({ id }) => id));
const LEGACY_MODEL_MIGRATIONS = new Map([
  ...[
    "gpt-5.6-sol",
    "gpt-5.6-terra",
    "gpt-5.6-luna",
    "gpt-4.1-mini",
    "claude-haiku-4-5-20251001",
    "claude-sonnet-5-5",
    "claude-opus-5-5",
    "gemini-2.5-flash-lite",
    "gemini-2.5-flash",
    "grok-3-mini",
    "grok-4.5",
    "vertex-gpt-oss-120b",
    "vertex-glm-5.2",
  ].map((model) => [model, "vertex-gemini-2.5-flash"]),
]);
const VALID_MEMORY_MODES = new Set(["confirm", "disabled", "automatic"]);

const DEFAULT_AGENTS = Object.freeze([
  Object.freeze({
    id: "synchron-builder",
    name: "Изпълни",
    role: "builder",
    model: "auto",
    purpose: "Подготвя реален резултат и показва какво е проверено.",
    engine: "novarium",
  }),
  Object.freeze({
    id: "research-agent",
    name: "Проучи",
    role: "researcher",
    model: "auto",
    purpose: "Проверява актуални източници и отделя фактите от изводите.",
    engine: "novarium",
  }),
  Object.freeze({
    id: "organizer-agent",
    name: "Организирай",
    role: "organizer",
    model: "auto",
    purpose: "Подрежда задачи и календар, като спира преди външни промени.",
    engine: "novarium",
  }),
  Object.freeze({
    id: "documents-agent",
    name: "Напиши",
    role: "documents",
    model: "auto",
    purpose: "Работи с разрешени файлове, документи и поща.",
    engine: "novarium",
  }),
  Object.freeze({
    id: "codex-agent",
    name: "Код",
    role: "coder",
    model: "auto",
    purpose:
      "Claude анализира кода в изолирана област без запис и без интернет.",
    engine: "codex",
  }),
]);

export class WorkspaceStateError extends Error {
  constructor(message, status = 503, code = "WORKSPACE_STATE_UNAVAILABLE") {
    super(message);
    this.name = "WorkspaceStateError";
    this.status = status;
    this.code = code;
  }
}

function cleanText(value, maxLength) {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .trim()
    .slice(0, maxLength);
}

function normalizeAgentModel(value) {
  const migrated = LEGACY_MODEL_MIGRATIONS.get(value) || value;
  return VALID_MODELS.has(migrated) ? migrated : "auto";
}

function cleanId(value, fallback) {
  const id = cleanText(value, 80).replace(/[^a-z0-9:_-]/giu, "-");
  return id || fallback;
}

function normalizeProjectRun(value, timestamp) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const summary = cleanText(value.summary, 4000);
  const nextStep = cleanText(value.nextStep, 1200);
  if (!summary && !nextStep) return null;
  return {
    sequence: Math.max(
      0,
      Math.min(Number.parseInt(value.sequence, 10) || 0, 999999),
    ),
    status: VALID_RUN_STATUSES.has(value.status)
      ? value.status
      : "ready_for_next_step",
    summary,
    evidence: (Array.isArray(value.evidence) ? value.evidence : [])
      .slice(0, 8)
      .map((item) => cleanText(item, 500))
      .filter(Boolean),
    nextStep,
    needsUserDecision: value.needsUserDecision === true,
    codeChanged: false,
    updatedAt: cleanText(value.updatedAt, 40) || timestamp,
  };
}

function normalizeProjectDecisions(value, timestamp) {
  return (Array.isArray(value) ? value : [])
    .slice(0, 20)
    .map((item) => ({
      text: cleanText(typeof item === "string" ? item : item?.text, 500),
      createdAt: cleanText(item?.createdAt, 40) || timestamp,
    }))
    .filter((item) => item.text);
}

function normalizeProjectResources(value) {
  return (Array.isArray(value) ? value : [])
    .slice(0, 30)
    .map((item) => {
      const url = cleanText(item?.url, 1000);
      let safeUrl = "";
      try {
        const parsed = new URL(url);
        if (parsed.protocol === "https:") safeUrl = parsed.href;
      } catch {
        safeUrl = "";
      }
      return {
        label: cleanText(item?.label, 120) || "Ресурс",
        url: safeUrl,
        type: item?.type === "file" ? "file" : "link",
      };
    })
    .filter((item) => item.url);
}

function normalizeReferenceIds(value, limit) {
  return (Array.isArray(value) ? value : [])
    .slice(0, limit)
    .map((item) => cleanText(item, 80))
    .filter((item) => /^[a-z0-9][a-z0-9:_-]{0,79}$/iu.test(item));
}

function defaultWorkspaceState(now = new Date().toISOString()) {
  return {
    version: WORKSPACE_VERSION,
    mode: "chat",
    activeProjectId: "starter-project",
    activeAgentId: "synchron-builder",
    projects: [
      {
        id: "starter-project",
        name: "Първи проект",
        objective: "",
        status: "ready",
        updatedAt: now,
        run: null,
        decisions: [],
        resources: [],
        toolIds: [],
        conversationIds: [],
      },
    ],
    agents: DEFAULT_AGENTS.map((agent) => ({ ...agent })),
    activities: [],
    preferences: {
      memoryMode: "confirm",
    },
  };
}

export function normalizeWorkspaceState(value, { now } = {}) {
  const timestamp = now || new Date().toISOString();
  const fallback = defaultWorkspaceState(timestamp);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return fallback;
  }

  const projects = Array.isArray(value.projects)
    ? value.projects.slice(0, 20).map((project, index) => ({
        id: cleanId(project?.id, `project-${index + 1}`),
        name: cleanText(project?.name, 80) || "Проект",
        objective: cleanText(project?.objective, 600),
        status: VALID_STATUSES.has(project?.status) ? project.status : "ready",
        updatedAt: cleanText(project?.updatedAt, 40) || timestamp,
        run: normalizeProjectRun(project?.run, timestamp),
        decisions: normalizeProjectDecisions(project?.decisions, timestamp),
        resources: normalizeProjectResources(project?.resources),
        toolIds: normalizeReferenceIds(project?.toolIds, 20),
        conversationIds: normalizeReferenceIds(project?.conversationIds, 50),
      }))
    : fallback.projects;
  const agents = Array.isArray(value.agents)
    ? value.agents.slice(0, 12).map((agent, index) => ({
        id: cleanId(agent?.id, `agent-${index + 1}`),
        name: cleanText(agent?.name, 50) || "Личен агент",
        role: VALID_ROLES.has(agent?.role) ? agent.role : "general",
        model: normalizeAgentModel(agent?.model),
        purpose: cleanText(agent?.purpose, 400),
        engine: VALID_ENGINES.has(agent?.engine) ? agent.engine : "novarium",
      }))
    : fallback.agents;
  const activities = Array.isArray(value.activities)
    ? value.activities.slice(0, 40).map((activity, index) => ({
        id: cleanId(activity?.id || activity?.taskId, `activity-${index + 1}`),
        projectId: cleanId(activity?.projectId, ""),
        status: VALID_STATUSES.has(activity?.status)
          ? activity.status
          : "ready",
        message: cleanText(activity?.message, 240),
        verified: activity?.verified === true,
        updatedAt: cleanText(activity?.updatedAt, 40) || timestamp,
      }))
    : [];
  const preferences = {
    memoryMode: VALID_MEMORY_MODES.has(value.preferences?.memoryMode)
      ? value.preferences.memoryMode
      : "confirm",
  };

  if (!projects.length) projects.push(...fallback.projects);
  if (!agents.length) agents.push(...fallback.agents);
  if (!agents.some((agent) => agent.engine === "codex") && agents.length < 12) {
    agents.push(fallback.agents.find((agent) => agent.engine === "codex"));
  }
  if ((Number.parseInt(value.version, 10) || 0) < WORKSPACE_VERSION) {
    for (const defaultAgent of fallback.agents) {
      if (agents.length >= 12) break;
      if (!agents.some((agent) => agent.id === defaultAgent.id)) {
        agents.push({ ...defaultAgent });
      }
    }
    for (const defaultAgent of fallback.agents) {
      const existing = agents.find((agent) => agent.id === defaultAgent.id);
      if (existing) {
        Object.assign(existing, {
          name: defaultAgent.name,
          role: defaultAgent.role,
          model: defaultAgent.model,
          purpose: defaultAgent.purpose,
          engine: defaultAgent.engine,
        });
      }
    }
  }

  const activeProjectId = projects.some(
    (project) => project.id === value.activeProjectId,
  )
    ? value.activeProjectId
    : projects[0].id;
  const activeAgentId = agents.some((agent) => agent.id === value.activeAgentId)
    ? value.activeAgentId
    : agents[0].id;
  return {
    version: WORKSPACE_VERSION,
    mode: VALID_MODES.has(value.mode) ? value.mode : "chat",
    activeProjectId,
    activeAgentId,
    projects,
    agents,
    activities,
    preferences,
  };
}

export function workspaceDocumentId(ownerId) {
  const owner = cleanText(ownerId, 200);
  if (!owner) {
    throw new WorkspaceStateError(
      "Липсва проверен потребител за работната област.",
      401,
      "WORKSPACE_OWNER_REQUIRED",
    );
  }
  return createHash("sha256")
    .update("synchron-workspace-state-v1\0")
    .update(owner)
    .digest("hex");
}

function getFirestoreStore(env = process.env) {
  if (firestoreStoreOverride) return firestoreStoreOverride;
  const configuration = [
    env.GOOGLE_CLOUD_PROJECT,
    env.GCLOUD_PROJECT,
    env.GCP_PROJECT_ID,
    env.FIRESTORE_DATABASE_ID,
    env.FIRESTORE_WORKSPACE_COLLECTION,
  ].join("\0");
  if (!firestoreStore || firestoreConfiguration !== configuration) {
    firestoreStore = createFirestoreWorkspaceStore({ env });
    firestoreConfiguration = configuration;
  }
  return firestoreStore;
}

// `client` is an optional Firestore-style store ({ get, set, delete }) for
// tests; production uses the Firestore collection.
function workspaceStore({ client, env = process.env }) {
  if (client) return client;
  if (!resolvePersistenceBackend(env)) {
    throw new WorkspaceStateError(
      "Работната област има невалидна storage конфигурация.",
      503,
      "WORKSPACE_STORAGE_UNAVAILABLE",
    );
  }
  return getFirestoreStore(env);
}

function statusCode(error) {
  return error?.statusCode || error?.meta?.statusCode || error?.status;
}

export async function loadWorkspaceState(
  ownerId,
  { client, env = process.env } = {},
) {
  const documentId = workspaceDocumentId(ownerId);
  try {
    const document = await workspaceStore({ client, env }).get(documentId);
    if (!document) {
      return {
        state: normalizeWorkspaceState(null),
        persisted: false,
        updatedAt: null,
      };
    }
    return {
      state: normalizeWorkspaceState(document.data?.state),
      persisted: true,
      updatedAt: document.data?.updatedAt || null,
    };
  } catch (error) {
    if (statusCode(error) === 404) {
      return {
        state: normalizeWorkspaceState(null),
        persisted: false,
        updatedAt: null,
      };
    }
    if (error instanceof WorkspaceStateError) throw error;
    throw new WorkspaceStateError(
      "Работната област не можа да бъде заредена.",
      503,
      "WORKSPACE_LOAD_FAILED",
    );
  }
}

export async function saveWorkspaceState(
  ownerId,
  value,
  { client, env = process.env, now, preserveMemoryMode = false } = {},
) {
  if (preserveMemoryMode) {
    return mergeWorkspaceDocument(ownerId, { client, env, now }, (data, timestamp) => ({
      ...data,
      state: normalizeWorkspaceState({
        ...value,
        preferences: { memoryMode: normalizeWorkspaceState(data?.state).preferences.memoryMode },
      }, { now: timestamp }),
    }));
  }
  const documentId = workspaceDocumentId(ownerId);
  const updatedAt = now || new Date().toISOString();
  const state = normalizeWorkspaceState(value, { now: updatedAt });
  try {
    await workspaceStore({ client, env }).set(documentId, {
      schemaVersion: 2,
      ownerHash: documentId,
      state,
      updatedAt,
    });
  } catch (error) {
    if (error instanceof WorkspaceStateError) throw error;
    throw new WorkspaceStateError(
      "Работната област не можа да бъде запазена.",
      503,
      "WORKSPACE_SAVE_FAILED",
    );
  }
  return { state, persisted: true, updatedAt };
}

// Atomic read/merge/write: a stale consumer preference update may not erase
// a concurrent owner project save, and the owner project save does not restore
// a stale memory setting. Never fall back to an unconditional write.
async function mergeWorkspaceDocument(ownerId, { client, env = process.env, now } = {}, update) {
  const documentId = workspaceDocumentId(ownerId);
  const store = workspaceStore({ client, env });
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const document = await store.get(documentId, { includeMetadata: true });
      if (document && !document.updateTime) {
        throw new WorkspaceStateError("Версията на работната област не е достъпна.", 503, "WORKSPACE_VERSION_UNAVAILABLE");
      }
      const updatedAt = now || new Date().toISOString();
      const data = update(document?.data || {}, updatedAt);
      await store.set(documentId, {
        ...data,
        schemaVersion: 2,
        ownerHash: documentId,
        updatedAt,
      }, document ? { updateTime: document.updateTime } : { createOnly: true });
      return { state: data.state, persisted: true, updatedAt };
    } catch (error) {
      if (error instanceof WorkspaceStateError) throw error;
      if (["FAILED_PRECONDITION", "ALREADY_EXISTS", "ABORTED"].includes(error?.upstreamErrorStatus) || [409, 412].includes(error?.upstreamStatus)) {
        continue;
      }
      throw new WorkspaceStateError("Настройката не можа да бъде запазена.", 503, "WORKSPACE_SAVE_FAILED");
    }
  }
  throw new WorkspaceStateError("Работната област беше променена едновременно. Опитай пак.", 409, "WORKSPACE_UPDATE_CONFLICT");
}
export function workspacePreferenceView(result) {
  return {
    state: { preferences: { memoryMode: VALID_MEMORY_MODES.has(result?.state?.preferences?.memoryMode) ? result.state.preferences.memoryMode : "confirm" } },
    persisted: result?.persisted === true,
    updatedAt: result?.updatedAt || null,
  };
}

export async function saveWorkspaceMemoryMode(ownerId, mode, options = {}) {
  if (!VALID_MEMORY_MODES.has(mode)) {
    throw new WorkspaceStateError("Невалидна настройка на паметта.", 400, "WORKSPACE_PREFERENCE_INVALID");
  }
  return workspacePreferenceView(await mergeWorkspaceDocument(ownerId, options, (data, timestamp) => {
    const state = data.state && typeof data.state === "object" && !Array.isArray(data.state)
      ? data.state : normalizeWorkspaceState(null, { now: timestamp });
    return { ...data, state: { ...state, preferences: { ...state.preferences, memoryMode: mode } } };
  }));
}

export async function deleteWorkspaceState(
  ownerId,
  { client, env = process.env } = {},
) {
  const documentId = workspaceDocumentId(ownerId);
  await workspaceStore({ client, env }).delete(documentId);
  return true;
}
