import { createHash } from "node:crypto";
import { resolvePersistenceBackend } from "../config/memoryBackend.js";
import { logSafeError } from "../utils/safeLogging.js";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import {
  buildCognitiveMemoryMetadata,
  inferCognitiveMemoryKind,
  normalizeCognitiveSourceRefs,
} from "./cognitiveMemoryRecord.js";
import {
  normalizeProfileMemoryDraft,
  saveProfileMemory,
} from "./memoryService.js";
import { assertMemoryWriteAllowed } from "./memoryWriteConfirmationService.js";
import { loadWorkspaceState } from "./workspaceStateService.js";

// Memory inbox: AI assistants (Claude, ChatGPT, the NovariumAI chat) suggest
// facts; nothing reaches permanent memory until the owner approves it on the
// site. Suggestions wait up to 30 days, then they are deleted.

export const MEMORY_SUGGESTION_COLLECTION = "synchron-memory-suggestions-v1";
export const MEMORY_SUGGESTION_TTL_MS = 30 * 86_400_000;
export const MAX_PENDING_SUGGESTIONS = 100;
// A query returns up to 1000 documents and a commit takes up to 500 writes,
// so deletions go one page of 500 at a time.
const DELETE_PAGE_SIZE = 500;
const SOURCES = new Set(["claude", "chatgpt", "gemini", "novarium", "other"]);

export class MemorySuggestionError extends Error {
  constructor(message, status = 400, code = "MEMORY_SUGGESTION_INVALID") {
    super(message);
    this.name = "MemorySuggestionError";
    this.status = status;
    this.code = code;
  }
}

let storeOverride = null;
let runtimeStore = null;

export function setMemorySuggestionStoreForTests(store) {
  storeOverride = store;
}

function store(env) {
  if (storeOverride) return storeOverride;
  if (resolvePersistenceBackend(env) !== "firestore") {
    throw new MemorySuggestionError(
      "Входящите предложения временно не са достъпни.",
      503,
      "MEMORY_SUGGESTIONS_UNAVAILABLE",
    );
  }
  return (runtimeStore ||= createFirestoreDocumentStore({ env }));
}

function suggestionId(
  ownerId,
  fact,
  scope,
  kind = "suggestion",
  projectId = "",
) {
  const key = projectId
    ? `${ownerId}\u0000${scope}\u0000${projectId}\u0000${kind}\u0000${fact.toLowerCase()}`
    : `${ownerId}\u0000${scope}\u0000${kind}\u0000${fact.toLowerCase()}`;
  return createHash("sha256")
    .update(key)
    .digest("hex")
    .slice(0, 40);
}

function cleanOwner(ownerId) {
  const value = typeof ownerId === "string" ? ownerId.trim() : "";
  if (!value) {
    throw new MemorySuggestionError(
      "Липсва профил.",
      401,
      "AUTH_REQUIRED",
    );
  }
  return value;
}

function publicSuggestion(document) {
  const data = document.data || {};
  return {
    id: document.id,
    fact: data.fact,
    scope: data.scope,
    source: data.source,
    kind: data.kind || "suggestion",
    layer: data.layer || null,
    memoryKind: data.memoryKind || null,
    status: data.status || "proposed",
    confidence: data.confidence || "inferred",
    reason: data.reason || "",
    relatedMemoryIds: Array.isArray(data.relatedMemoryIds)
      ? data.relatedMemoryIds.slice(0, 5).map(String)
      : [],
    relatedFacts: Array.isArray(data.relatedFacts)
      ? data.relatedFacts.slice(0, 5).map((value) => String(value).slice(0, 500))
      : [],
    sourceRefs: Array.isArray(data.sourceRefs)
      ? data.sourceRefs.slice(0, 8)
      : [],
    confirmedAt: data.confirmedAt || null,
    projectId: data.projectId ? String(data.projectId).slice(0, 160) : null,
    createdAt: data.createdAt,
  };
}

