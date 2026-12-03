import { createHash, randomUUID } from "node:crypto";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import {
  resolveFirestoreDatabaseId,
  resolveFirestoreProjectId,
} from "../config/memoryBackend.js";
import { normalizeKnowledgeCandidates } from "./knowledgeIngestionService.js";

const DEFAULT_COLLECTION = "synchron-knowledge-v1";
const MAX_CONTEXT_ITEMS = 40;
const MAX_CONTEXT_LENGTH = 12_000;

let firestoreStore = null;
let firestoreConfiguration = null;
let firestoreStoreOverride = null;

export function setFirestoreKnowledgeStoreForTests(store) {
  firestoreStoreOverride = store || null;
  firestoreStore = null;
  firestoreConfiguration = null;
}

function collectionName(env = process.env) {
  const value = String(
    env.FIRESTORE_KNOWLEDGE_COLLECTION || DEFAULT_COLLECTION,
  ).trim();
  if (!/^[A-Za-z0-9_-]{1,120}$/u.test(value)) {
    const error = new Error("Невалидна knowledge колекция.");
    error.code = "FIRESTORE_NOT_CONFIGURED";
    error.status = 503;
    throw error;
  }
  return value;
}

function getFirestoreStoreOrThrow(env = process.env) {
  if (firestoreStoreOverride) return firestoreStoreOverride;
  const configuration = [
    resolveFirestoreProjectId(env),
    resolveFirestoreDatabaseId(env),
    collectionName(env),
  ].join("\0");
  if (!firestoreStore || firestoreConfiguration !== configuration) {
    firestoreStore = createFirestoreDocumentStore({ env });
    firestoreConfiguration = configuration;
  }
  return firestoreStore;
}

function knowledgeId(ownerId, candidate) {
  const owner = String(ownerId || "").trim();
  if (!owner) throw new Error("Липсва собственик на знанието.");
  const fingerprint = createHash("sha256")
    .update(
      `${owner}\0${candidate.sourceId}\0${candidate.text.toLocaleLowerCase("bg-BG")}`,
    )
    .digest("hex")
    .slice(0, 48);
  return `knowledge-${fingerprint}`;
}

function nowIso() {
  return new Date().toISOString();
}

export async function saveApprovedKnowledgeItems({
  ownerId,
  items,
  source = "archive-import-approved",
  store = getFirestoreStoreOrThrow(),
  now = nowIso,
} = {}) {
  const candidates = normalizeKnowledgeCandidates(items);
  const timestamp = now();
  const documents = candidates.map((candidate) => ({
    id: knowledgeId(ownerId, candidate),
    data: {
      ownerId,
      text: candidate.text,
      category: candidate.category,
      scope: candidate.scope,
      sourceId: candidate.sourceId,
      sourceTitle: candidate.sourceTitle,
      sourceType: candidate.sourceType,
      sourceCreatedAt: candidate.sourceCreatedAt || null,
      confidence: candidate.confidence,
      status: "approved",
      source,
      createdAt: timestamp,
      updatedAt: timestamp,
      approvedAt: timestamp,
    },
  }));
  await store.commitOperations(
    documents.map(({ id, data }) => ({
      type: "set",
      collection: collectionName(),
      id,
      data,
    })),
  );
  return Object.freeze(documents.map(({ id, data }) => ({ id, ...data })));
}

export async function listApprovedKnowledge({
  ownerId,
  scope,
  limit = MAX_CONTEXT_ITEMS,
  store = getFirestoreStoreOrThrow(),
} = {}) {
  const documents = await store.queryEqual(
    collectionName(),
    "ownerId",
    ownerId,
    200,
  );
  return documents
    .map((document) => ({ id: document.id, ...document.data }))
    .filter((item) => item.status === "approved")
    .filter((item) => !scope || item.scope === scope)
    .sort((left, right) =>
      String(right.updatedAt || "").localeCompare(String(left.updatedAt || "")),
    )
    .slice(0, Math.min(Math.max(Number(limit) || 1, 1), MAX_CONTEXT_ITEMS));
}

// Approved items stay until the person deletes them with the account. A
// query returns up to 1000 documents and a commit takes up to 500 writes, so
// owner-wide reads and deletes go one page of 500 at a time.
const OWNER_PAGE_SIZE = 500;

// Every field saveApprovedKnowledgeItems writes except the owner key: the
// person's data copy shows each item with all of them.
const EXPORT_FIELDS = Object.freeze([
  "text",
  "category",
  "scope",
  "sourceId",
  "sourceTitle",
  "sourceType",
  "sourceCreatedAt",
  "confidence",
  "status",
  "source",
  "createdAt",
  "updatedAt",
  "approvedAt",
]);

// Owner-wide reads and deletes take the exact owner id the items were saved
// under; an empty one names nobody.
function exactOwnerId(ownerId) {
  if (typeof ownerId !== "string" || !ownerId.trim()) {
    const error = new Error("Липсва собственик на знанието.");
    error.code = "KNOWLEDGE_OWNER_REQUIRED";
    error.status = 400;
    throw error;
  }
  return ownerId;
}

function compareText(left, right) {
  const a = String(left ?? "");
  const b = String(right ?? "");
  return a < b ? -1 : a > b ? 1 : 0;
}

