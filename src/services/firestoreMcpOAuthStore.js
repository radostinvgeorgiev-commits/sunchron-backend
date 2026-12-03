import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";

const DEFAULT_GRANT_COLLECTION = "synchron-mcp-oauth-grants-v1";
const DEFAULT_REPLAY_COLLECTION = "synchron-mcp-oauth-replay-v1";
const MAX_CONCURRENCY_ATTEMPTS = 3;
const MAX_QUERY_DOCUMENTS = 1_000;
const MAX_CLEANUP_DOCUMENTS = 500;
const MAX_COMMIT_WRITES = 500;
// One person's grants are read 500 at a time in id order. The page cap only
// stops a runaway loop: 100,000 grants of one person is far beyond real use.
const OWNER_PAGE_SIZE = 500;
const MAX_OWNER_PAGES = 200;
// The dates that end a grant, for the retention cleanup.
const ENDED_GRANT_FIELDS = Object.freeze(["revokedAt", "expiresAt"]);

function configurationError(message, code = "MCP_OAUTH_STORAGE_UNAVAILABLE") {
  const error = new Error(message);
  error.code = code;
  error.status = 503;
  return error;
}

function ownerRequiredError() {
  const error = new Error("Липсва собственик на MCP OAuth разрешенията.");
  error.code = "MCP_OAUTH_OWNER_REQUIRED";
  error.status = 400;
  return error;
}

function collectionName(value, fallback, label) {
  const collection = String(value || fallback).trim();
  if (!/^[A-Za-z0-9_-]{1,120}$/u.test(collection)) {
    throw configurationError(`Невалидна Firestore ${label} collection.`);
  }
  return collection;
}

export function isFirestoreWriteConflict(error) {
  return (
    [409, 412].includes(Number(error?.upstreamStatus)) ||
    ["ABORTED", "ALREADY_EXISTS", "FAILED_PRECONDITION"].includes(
      String(error?.upstreamErrorStatus || ""),
    )
  );
}

export function isFirestoreAlreadyExists(error) {
  return (
    Number(error?.upstreamStatus) === 409 ||
    String(error?.upstreamErrorStatus || "") === "ALREADY_EXISTS"
  );
}