// Deletes for the suggestions whose 30 days were over before `time`.
// suggestMemory always writes expiresAt with toISOString, so the text order
// the database compares is the time order; the parse here keeps anything
// else. Each delete names the version that was read, so the same fact
// suggested again meanwhile (same id, new 30 days) stays: the commit fails.
function expiredDeletes(documents, time) {
  return documents
    .filter(
      (document) =>
        document.updateTime && Date.parse(document.data?.expiresAt) < time,
    )
    .map(({ id, updateTime }) => ({
      type: "delete",
      collection: MEMORY_SUGGESTION_COLLECTION,
      id,
      updateTime,
    }));
}

export async function listMemorySuggestions(
  ownerId,
  { env = process.env, now = Date.now, projectId } = {},
) {
  const owner = cleanOwner(ownerId);
  const projectFiltered = projectId !== undefined && projectId !== null;
  const cleanProjectId = String(projectId || "").trim().slice(0, 160);
  const db = store(env);
  const documents = await db.queryEqual(
    MEMORY_SUGGESTION_COLLECTION,
    "ownerId",
    owner,
    MAX_PENDING_SUGGESTIONS * 2,
    { includeMetadata: true },
  );
  const current = now();
  // Best effort, in the background: the expired suggestions this list hides
  // are deleted. A failure never reaches the list; the site-wide cleanup
  // (removeExpiredMemorySuggestions) removes whatever is left.
  const expired = expiredDeletes(
    documents.filter((document) => document.data?.ownerId === owner),
    current,
  );
  if (expired.length) {
    Promise.resolve()
      .then(() => db.commitOperations(expired))
      .catch(() => {});
  }
  return documents
    .filter(
      (document) =>
        document.data?.ownerId === owner &&
        (!projectFiltered ||
          String(document.data?.projectId || "").trim() === cleanProjectId) &&
        Date.parse(document.data?.expiresAt || "") > current,
    )
    .sort((a, b) =>
      String(b.data?.createdAt || "").localeCompare(
        String(a.data?.createdAt || ""),
      ),
    )
    .slice(0, MAX_PENDING_SUGGESTIONS)
    .map(publicSuggestion);
}

