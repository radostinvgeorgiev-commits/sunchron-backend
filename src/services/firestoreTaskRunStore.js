import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import {
  deleteAllOwnerDocuments,
  listAllOwnerDocuments,
} from "./firestoreTaskStore.js";

const DEFAULT_COLLECTION = "synchron-task-runs-v1";

function collectionName(env) {
  const value = String(
    env.FIRESTORE_TASK_RUN_COLLECTION || DEFAULT_COLLECTION,
  ).trim();
  if (!/^[A-Za-z0-9_-]{1,120}$/u.test(value)) {
    const error = new Error("Невалидна Firestore task-run collection.");
    error.code = "TASK_RUN_STORAGE_UNAVAILABLE";
    error.status = 503;
    throw error;
  }
  return value;
}

export function createFirestoreTaskRunStore({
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
    listByOwner(ownerHash, limit = 100) {
      return store.queryEqual(
        collection,
        "ownerHash",
        ownerHash,
        Math.min(Math.max(Number(limit) || 1, 1), 1_000),
      );
    },
    // The data download: every run, also past the 1000 of listByOwner.
    listAllByOwner(ownerHash) {
      return listAllOwnerDocuments(store, collection, ownerHash);
    },
    // Account deletion: every run of the owner; returns how many went.
    // Server records kept beside the runs carry serviceOwnerHash, so that they
    // never take a place in a query for runs; they go with the account too.
    async deleteByOwner(ownerHash) {
      const runs = await deleteAllOwnerDocuments(store, collection, ownerHash);
      await deleteAllOwnerDocuments(store, collection, ownerHash, "serviceOwnerHash");
      return runs;
    },
  });
}
