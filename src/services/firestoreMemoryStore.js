import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import { isExpiredGmailRecord, isGmailRecord } from "./gmailRetentionService.js";

const DEFAULT_PROFILE_COLLECTION = "synchron-profile-memory-v1";
const DEFAULT_CONVERSATION_COLLECTION = "synchron-conversation-memory-v1";
const MAX_OWNER_CONVERSATION_DOCUMENTS = 1_000;
const CONVERSATION_EXPORT_PAGE_SIZE = 250;
// One chat is read page by page up to this many pages (5 000 messages).
const MAX_SESSION_CONVERSATION_PAGES = 20;
// The sweep deletes expired Gmail replies in rounds of 200, up to 25 rounds
// (5 000) per run; the next run goes on with the rest.
const GMAIL_SWEEP_ROUND_SIZE = 200;
const MAX_GMAIL_SWEEP_ROUNDS = 25;

function newestConversationDocuments(documents, limit) {
  const safeLimit = Math.min(
    Math.max(Number.parseInt(limit, 10) || 1, 1),
    MAX_OWNER_CONVERSATION_DOCUMENTS,
  );
  return [...documents]
    .sort((left, right) =>
      String(right.data?.createdAt || "").localeCompare(
        String(left.data?.createdAt || ""),
      ),
    )
    .slice(0, safeLimit);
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

export function createFirestoreMemoryStore({
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  documentStore,
} = {}) {
  const store =
    documentStore || createFirestoreDocumentStore({ env, fetchImpl, now });
  const profileCollection = cleanCollection(
    env.FIRESTORE_PROFILE_COLLECTION || DEFAULT_PROFILE_COLLECTION,
    "Firestore profile collection",
  );
  const conversationCollection = cleanCollection(
    env.FIRESTORE_CONVERSATION_COLLECTION || DEFAULT_CONVERSATION_COLLECTION,
    "Firestore conversation collection",
  );

  async function deleteConversationIds(ids) {
    for (let index = 0; index < ids.length; index += 400) {
      await store.commitOperations(
        ids.slice(index, index + 400).map((id) => ({
          type: "delete",
          collection: conversationCollection,
          id,
        })),
      );
    }
  }

  // Gmail data older than 30 days is never returned; it is deleted when met
  // (best effort: a failed delete still keeps it out of every answer).
  async function withoutExpiredGmail(documents) {
    const current = now();
    const expired = documents.filter((document) =>
      isExpiredGmailRecord(document.data, current),
    );
    if (!expired.length) return documents;
    try {
      await deleteConversationIds(expired.map(({ id }) => id));
    } catch {
      console.warn("[Gmail retention] expired mail data could not be removed this time.");
    }
    const gone = new Set(expired.map(({ id }) => id));
    return documents.filter(({ id }) => !gone.has(id));
  }

  return Object.freeze({
    backend: "firestore",
    conversationCollection,
    async probe() {
      await store.queryEqual(
        profileCollection,
        "ownerId",
        "__synchron_health_monitor_no_user__",
        1,
      );
      return { status: "green", backend: "firestore" };
    },
    listProfileDocuments(ownerId, limit = 200, startAfterId) {
      return store.queryEqual(profileCollection, "ownerId", ownerId, limit, {
        orderBy: { field: "__name__", direction: "ASCENDING" },
        startAfterId,
        includeMetadata: true,
      });
    },
    listCognitiveHistoryDocuments(ownerId, limit = 200, startAfterId) {
      return store.queryEqual(
        profileCollection,
        "cognitiveHistoryOwnerId",
        ownerId,
        limit,
        {
          orderBy: { field: "__name__", direction: "ASCENDING" },
          startAfterId,
          includeMetadata: true,
        },
      );
    },
    listAvatarTopicDocuments(ownerId, limit, startAfterId) {
      return store.queryEqual(profileCollection, "avatarAutoOwnerId", ownerId, limit, {
        orderBy: { field: "__name__", direction: "ASCENDING" },
        startAfterId,
        includeMetadata: true,
      });
    },
    // At most one per known preference slot and scope.
    listPreferenceSlotDocuments(ownerId) {
      return store.queryEqual(profileCollection, "preferenceSlotOwnerId", ownerId, 50);
    },
    searchAvatarTopicDocuments(keys, limit = 40) {
      return store.query(profileCollection, {
        filters: [{ field: "avatarAutoKeys", op: "ARRAY_CONTAINS_ANY", value: keys }],
        limit,
      });
    },
    createAvatarTopicDocument(id, data) {
      return store.set(profileCollection, id, data, { createOnly: true });
    },
    async listConversationDocuments(ownerId, limit = 1_000) {
      // Keep production reads independent of optional composite Firestore indexes.
      // The owner-first scan is deliberately bounded for the current personal app.
      const documents = await withoutExpiredGmail(
        await store.queryEqual(
          conversationCollection,
          "ownerId",
          ownerId,
          MAX_OWNER_CONVERSATION_DOCUMENTS,
        ),
      );
      return newestConversationDocuments(documents, limit);
    },
    async listAllConversationDocuments(ownerId) {
      const documents = [];
      let startAfterId;
      for (;;) {
        const page = await store.queryEqual(
          conversationCollection,
          "ownerId",
          ownerId,
          CONVERSATION_EXPORT_PAGE_SIZE,
          {
            orderBy: { field: "__name__", direction: "ASCENDING" },
            startAfterId,
          },
        );
        documents.push(...page);
        if (page.length < CONVERSATION_EXPORT_PAGE_SIZE) {
          return withoutExpiredGmail(documents);
        }
        const nextCursor = page.at(-1)?.id;
        if (!nextCursor || nextCursor === startAfterId) {
          throw new Error(
            "Firestore conversation pagination did not advance.",
          );
        }
        startAfterId = nextCursor;
      }
    },
    // Whether another account also saved messages under this chat number.
    // Before 2026-12-03 a second account that signed in in the same browser
    // went on with the first account's number, so one number can hold the
    // messages of two accounts. Reads page by page and stops at the first
    // message of another account.
    async conversationSessionHasOtherOwner(sessionId, ownerId) {
      let startAfterId;
      for (;;) {
        const page = await store.queryEqual(
          conversationCollection,
          "sessionId",
          sessionId,
          CONVERSATION_EXPORT_PAGE_SIZE,
          {
            orderBy: { field: "__name__", direction: "ASCENDING" },
            startAfterId,
          },
        );
        if (page.some((document) => document.data?.ownerId !== ownerId)) {
          return true;
        }
        if (page.length < CONVERSATION_EXPORT_PAGE_SIZE) return false;
        const nextCursor = page.at(-1)?.id;
        if (!nextCursor || nextCursor === startAfterId) {
          throw new Error(
            "Firestore conversation pagination did not advance.",
          );
        }
        startAfterId = nextCursor;
      }
    },
    // Dot pilot: prove that the chat exists and belongs exclusively to this
    // account. Never expose message text, and fail closed at the page cap.
    async ownsConversationSession(sessionId, ownerId) {
      let startAfterId, seen = false;
      for (let pages = 0; pages < MAX_SESSION_CONVERSATION_PAGES; pages += 1) {
        const page = await store.queryEqual(conversationCollection, "sessionId", sessionId,
          CONVERSATION_EXPORT_PAGE_SIZE, { orderBy: { field: "__name__", direction: "ASCENDING" }, startAfterId, selectFields:["ownerId"] });
        if (page.some(document => document.data?.ownerId !== ownerId)) return false;
        if (page.length) seen = true;
        if (page.length < CONVERSATION_EXPORT_PAGE_SIZE) return seen;
        const cursor = page.at(-1)?.id;
        if (!cursor || cursor === startAfterId) return false;
        startAfterId = cursor;
      }
      return false;
    },
    // The newest messages of one chat. Reads the chat's own messages page by
    // page (the person's first 1 000 messages may leave a busy person's
    // current chat out), keeps only the person's own and leaves expired
    // Gmail replies out. Needs no composite index.
    async listConversationSessionDocuments(ownerId, sessionId, limit = 20) {
      const documents = [];
      let startAfterId;
      for (let pages = 0; ; pages += 1) {
        if (pages >= MAX_SESSION_CONVERSATION_PAGES) {
          console.warn("[Memory] a very long chat was read only in part.");
          break;
        }
        const page = await store.queryEqual(
          conversationCollection,
          "sessionId",
          sessionId,
          CONVERSATION_EXPORT_PAGE_SIZE,
          {
            orderBy: { field: "__name__", direction: "ASCENDING" },
            startAfterId,
          },
        );
        documents.push(
          ...page.filter((document) => document.data?.ownerId === ownerId),
        );
        if (page.length < CONVERSATION_EXPORT_PAGE_SIZE) break;
        const nextCursor = page.at(-1)?.id;
        if (!nextCursor || nextCursor === startAfterId) {
          throw new Error(
            "Firestore conversation pagination did not advance.",
          );
        }
        startAfterId = nextCursor;
      }
      return newestConversationDocuments(
        await withoutExpiredGmail(documents),
        limit,
      );
    },
    getProfileDocument(id, options = {}) {
      return store.get(profileCollection, id, options);
    },
    commitProfileDocument({
      id,
      data,
      deleteIds = [],
      versions = [],
      updateTime,
      createOnly = false,
    }) {
      return store.commitOperations([
        ...versions.map((version) => ({
          type: "set",
          collection: profileCollection,
          id: version.id,
          data: version.data,
          ...(version.updateTime
            ? { updateTime: version.updateTime }
            : version.createOnly
              ? { createOnly: true }
              : {}),
        })),
        {
          type: "set",
          collection: profileCollection,
          id,
          data,
          ...(updateTime ? { updateTime } : {}),
          ...(createOnly ? { createOnly: true } : {}),
        },
        ...deleteIds.map((entry) => {
          const deleteId =
            entry && typeof entry === "object" ? entry.id : entry;
          if (!deleteId || deleteId === id) return null;
          return {
            type: "delete",
            collection: profileCollection,
            id: deleteId,
            ...(entry?.updateTime ? { updateTime: entry.updateTime } : {}),
          };
        }).filter(Boolean),
      ]);
    },
    async deleteProfileDocuments(ids) {
      for (let index = 0; index < ids.length; index += 400) {
        await store.commitOperations(
          ids.slice(index, index + 400).map((id) => ({
            type: "delete",
            collection: profileCollection,
            id,
          })),
        );
      }
      return { deleted: ids.length };
    },
    async deleteConversationDocuments(ids) {
      await deleteConversationIds(ids);
    },
    // Every conversation record of the person that holds Gmail data, all
    // pages, deleted at once (disconnecting Google).
    async deleteGmailConversationDocuments(ownerId) {
      const ids = [];
      let startAfterId;
      for (;;) {
        const page = await store.queryEqual(
          conversationCollection,
          "ownerId",
          ownerId,
          CONVERSATION_EXPORT_PAGE_SIZE,
          {
            orderBy: { field: "__name__", direction: "ASCENDING" },
            startAfterId,
          },
        );
        ids.push(...page.filter((document) => isGmailRecord(document.data)).map(({ id }) => id));
        if (page.length < CONVERSATION_EXPORT_PAGE_SIZE) break;
        const nextCursor = page.at(-1)?.id;
        if (!nextCursor || nextCursor === startAfterId) {
          throw new Error("Firestore conversation pagination did not advance.");
        }
        startAfterId = nextCursor;
      }
      await deleteConversationIds(ids);
      return { deleted: ids.length };
    },
    // Gmail data of anyone whose 30 days are over (the hourly sweep): round
    // after round until none is left, at most MAX_GMAIL_SWEEP_ROUNDS a run.
    async deleteExpiredGmailConversationDocuments(
      nowMs = now(),
      limit = GMAIL_SWEEP_ROUND_SIZE,
      maxRounds = MAX_GMAIL_SWEEP_ROUNDS,
    ) {
      let deleted = 0;
      for (let round = 0; round < maxRounds; round += 1) {
        const expired = await store.query(conversationCollection, {
          filters: [
            { field: "gmailExpiresAt", op: "LESS_THAN_OR_EQUAL", value: new Date(nowMs) },
          ],
          limit,
        });
        await deleteConversationIds(expired.map(({ id }) => id));
        deleted += expired.length;
        if (expired.length < limit) return { deleted, complete: true };
      }
      return { deleted, complete: false };
    },
    commitConversationDocuments(documents) {
      return store.commitOperations(
        documents.map(({ id, data }) => ({
          type: "set",
          collection: conversationCollection,
          id,
          data,
        })),
      );
    },
  });
}