export async function suggestMemory(
  {
    ownerId,
    fact,
    scope = "personal",
    source = "other",
    kind = "suggestion",
    reason = "",
    relatedMemoryIds = [],
    relatedFacts = [],
    sourceRefs = [],
    projectId = "",
    layer = "",
    memoryKind = "",
  },
  { env = process.env, now = Date.now } = {},
) {
  const owner = cleanOwner(ownerId);
  let draft;
  try {
    draft = normalizeProfileMemoryDraft(fact, scope);
  } catch (error) {
    throw new MemorySuggestionError(
      error.message || "Невалиден факт.",
      400,
      "MEMORY_SUGGESTION_INVALID",
    );
  }
  const cleanSource = SOURCES.has(source) ? source : "other";
  const cleanProjectId = String(projectId || "").trim().slice(0, 160);
  const cleanLayer = ["episodic", "semantic", "procedural"].includes(layer)
    ? layer
    : "";
  const cleanMemoryKind = [
    "fact",
    "relation",
    "decision",
    "goal",
    "event",
    "attempt",
    "outcome",
    "rule",
    "preference",
    "style",
    "lesson",
  ].includes(memoryKind)
    ? memoryKind
    : "";
  const normalizedSourceRefs = normalizeCognitiveSourceRefs(sourceRefs);
  const inferredKind = inferCognitiveMemoryKind({ fact: draft.fact });
  const proceduralProposal =
    cleanLayer === "procedural" ||
    ["rule", "preference", "style", "lesson"].includes(cleanMemoryKind) ||
    ["rule", "preference", "style", "lesson"].includes(inferredKind);
  const proposalMetadata = buildCognitiveMemoryMetadata({
    fact: draft.fact,
    source: cleanSource,
    sourceRefs: normalizedSourceRefs,
    ...(cleanLayer ? { layer: cleanLayer } : {}),
    ...(cleanMemoryKind ? { kind: cleanMemoryKind } : {}),
    recordType: ["claude", "chatgpt", "gemini", "other"].includes(cleanSource)
      ? "conversation"
      : "profile",
  });
  if (
    proceduralProposal &&
    (!normalizedSourceRefs.length ||
      ((cleanLayer === "procedural" ||
        ["rule", "preference", "style", "lesson"].includes(cleanMemoryKind)) &&
        proposalMetadata.externalData))
  ) {
    throw new MemorySuggestionError(
      "Процедурното предложение изисква вътрешен проверим източник.",
      400,
      "MEMORY_SUGGESTION_SOURCE_REQUIRED",
    );
  }
  const pending = await listMemorySuggestions(owner, { env, now });
  const id = suggestionId(
    owner,
    draft.fact,
    draft.scope,
    ["suggestion", "conflict"].includes(kind) ? kind : "suggestion",
    cleanProjectId,
  );
  const existing = pending.find((item) => item.id === id);
  if (existing) return { ...existing, duplicate: true };
  if (pending.length >= MAX_PENDING_SUGGESTIONS) {
    throw new MemorySuggestionError(
      "Входящите са пълни. Прегледай чакащите предложения в NovariumAI.",
      429,
      "MEMORY_SUGGESTIONS_FULL",
    );
  }
  const createdAt = new Date(now()).toISOString();
  const cleanKind = ["suggestion", "conflict"].includes(kind)
    ? kind
    : "suggestion";
  const data = {
    ownerId: owner,
    fact: draft.fact,
    scope: draft.scope,
    source: cleanSource,
    kind: cleanKind,
    reason: String(reason || "")
      .replace(/[\u0000-\u001f\u007f]/gu, " ")
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, 500),
    relatedMemoryIds: [
      ...new Set(
        (Array.isArray(relatedMemoryIds) ? relatedMemoryIds : [])
          .map((value) => String(value || "").slice(0, 200))
          .filter(Boolean),
      ),
    ].slice(0, 5),
    relatedFacts: [
      ...new Set(
        (Array.isArray(relatedFacts) ? relatedFacts : [])
          .map((value) => String(value || "").replace(/\s+/gu, " ").trim().slice(0, 500))
          .filter(Boolean),
      ),
    ].slice(0, 5),
    sourceRefs: normalizedSourceRefs,
    ...(cleanLayer
      ? { layer: cleanLayer }
      : proceduralProposal && !proposalMetadata.externalData
        ? { layer: "procedural" }
        : {}),
    ...(cleanMemoryKind
      ? { memoryKind: cleanMemoryKind }
      : proceduralProposal && !proposalMetadata.externalData
        ? { memoryKind: inferredKind }
        : {}),
    status: "proposed",
    confidence: "inferred",
    ...(cleanProjectId ? { projectId: cleanProjectId } : {}),
    createdAt,
    expiresAt: new Date(now() + MEMORY_SUGGESTION_TTL_MS).toISOString(),
  };
  await store(env).set(MEMORY_SUGGESTION_COLLECTION, id, data);
  return publicSuggestion({ id, data });
}

async function ownedSuggestion(owner, id, env) {
  const cleanId = typeof id === "string" ? id.trim() : "";
  if (!/^[a-f0-9]{40}$/u.test(cleanId)) {
    throw new MemorySuggestionError("Невалидно предложение.");
  }
  const document = await store(env).get(MEMORY_SUGGESTION_COLLECTION, cleanId);
  if (!document || document.data?.ownerId !== owner) {
    throw new MemorySuggestionError(
      "Предложението не е намерено.",
      404,
      "MEMORY_SUGGESTION_NOT_FOUND",
    );
  }
  return { id: cleanId, data: document.data };
}

