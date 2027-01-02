import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";

const DEFAULT_COLLECTION = "synchron-tasks-v1";
// A query returns at most 1000 documents and a commit takes at most 500
// writes, so owner-wide reads and deletes go one page of 500 at a time.
const OWNER_PAGE_SIZE = 500;

// Owner-wide reads and deletes take only a full owner hash, so a missing key
// can never match the documents of other people.
function ownerKey(ownerHash) {
  const key = String(ownerHash || "");
  if (!/^[a-f0-9]{64}$/u.test(key)) {
    const error = new Error("Невалиден собственик на задачите.");
    error.code = "TASK_OWNER_INVALID";
    error.status = 400;
    throw error;
  }
  return key;
}

// Every document of one owner, read page by page in id order. The task-run
// store uses it too: both keep the same owner hash.
export async function listAllOwnerDocuments(store, collection, ownerHash) {
  const key = ownerKey(ownerHash);
  const documents = [];
  let startAfterId;
  for (;;) {
    const page = await store.queryEqual(
      collection,
      "ownerHash",
      key,
      OWNER_PAGE_SIZE,
      { orderBy: { field: "__name__", direction: "ASCENDING" }, startAfterId },
    );
    documents.push(...page);
    if (page.length < OWNER_PAGE_SIZE) return documents;
    const nextCursor = page.at(-1)?.id;
    if (!nextCursor || nextCursor === startAfterId) {
      throw new Error(`Firestore ${collection} pagination did not advance.`);
    }
    startAfterId = nextCursor;
  }
}

// Deletes every document of one owner and returns how many went. Each round
// deletes what one query finds, until a query finds less than a page.
export async function deleteAllOwnerDocuments(store, collection, ownerHash, field = "ownerHash") {
  const key = ownerKey(ownerHash);
  let deleted = 0;
  for (;;) {
    const page = await store.queryEqual(
      collection,
      field,
      key,
      OWNER_PAGE_SIZE,
    );
    if (page.length) {
      await store.commitOperations(
        page.map(({ id }) => ({ type: "delete", collection, id })),
      );
    }
    deleted += page.length;
    if (page.length < OWNER_PAGE_SIZE) return deleted;
  }
}

function collectionName(env) {
  const value = String(
    env.FIRESTORE_TASK_COLLECTION || DEFAULT_COLLECTION,
  ).trim();
  if (!/^[A-Za-z0-9_-]{1,120}$/u.test(value)) {
    const error = new Error("Невалидна Firestore task collection.");
    error.code = "TASK_STORAGE_UNAVAILABLE";
    error.status = 503;
    throw error;
  }
  return value;
}

export function createFirestoreTaskStore({
  env = process.env,
  documentStore,
  fetchImpl = globalThis.fetch,
} = {}) {
  const store =
    documentStore || createFirestoreDocumentStore({ env, fetchImpl });
  const collection = collectionName(env);
  return Object.freeze({
    backend: "firestore",
    collection,
    get(id, options) {
      return store.get(collection, id, options);
    },
    set(id, data, options) {
      return store.set(collection, id, data, options);
    },
    listByOwner(ownerHash, limit = 1_000) {
      return store.queryEqual(
        collection,
        "ownerHash",
        ownerHash,
        Math.min(Math.max(Number(limit) || 1, 1), 1_000),
      );
    },
    // The data download: every task, also past the 1000 of listByOwner.
    listAllByOwner(ownerHash) {
      return listAllOwnerDocuments(store, collection, ownerHash);
    },
    // Account deletion: every task of the owner; returns how many went.
    deleteByOwner(ownerHash) {
      return deleteAllOwnerDocuments(store, collection, ownerHash);
    },
  });
}
