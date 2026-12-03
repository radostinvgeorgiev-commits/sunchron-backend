import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";

const DEFAULT_CONFIRMATION_COLLECTION = "synchron-confirmations-v1";
const DEFAULT_AUDIT_COLLECTION = "synchron-action-audit-v1";
const AUDIT_PARTITION = "synchron-audit";
const MAX_AUDIT_SCAN_DOCUMENTS = 1_000;
// A query returns at most 1000 documents and a commit takes at most 500
// writes, so one person's entries are read and deleted one page of 500 at a
// time, in id order (the automatic single-field index serves it).
const AUDIT_PAGE_SIZE = 500;
// The only fields that name a person in an entry; reads and deletes for one
// person match one of them exactly, never by prefix.
const AUDIT_PERSON_FIELDS = new Set(["ownerId", "sessionId", "actor"]);
const MAX_AUDIT_VALUE_LENGTH = 500;

function auditQueryError(message) {
  const error = new Error(message);
  error.code = "AUDIT_INVALID_QUERY";
  error.status = 400;
  return error;
}

function personField(field) {
  if (!AUDIT_PERSON_FIELDS.has(field)) {
    throw auditQueryError("Невалидно поле на журнала.");
  }
  return field;
}

// An empty or partial value could match other people's entries.
function exactPersonValue(value) {
  const clean = typeof value === "string" ? value.trim() : "";
  if (!clean || clean.length > MAX_AUDIT_VALUE_LENGTH) {
    throw auditQueryError("Невалидна стойност за журнала.");
  }
  return clean;
}

function isAuditDocument(document) {
  return document?.data?.firestorePartition === AUDIT_PARTITION;
}

function auditEntryOf(document) {
  const { firestorePartition: _partition, ...entry } = document.data;
  return { ...entry, id: entry.id || document.id };
}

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

  // Visits every entry whose `field` equals `value` exactly, page by page in
  // id order. A page may be deleted during the visit: the next page starts
  // after the last id seen, whether that document is still there or not.
  async function forEachAuditPage(field, value, visit) {
    const column = personField(field);
    const key = exactPersonValue(value);
    let startAfterId;
    for (;;) {
      const page = await store.queryEqual(
        auditCollection,
        column,
        key,
        AUDIT_PAGE_SIZE,
        {
          orderBy: { field: "__name__", direction: "ASCENDING" },
          startAfterId,
        },
      );
      // The query is exact; this check only guards a store that is not.
      await visit(
        page.filter(
          (document) =>
            isAuditDocument(document) && document.data[column] === key,
        ),
      );
      if (page.length < AUDIT_PAGE_SIZE) return;
      const nextCursor = page.at(-1)?.id;
      if (!nextCursor || nextCursor === startAfterId) {
        throw new Error("Firestore audit pagination did not advance.");
      }
      startAfterId = nextCursor;
    }
  }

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
    // Every entry whose ownerId, sessionId or actor equals `value` exactly,
    // also past the 100 of listAuditEntries (the data copy).
    async listAuditEntriesBy(field, value) {
      const entries = [];
      await forEachAuditPage(field, value, (page) => {
        entries.push(...page.map(auditEntryOf));
      });
      return entries;
    },
    // Deletes the entries whose `field` equals `value` exactly and that
    // `shouldDelete` accepts; returns how many went. One commit per page.
    async deleteAuditEntriesBy(field, value, { shouldDelete = () => true } = {}) {
      let deleted = 0;
      await forEachAuditPage(field, value, async (page) => {
        const ids = page
          .filter((document) => shouldDelete(auditEntryOf(document)))
          .map(({ id }) => id);
        if (!ids.length) return;
        await store.commitOperations(
          ids.map((id) => ({ type: "delete", collection: auditCollection, id })),
        );
        deleted += ids.length;
      });
      return deleted;
    },
    // Entries written before `before` (an ISO time) are past their keeping
    // time; up to `limit` of them are removed in one commit. Only the time
    // the entry was written is read (one range filter on timestamp).
    async removeAuditEntriesBefore(before, limit = 50) {
      const cutoff = typeof before === "string" ? before.trim() : "";
      if (!cutoff || !Number.isFinite(Date.parse(cutoff))) {
        throw auditQueryError("Невалидна граница за журнала.");
      }
      const found = await store.query(auditCollection, {
        filters: [{ field: "timestamp", op: "LESS_THAN", value: cutoff }],
        limit: Math.min(Math.max(Number(limit) || 1, 1), AUDIT_PAGE_SIZE),
      });
      const ids = found
        .filter(
          (document) =>
            isAuditDocument(document) &&
            typeof document.data.timestamp === "string" &&
            document.data.timestamp < cutoff,
        )
        .map(({ id }) => id);
      if (ids.length) {
        await store.commitOperations(
          ids.map((id) => ({ type: "delete", collection: auditCollection, id })),
        );
      }
      return ids.length;
    },
  });
}
