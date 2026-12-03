import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";

const DEFAULT_CONFIRMATION_COLLECTION = "synchron-confirmations-v1";
const DEFAULT_AUDIT_COLLECTION = "synchron-action-audit-v1";
const AUDIT_PARTITION = "synchron-audit";
const MAX_AUDIT_SCAN_DOCUMENTS = 1_000;

function isMissingAuditIndexError(error) {
  return (
    error?.code === "FIRESTORE_UNAVAILABLE" &&
    ["FAILED_PRECONDITION", "FAILED_PRECONDITION_ERROR"].includes(
      String(error.upstreamErrorStatus || "")
        .trim()
        .toUpperCase(),
    )
  );
}

function cleanCollection(value, label) {
  const clean = String(value || "").trim();
  if (!/^[A-Za-z0-9_-]{1,120}$/u.test(clean)) {
    const error = new Error(`Невалиден ${label}.`);
    error.code = "FIRESTORE_NOT_CONFIGURED";
    error.status = 503;
    throw error;
  }
  return clean;
}

function cleanOwnerId(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function belongsToOwner(entry, ownerId) {
  if (!ownerId) return true;
  return entry?.ownerId === ownerId || entry?.sessionId === ownerId;
}

export function createFirestoreOperationalStore({
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  documentStore,
} = {}) {
  const store =
    documentStore || createFirestoreDocumentStore({ env, fetchImpl, now });
  const confirmationCollection = cleanCollection(
    env.FIRESTORE_CONFIRMATION_COLLECTION || DEFAULT_CONFIRMATION_COLLECTION,
    "Firestore confirmation collection",
  );
  const auditCollection = cleanCollection(
    env.FIRESTORE_AUDIT_COLLECTION || DEFAULT_AUDIT_COLLECTION,
    "Firestore audit collection",
  );

  return Object.freeze({
    backend: "firestore",
    saveConfirmation(id, data) {
      return store.set(confirmationCollection, id, data);
    },
    getConfirmation(id) {
      return store.get(confirmationCollection, id);
    },
    async deleteConfirmation(id) {
      const existing = await store.get(confirmationCollection, id);
      if (!existing) return false;
      await store.delete(confirmationCollection, id, { mustExist: true });
      return true;
    },
    // Stored pending actions made before `before` (an ISO time) can no longer
    // be used; up to `limit` of them are removed. Only the plain time the
    // record was saved is read, never its encrypted content.
    async removeStaleConfirmations(before, limit = 50) {
      const stale = await store.query(confirmationCollection, {
        filters: [{ field: "updatedAt", op: "LESS_THAN", value: before }],
        limit,
      });
      await Promise.all(stale.map(({ id }) => store.delete(confirmationCollection, id)));
      return stale.length;
    },
    saveAuditEntry(id, data) {
      return store.set(auditCollection, id, {
        ...data,
        firestorePartition: AUDIT_PARTITION,
      });
    },
    async listAuditEntries(limit = 50, ownerId = null) {
      const safeLimit = Math.min(Math.max(Number(limit) || 1, 1), 100);
      const owner = cleanOwnerId(ownerId);
      let entries;
      try {
        if (owner) {
          const [ownerEntries, sessionEntries] = await Promise.all([
            store.queryEqual(auditCollection, "ownerId", owner, safeLimit, {
              orderBy: { field: "timestamp", direction: "DESCENDING" },
            }),
            store.queryEqual(auditCollection, "sessionId", owner, safeLimit, {
              orderBy: { field: "timestamp", direction: "DESCENDING" },
            }),
          ]);
          entries = [...ownerEntries, ...sessionEntries];
        } else {
          entries = await store.queryEqual(
            auditCollection,
            "firestorePartition",
            AUDIT_PARTITION,
            safeLimit,
            {
              orderBy: { field: "timestamp", direction: "DESCENDING" },
            },
          );
        }
      } catch (error) {
        if (!isMissingAuditIndexError(error)) throw error;

        // A missing composite index must not make the read-only audit MCP
        // capability unavailable. A range on timestamp ordered by timestamp
        // uses the automatic single-field index, so the newest entries still
        // come first (an unordered read returns them by random id); the
        // partition is checked here. The index in firestore.indexes.json is
        // still preferred.
        entries = (
          await store.query(auditCollection, {
            filters: [{ field: "timestamp", op: "GREATER_THAN", value: "" }],
            orderBy: { field: "timestamp", direction: "DESCENDING" },
            limit: MAX_AUDIT_SCAN_DOCUMENTS,
          })
        ).filter(
          ({ data }) =>
            data?.firestorePartition === AUDIT_PARTITION &&
            belongsToOwner(data, owner),
        );
      }

      return entries
        .filter(({ data }) => data?.firestorePartition === AUDIT_PARTITION)
        .filter(
          (entry, index, list) =>
            list.findIndex((other) => other?.id === entry?.id) === index,
        )
        .map(({ data }) => {
          const { firestorePartition: _partition, ...entry } = data;
          return entry;
        })
        .filter((entry) => belongsToOwner(entry, owner))
        .sort((left, right) =>
          String(right.timestamp || "").localeCompare(
            String(left.timestamp || ""),
          ),
        )
        .slice(0, safeLimit);
    },
  });
}
