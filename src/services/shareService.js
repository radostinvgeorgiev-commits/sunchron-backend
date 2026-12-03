import { createHash, randomBytes } from "node:crypto";

import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";

// Read-only links to a conversation, like "Share" in ChatGPT and Claude.
// The link holds a copy of the messages taken when it was made: later
// messages, memory, projects and files are never included. Deleting the
// link removes the copy.
export const SHARE_COLLECTION = "synchron-shared-chats-v1";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/u;
const MAX_MESSAGES = 200;
const MAX_TOTAL_CHARS = 600_000;
// Copies looked up at once. Each holds a whole conversation and normally a
// conversation has one, so the pages stay small.
const COPY_PAGE = 20;
// Firestore's answer when the row changed between reading and deleting it,
// because a new link was made meanwhile.
const ROW_CHANGED = new Set(["ABORTED", "FAILED_PRECONDITION"]);

export class ShareError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function isShareToken(value) {
  return typeof value === "string" && TOKEN_PATTERN.test(value);
}

// One link per conversation; this key finds it without storing the token
// next to the owner in a guessable place.
function sessionKey(ownerId, sessionId) {
  return `session-${createHash("sha256").update(`${ownerId}\u0000${sessionId}`).digest("hex").slice(0, 40)}`;
}

export function snapshotMessages(items) {
  const messages = [];
  let total = 0;
  for (const item of (Array.isArray(items) ? items : []).slice(-MAX_MESSAGES)) {
    if (item?.role !== "user" && item?.role !== "assistant") continue;
    const content = typeof item.content === "string" ? item.content.trim() : "";
    if (!content) continue;
    total += content.length;
    if (total > MAX_TOTAL_CHARS) break;
    messages.push({ role: item.role, content });
  }
  return messages;
}

export function createShareService({
  store,
  env = process.env,
  listMessages,
  now = () => Date.now(),
  newToken = () => randomBytes(24).toString("base64url"),
} = {}) {
  let runtimeStore = store;
  const db = () => (runtimeStore ||= createFirestoreDocumentStore({ env }));

  function cleanSession(sessionId) {
    const value = typeof sessionId === "string" ? sessionId.trim() : "";
    if (!value || value.length > 200) {
      throw new ShareError("Няма избран разговор.", 400, "SHARE_SESSION_REQUIRED");
    }
    return value;
  }

  async function status({ ownerId, sessionId }) {
    const row = await db().get(SHARE_COLLECTION, sessionKey(ownerId, cleanSession(sessionId)));
    const token = row?.data?.token;
    return isShareToken(token) ? { shared: true, token } : { shared: false };
  }

  // Every copy carries its conversation's key, so all copies are found even
  // when two overlapping „Създай линк“ requests each made one and the row
  // names only the last.
  const copiesOf = (key) =>
    db().query(SHARE_COLLECTION, {
      filters: [{ field: "sessionKey", value: key }],
      limit: COPY_PAGE,
    });

  // The copy the row names (links made before copies carried the key) and
  // every copy that carries the key.
  function copyDeletes(row, copies) {
    const ids = new Set(copies.map((copy) => copy.id));
    if (isShareToken(row?.data?.token)) ids.add(row.data.token);
    return [...ids].map((id) => ({ type: "delete", collection: SHARE_COLLECTION, id }));
  }

  async function create({ ownerId, sessionId, title }) {
    const session = cleanSession(sessionId);
    const messages = snapshotMessages(await listMessages(session, ownerId));
    if (!messages.length) {
      throw new ShareError("Разговорът още е празен или не е запазен.", 409, "SHARE_EMPTY");
    }
    const key = sessionKey(ownerId, session);
    const [previous, copies] = await Promise.all([db().get(SHARE_COLLECTION, key), copiesOf(key)]);
    const token = newToken();
    const createdAt = new Date(now()).toISOString();
    const operations = [
      {
        type: "set",
        collection: SHARE_COLLECTION,
        id: token,
        data: {
          title:
            (typeof title === "string" && title.trim()) ||
            (messages.find((message) => message.role === "user")?.content || "Разговор")
              .replace(/\s+/gu, " ")
              .slice(0, 80),
          messages,
          createdAt,
          sessionKey: key,
        },
      },
      { type: "set", collection: SHARE_COLLECTION, id: key, data: { token, createdAt } },
      // A new link replaces the old one, so earlier copies stop working.
      ...copyDeletes(previous, copies),
    ];
    await db().commitOperations(operations);
    return { shared: true, token, messages: messages.length };
  }

  // Stops one conversation's link: deletes the row and every copy, a page
  // at a time. The row is deleted only if it is unchanged since it was
  // read; if a new link was made meanwhile, the lookup runs again, so its
  // copy cannot stay behind. Says whether there was anything to delete.
  async function stopLink(key) {
    let found = false;
    let changed = 0;
    for (;;) {
      const [row, copies] = await Promise.all([
        db().get(SHARE_COLLECTION, key, { includeMetadata: true }),
        copiesOf(key),
      ]);
      const operations = copyDeletes(row, copies);
      if (row) {
        operations.push({
          type: "delete",
          collection: SHARE_COLLECTION,
          id: key,
          ...(row.updateTime ? { updateTime: row.updateTime } : {}),
        });
      }
      if (!operations.length) return found;
      try {
        await db().commitOperations(operations);
      } catch (error) {
        if (!ROW_CHANGED.has(error?.upstreamErrorStatus) || ++changed > 3) throw error;
        continue;
      }
      found = true;
      if (copies.length < COPY_PAGE) return found;
    }
  }

  async function remove({ ownerId, sessionId }) {
    await stopLink(sessionKey(ownerId, cleanSession(sessionId)));
    return { shared: false };
  }

  // Deleting the account stops every link to the person's conversations,
  // and the copies go with them, a few conversations at a time.
  async function removeAll({ ownerId, sessionIds }) {
    const ids = [
      ...new Set(
        (Array.isArray(sessionIds) ? sessionIds : [])
          .map((value) => (typeof value === "string" ? value.trim() : ""))
          .filter((value) => value && value.length <= 200),
      ),
    ];
    let removed = 0;
    for (let start = 0; start < ids.length; start += 20) {
      const stopped = await Promise.all(
        ids.slice(start, start + 20).map((id) => stopLink(sessionKey(ownerId, id))),
      );
      removed += stopped.filter(Boolean).length;
    }
    return { removed };
  }

  async function read(token) {
    if (!isShareToken(token)) return null;
    const row = await db().get(SHARE_COLLECTION, token);
    if (!row?.data || !Array.isArray(row.data.messages)) return null;
    return {
      title: row.data.title || "",
      createdAt: row.data.createdAt || null,
      messages: snapshotMessages(row.data.messages),
    };
  }

  return { status, create, remove, removeAll, read };
}