export function createFirestoreMcpOAuthStore({
  env = process.env,
  documentStore,
  fetchImpl = globalThis.fetch,
} = {}) {
  const store =
    documentStore || createFirestoreDocumentStore({ env, fetchImpl });
  const grantCollection = collectionName(
    env.FIRESTORE_MCP_GRANT_COLLECTION,
    DEFAULT_GRANT_COLLECTION,
    "MCP grant",
  );
  const replayCollection = collectionName(
    env.FIRESTORE_MCP_REPLAY_COLLECTION,
    DEFAULT_REPLAY_COLLECTION,
    "MCP replay",
  );

  async function listGrantDocumentsBySubject(
    subject,
    limit = MAX_QUERY_DOCUMENTS,
  ) {
    return store.queryEqual(
      grantCollection,
      "subject",
      subject,
      Math.min(Math.max(Number(limit) || 1, 1), MAX_QUERY_DOCUMENTS),
      { includeMetadata: true },
    );
  }

  // Every grant document whose `field` is exactly `value`, page by page in
  // id order: one equality filter ordered by __name__, which Firestore's
  // automatic single-field index serves.
  async function listAllGrantDocuments(field, value) {
    const documents = [];
    let startAfterId;
    for (let page = 0; page < MAX_OWNER_PAGES; page += 1) {
      const found = await store.queryEqual(
        grantCollection,
        field,
        value,
        OWNER_PAGE_SIZE,
        {
          orderBy: { field: "__name__", direction: "ASCENDING" },
          startAfterId,
        },
      );
      // Only exact matches count, whatever a store returns.
      documents.push(
        ...found.filter(
          (document) => document?.id && document.data?.[field] === value,
        ),
      );
      if (found.length < OWNER_PAGE_SIZE) return documents;
      const nextCursor = found.at(-1)?.id;
      if (!nextCursor || nextCursor === startAfterId) {
        throw configurationError(
          "Firestore MCP grant страницирането не напредна.",
        );
      }
      startAfterId = nextCursor;
    }
    throw configurationError("Firestore MCP grant списъкът е твърде дълъг.");
  }

  // One person's grants: by sign-in id, and by data owner id when one is
  // given. Exact values only, never a prefix; each document appears once.
  async function listOwnerGrantDocuments({ subject, memoryOwnerId } = {}) {
    const wanted = [
      ["subject", String(subject || "").trim()],
      ["memoryOwnerId", String(memoryOwnerId || "").trim()],
    ].filter(([, value]) => value);
    if (!wanted.length) throw ownerRequiredError();
    const documents = new Map();
    for (const [field, value] of wanted) {
      for (const document of await listAllGrantDocuments(field, value)) {
        documents.set(document.id, document);
      }
    }
    return [...documents.values()];
  }

  return Object.freeze({
    backend: "firestore",
    grantCollection,
    replayCollection,
    getGrant(id) {
      return store.get(grantCollection, id, { includeMetadata: true });
    },
    createGrant(id, data) {
      return store.set(grantCollection, id, data, { createOnly: true });
    },
    listGrantsBySubject(subject, limit = MAX_QUERY_DOCUMENTS) {
      return listGrantDocumentsBySubject(subject, limit);
    },
    async mutateGrant(id, mutate, maxAttempts = MAX_CONCURRENCY_ATTEMPTS) {
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const current = await store.get(grantCollection, id, {
          includeMetadata: true,
        });
        if (!current) return null;
        if (!current.updateTime) {
          throw configurationError(
            "Firestore MCP grant липсва version metadata.",
          );
        }
        const next = await mutate(structuredClone(current.data));
        if (!next) return { data: current.data, updated: false };
        try {
          await store.set(grantCollection, id, next, {
            updateTime: current.updateTime,
          });
          return { data: next, updated: true };
        } catch (error) {
          if (!isFirestoreWriteConflict(error)) throw error;
          if (attempt === maxAttempts) {
            throw configurationError(
              "Firestore MCP grant промяната е в конфликт.",
              "MCP_OAUTH_WRITE_CONFLICT",
            );
          }
        }
      }
      throw configurationError("Firestore MCP grant промяната не завърши.");
    },
    async revokeGrants({ subject, grantId = "", revokedAt }) {
      const updatedIds = new Set();
      for (let attempt = 1; attempt <= MAX_CONCURRENCY_ATTEMPTS; attempt += 1) {
        const documents = await listGrantDocumentsBySubject(subject);
        const targets = documents.filter(
          ({ id, data }) => !data.revokedAt && (!grantId || id === grantId),
        );
        if (targets.length === 0) return updatedIds.size;
        if (targets.some((document) => !document.updateTime)) {
          throw configurationError(
            "Firestore MCP revoke липсва version metadata.",
          );
        }
        // A commit takes at most 500 writes. A slice that meets a change made
        // at the same moment is read again on the next attempt.
        for (
          let start = 0;
          start < targets.length;
          start += MAX_COMMIT_WRITES
        ) {
          const slice = targets.slice(start, start + MAX_COMMIT_WRITES);
          try {
            await store.commitOperations(
              slice.map((document) => ({
                type: "set",
                collection: grantCollection,
                id: document.id,
                data: { ...document.data, revokedAt },
                updateTime: document.updateTime,
              })),
            );
            for (const document of slice) updatedIds.add(document.id);
          } catch (error) {
            if (!isFirestoreWriteConflict(error)) throw error;
          }
        }
        if (attempt === MAX_CONCURRENCY_ATTEMPTS) {
          const remaining = (await listGrantDocumentsBySubject(subject)).some(
            ({ id, data }) => !data.revokedAt && (!grantId || id === grantId),
          );
          if (remaining) {
            throw configurationError(
              "Firestore MCP revoke не можа да бъде потвърден.",
              "MCP_OAUTH_WRITE_CONFLICT",
            );
          }
          return updatedIds.size;
        }
      }
      return updatedIds.size;
    },
    // Account deletion: every grant document of one person goes, in commits
    // of at most 500 deletes. A delete has no precondition, so a refresh at
    // the same moment cannot keep the document. Returns how many went.
    async deleteGrantsByOwner(owner = {}) {
      const documents = await listOwnerGrantDocuments(owner);
      for (
        let start = 0;
        start < documents.length;
        start += MAX_COMMIT_WRITES
      ) {
        await store.commitOperations(
          documents.slice(start, start + MAX_COMMIT_WRITES).map(({ id }) => ({
            type: "delete",
            collection: grantCollection,
            id,
          })),
        );
      }
      return documents.length;
    },
    // The data copy: every grant document of one person.
    listGrantsByOwner(owner = {}) {
      return listOwnerGrantDocuments(owner);
    },
    // One grant that must not stay, such as one made by a refused code.
    deleteGrant(id) {
      return store.delete(grantCollection, id);
    },
    // Account deletion: a short-lived marker that refuses sign-in codes the
    // account was given before. It lives in the replay collection, so the
    // replay cleanup removes it once expiresAtEpoch has passed. A repeated
    // deletion overwrites it.
    markOwnerDeleted(id, data) {
      return store.set(replayCollection, id, {
        ...data,
        expiresAtEpoch: Number(data.expiresAtEpoch),
      });
    },
    getOwnerDeletion(id) {
      return store.get(replayCollection, id);
    },
    // Retention: deletes up to `limit` grants whose `field` (revokedAt or
    // expiresAt) is at or before `before`. One range filter on one field,
    // which the automatic index serves. Returns { found, deleted }.
    async deleteGrantsEndedBefore(
      field,
      before,
      limit = MAX_CLEANUP_DOCUMENTS,
    ) {
      if (!ENDED_GRANT_FIELDS.includes(field)) {
        throw configurationError("Невалидно поле за изтекли MCP grant записи.");
      }
      const cutoff = Date.parse(String(before || ""));
      if (!Number.isFinite(cutoff)) {
        throw configurationError(
          "Невалидна граница за изтекли MCP grant записи.",
        );
      }
      const documents = await store.query(grantCollection, {
        filters: [
          {
            field,
            op: "LESS_THAN_OR_EQUAL",
            value: new Date(cutoff).toISOString(),
          },
        ],
        limit: Math.min(Math.max(Number(limit) || 1, 1), MAX_CLEANUP_DOCUMENTS),
      });
      // A document goes only when its own date really is that old.
      const ended = documents.filter(({ id, data }) => {
        const endedAt = Date.parse(String(data?.[field] || ""));
        return Boolean(id) && Number.isFinite(endedAt) && endedAt <= cutoff;
      });
      if (ended.length) {
        await store.commitOperations(
          ended.map(({ id }) => ({
            type: "delete",
            collection: grantCollection,
            id,
          })),
        );
      }
      return { found: documents.length, deleted: ended.length };
    },
    createReplay(id, data) {
      return store.set(
        replayCollection,
        id,
        {
          ...data,
          expiresAtEpoch: Number(data.expiresAtEpoch),
        },
        { createOnly: true },
      );
    },
    getReplay(id) {
      return store.get(replayCollection, id);
    },
    async cleanupExpiredReplay(nowEpoch, limit = MAX_CLEANUP_DOCUMENTS) {
      const documents = await store.query(replayCollection, {
        filters: [
          {
            field: "expiresAtEpoch",
            op: "LESS_THAN_OR_EQUAL",
            value: Number(nowEpoch),
          },
        ],
        limit: Math.min(Math.max(Number(limit) || 1, 1), MAX_CLEANUP_DOCUMENTS),
        includeMetadata: true,
      });
      if (documents.length === 0) return 0;
      if (documents.some((document) => !document.updateTime)) {
        throw configurationError(
          "Firestore MCP replay cleanup липсва version metadata.",
        );
      }
      await store.commitOperations(
        documents.map((document) => ({
          type: "delete",
          collection: replayCollection,
          id: document.id,
          updateTime: document.updateTime,
        })),
      );
      return documents.length;
    },
  });
}