// Hands `visit` each page of the person's items in id order: one equality
// filter on ownerId ordered by document id, which the automatic single-field
// index serves. Only items whose ownerId is exactly the person's are passed.
async function forEachOwnerPage(store, ownerId, visit) {
  const collection = collectionName();
  let startAfterId;
  for (;;) {
    const page = await store.queryEqual(
      collection,
      "ownerId",
      ownerId,
      OWNER_PAGE_SIZE,
      { orderBy: { field: "__name__", direction: "ASCENDING" }, startAfterId },
    );
    const own = page.filter((document) => document?.data?.ownerId === ownerId);
    if (own.length) await visit(own, collection);
    if (page.length < OWNER_PAGE_SIZE) return;
    const nextCursor = page.at(-1)?.id;
    if (!nextCursor || nextCursor === startAfterId) {
      const error = new Error("Архивното знание не може да бъде прочетено.");
      error.code = "KNOWLEDGE_PAGINATION_STALLED";
      error.status = 503;
      throw error;
    }
    startAfterId = nextCursor;
  }
}

// Account deletion: every archive knowledge item of the person, of any
// status, and nothing of anyone else. Deletes page by page, at most 500
// writes per commit, and returns how many items went.
export async function deleteAllApprovedKnowledge(ownerId, { store } = {}) {
  const owner = exactOwnerId(ownerId);
  const db = store || getFirestoreStoreOrThrow();
  let deleted = 0;
  await forEachOwnerPage(db, owner, async (documents, collection) => {
    for (let start = 0; start < documents.length; start += OWNER_PAGE_SIZE) {
      const batch = documents.slice(start, start + OWNER_PAGE_SIZE);
      await db.commitOperations(
        batch.map(({ id }) => ({ type: "delete", collection, id })),
      );
      deleted += batch.length;
    }
  });
  return deleted;
}

// The person's data copy: every archive knowledge item of the person, of any
// status, with all its saved fields except the owner key, oldest first.
export async function listApprovedKnowledgeForExport(ownerId, { store } = {}) {
  const owner = exactOwnerId(ownerId);
  const db = store || getFirestoreStoreOrThrow();
  const items = new Map();
  await forEachOwnerPage(db, owner, (documents) => {
    for (const { id, data } of documents) {
      items.set(id, {
        id,
        ...Object.fromEntries(
          EXPORT_FIELDS.map((field) => [field, data[field] ?? null]),
        ),
      });
    }
  });
  return [...items.values()].sort(
    (left, right) =>
      compareText(left.createdAt, right.createdAt) ||
      compareText(left.id, right.id),
  );
}

export function buildKnowledgeContext(items = []) {
  let remaining = MAX_CONTEXT_LENGTH;
  const approved = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (item?.status && item.status !== "approved") continue;
    const text = typeof item?.text === "string" ? item.text.trim() : "";
    if (!text || remaining <= 0) continue;
    const line = `- [${item.category || "fact"}/${item.scope || "project"}] ${text} (източник: ${item.sourceTitle || item.sourceId || "архив"})`;
    if (line.length > remaining) break;
    approved.push(line);
    remaining -= line.length;
    if (approved.length >= MAX_CONTEXT_ITEMS) break;
  }
  if (!approved.length) return "";
  return [
    "[РАЗРЕШЕНО ЗНАНИЕ ОТ АРХИВА]",
    "Това са одобрени бележки от разговори и документи, не автоматично доказани факти.",
    "Използвай ги само ако са свързани с въпроса. При противоречие посочи източника и попитай Радко.",
    ...approved,
    "[КРАЙ НА АРХИВНОТО ЗНАНИЕ]",
  ].join("\n");
}

// A stand-in for tests that keeps the document store's limits: at most
// `limit` results, id order with a cursor, up to 500 writes per commit.
export function createInMemoryKnowledgeStore() {
  const documents = new Map();
  return {
    async queryEqual(_collection, field, value, limit = 200, options = {}) {
      const byName = options.orderBy?.field === "__name__";
      const descending = options.orderBy?.direction === "DESCENDING";
      if (options.startAfterId && (!byName || descending)) {
        throw new Error("Невалиден Firestore cursor.");
      }
      let rows = [...documents.entries()]
        .filter(([, data]) => data?.[field] === value)
        .map(([id, data]) => ({ id, data: { ...data } }));
      if (byName) {
        rows = rows
          .sort(
            (left, right) =>
              compareText(left.id, right.id) * (descending ? -1 : 1),
          )
          .filter(
            ({ id }) => !options.startAfterId || id > options.startAfterId,
          );
      }
      return rows.slice(0, Math.min(Math.max(Number(limit) || 1, 1), 1_000));
    },
    async commitOperations(operations) {
      if (operations.length > OWNER_PAGE_SIZE) {
        throw new Error("Firestore commit надвишава безопасния лимит.");
      }
      for (const operation of operations) {
        if (operation.type === "set")
          documents.set(operation.id, { ...operation.data });
        if (operation.type === "delete") documents.delete(operation.id);
      }
    },
    async get(_collection, id) {
      const data = documents.get(id);
      return data ? { id, data } : null;
    },
    _documents: documents,
  };
}

export const KNOWLEDGE_CONFIG = Object.freeze({
  collection: DEFAULT_COLLECTION,
  maxContextItems: MAX_CONTEXT_ITEMS,
  maxContextLength: MAX_CONTEXT_LENGTH,
  generatedIdExample: () => `knowledge-${randomUUID()}`,
});