export async function approveMemorySuggestion(
  { ownerId, id, fact },
  {
    env = process.env,
    saveMemory = saveProfileMemory,
    loadWorkspace = loadWorkspaceState,
  } = {},
) {
  const owner = cleanOwner(ownerId);
  const suggestion = await ownedSuggestion(owner, id, env);
  await assertMemoryWriteAllowed(owner, loadWorkspace, env);
  const finalFact =
    typeof fact === "string" && fact.trim() ? fact : suggestion.data.fact;
  const saveOptions = {
    supersedeIds: Array.isArray(suggestion.data.relatedMemoryIds)
      ? suggestion.data.relatedMemoryIds
      : [],
    sourceRefs: Array.isArray(suggestion.data.sourceRefs)
      ? suggestion.data.sourceRefs
      : [],
    ...(suggestion.data.projectId
      ? { projectId: String(suggestion.data.projectId).slice(0, 160) }
      : {}),
    ...(suggestion.data.layer ? { layer: suggestion.data.layer } : {}),
    ...(suggestion.data.memoryKind
      ? { kind: suggestion.data.memoryKind }
      : {}),
  };
  const saved =
    saveOptions.supersedeIds.length ||
    saveOptions.sourceRefs.length ||
    saveOptions.projectId
      ? await saveMemory(
          finalFact,
          `inbox-approved:${suggestion.data.source || "other"}`,
          suggestion.data.scope,
          owner,
          saveOptions,
        )
      : await saveMemory(
          finalFact,
          `inbox-approved:${suggestion.data.source || "other"}`,
          suggestion.data.scope,
          owner,
        );
  await store(env).delete(MEMORY_SUGGESTION_COLLECTION, suggestion.id);
  return { approved: true, memory: saved };
}

export async function dismissMemorySuggestion(
  { ownerId, id },
  { env = process.env } = {},
) {
  const owner = cleanOwner(ownerId);
  const suggestion = await ownedSuggestion(owner, id, env);
  await store(env).delete(MEMORY_SUGGESTION_COLLECTION, suggestion.id);
  return { dismissed: true };
}

// Account deletion: every suggestion of the person, expired or not; returns
// how many went. Each round deletes what one query finds in one commit,
// until a query finds less than a page.
export async function deleteAllMemorySuggestions(
  ownerId,
  { env = process.env } = {},
) {
  const owner = cleanOwner(ownerId);
  const db = store(env);
  let deleted = 0;
  for (;;) {
    const page = await db.queryEqual(
      MEMORY_SUGGESTION_COLLECTION,
      "ownerId",
      owner,
      DELETE_PAGE_SIZE,
    );
    if (page.length) {
      await db.commitOperations(
        page.map(({ id }) => ({
          type: "delete",
          collection: MEMORY_SUGGESTION_COLLECTION,
          id,
        })),
      );
    }
    deleted += page.length;
    if (page.length < DELETE_PAGE_SIZE) return deleted;
  }
}

// Site-wide cleanup for the server to run from time to time: deletes up to
// `limit` suggestions whose 30 days were over before `now` and returns how
// many went; while it returns `limit`, more may be waiting. Never throws: a
// failure is logged and the rest goes at the next run.
export async function removeExpiredMemorySuggestions({
  env = process.env,
  now = Date.now(),
  limit = 50,
} = {}) {
  try {
    const db = store(env);
    const cutoff = new Date(now);
    const found = await db.query(MEMORY_SUGGESTION_COLLECTION, {
      filters: [
        { field: "expiresAt", op: "LESS_THAN", value: cutoff.toISOString() },
      ],
      limit: Math.min(
        Math.max(Math.floor(Number(limit)) || 1, 1),
        DELETE_PAGE_SIZE,
      ),
      includeMetadata: true,
    });
    const deletes = expiredDeletes(found, cutoff.getTime());
    if (deletes.length) await db.commitOperations(deletes);
    return deletes.length;
  } catch (error) {
    // Without the suggestion database (local development) nothing is stored.
    if (error?.code !== "MEMORY_SUGGESTIONS_UNAVAILABLE") {
      logSafeError("[Memory inbox] Expired cleanup failure", error);
    }
    return 0;
  }
}
