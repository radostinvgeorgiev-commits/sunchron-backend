import crypto from "node:crypto";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";

const COLLECTION = "synchron-direct-messages-v1";
const DOC_ID = "messages";
const PEOPLE_DOC_ID = "people";
const MAX_BODY = 1000;
const MAX_STORED = 400;
const MAX_ATTACHMENT_DATA_URL_LEN = 480_000; // ~350 KB binary
const ALLOWED_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
  "text/plain",
  "text/csv",
]);
const ALLOWED_REACTIONS = new Set(["❤️", "👍", "😂", "🔥"]);

function normalizeKey(value) {
  return String(value || "").trim().toLowerCase();
}

export function userHandleFor(emailOrId) {
  const raw = normalizeKey(emailOrId);
  if (!raw) return "";
  if (raw.startsWith("u_") && raw.length === 14) return raw;
  return `u_${crypto.createHash("sha256").update(`nv-dm-user::${raw}`).digest("hex").slice(0, 12)}`;
}

function initialsFor(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "П";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function threadIdFor(a, b) {
  const pair = [userHandleFor(a), userHandleFor(b)].sort();
  return crypto.createHash("sha256").update(pair.join("::")).digest("hex").slice(0, 32);
}

function normalizeUser(owner = {}) {
  const rawKey = normalizeKey(owner.email || owner.memoryOwnerId || owner.id || "");
  const id = userHandleFor(rawKey);
  const name = String(owner.displayName || owner.name || rawKey.split("@")[0] || "Потребител")
    .trim()
    .slice(0, 60);
  return { id, name, initials: initialsFor(name) };
}

function sanitizeAttachment(raw) {
  if (!raw || typeof raw !== "object") return null;
  const mimeType = String(raw.mimeType || "").trim().toLowerCase();
  const dataUrl = String(raw.dataUrl || "").trim();
  const name = String(raw.name || "file").trim().slice(0, 120);
  if (!ALLOWED_MIME.has(mimeType)) {
    const err = new Error("Поддържат се снимки (JPEG, PNG, WebP, GIF) и файлове (PDF, TXT, CSV).");
    err.status = 400;
    throw err;
  }
  if (!dataUrl.startsWith(`data:${mimeType};base64,`) || dataUrl.length > MAX_ATTACHMENT_DATA_URL_LEN) {
    const err = new Error("Файлът е твърде голям (максимум ~350 KB за бърз чат).");
    err.status = 400;
    throw err;
  }
  return { name, mimeType, dataUrl };
}

export class DirectMessageService {
  constructor({ store = null } = {}) {
    this._store = store;
    this._mem = [];
    this._memPeople = {};
  }

  _docStore() {
    if (this._store) return this._store;
    try {
      this._store = createFirestoreDocumentStore();
      return this._store;
    } catch {
      return null;
    }
  }

  async _readAll() {
    const store = this._docStore();
    if (!store) return [...this._mem];
    try {
      const row = await store.get(COLLECTION, DOC_ID);
      const data = row?.data || row;
      return Array.isArray(data?.items) ? data.items : [];
    } catch {
      return [...this._mem];
    }
  }

  async _writeAll(items) {
    const trimmed = items.slice(-MAX_STORED);
    this._mem = trimmed;
    const store = this._docStore();
    if (!store) return;
    try {
      if (typeof store.commitOperations === "function") {
        await store.commitOperations([
          { type: "set", collection: COLLECTION, id: DOC_ID, data: { items: trimmed, updatedAt: new Date().toISOString() } },
        ]);
      } else if (typeof store.set === "function") {
        await store.set(DOC_ID, { items: trimmed, updatedAt: new Date().toISOString() });
      }
    } catch {}
  }

  async _readPeople() {
    const store = this._docStore();
    if (!store) return { ...this._memPeople };
    try {
      const row = await store.get(COLLECTION, PEOPLE_DOC_ID);
      const data = row?.data || row;
      return data?.people && typeof data.people === "object" ? { ...data.people } : {};
    } catch {
      return { ...this._memPeople };
    }
  }

  async _touchPerson(user) {
    if (!user?.id) return {};
    const people = await this._readPeople();
    people[user.id] = {
      id: user.id,
      name: user.name,
      initials: user.initials,
      lastSeenAt: new Date().toISOString(),
    };
    this._memPeople = people;
    const store = this._docStore();
    if (store) {
      try {
        if (typeof store.commitOperations === "function") {
          await store.commitOperations([
            { type: "set", collection: COLLECTION, id: PEOPLE_DOC_ID, data: { people, updatedAt: new Date().toISOString() } },
          ]);
        } else if (typeof store.set === "function") {
          await store.set(PEOPLE_DOC_ID, { people, updatedAt: new Date().toISOString() });
        }
      } catch {}
    }
    return people;
  }

  async listPeople(owner, { query = "" } = {}) {
    const me = normalizeUser(owner);
    const people = me.id ? await this._touchPerson(me) : await this._readPeople();
    const q = String(query || "").trim().toLowerCase();
    return Object.values(people)
      .filter((p) => p.id !== me.id)
      .filter((p) => !q || String(p.name || "").toLowerCase().includes(q))
      .sort((a, b) => String(b.lastSeenAt || "").localeCompare(String(a.lastSeenAt || "")))
      .slice(0, 100);
  }

  async sendMessage(owner, { to, body, attachment } = {}) {
    const sender = normalizeUser(owner);
    const recipientId = userHandleFor(to);
    const text = String(body || "").trim();
    const safeAttachment = attachment ? sanitizeAttachment(attachment) : null;
    if (!sender.id) {
      const err = new Error("Нужен е вход в профила.");
      err.status = 401;
      throw err;
    }
    if (!recipientId) {
      const err = new Error("Избери човек, на когото да пишеш.");
      err.status = 400;
      throw err;
    }
    if (recipientId === sender.id) {
      const err = new Error("Не можеш да изпратиш лично съобщение на себе си.");
      err.status = 400;
      throw err;
    }
    if ((!text && !safeAttachment) || text.length > MAX_BODY) {
      const err = new Error(`Напиши съобщение (до ${MAX_BODY} знака) или прикачи снимка/файл.`);
      err.status = 400;
      throw err;
    }

    await this._touchPerson(sender);
    const threadId = threadIdFor(sender.id, recipientId);
    const message = {
      id: crypto.randomUUID(),
      threadId,
      participants: [sender.id, recipientId].sort(),
      from: sender.id,
      fromName: sender.name,
      to: recipientId,
      body: text,
      attachment: safeAttachment,
      reactions: {},
      createdAt: new Date().toISOString(),
    };

    const all = await this._readAll();
    all.push(message);
    await this._writeAll(all);
    return { ...message, isMine: true };
  }

  async toggleReaction(owner, messageId, emoji) {
    const me = normalizeUser(owner);
    if (!me.id) {
      const err = new Error("Нужен е вход в профила.");
      err.status = 401;
      throw err;
    }
    if (!ALLOWED_REACTIONS.has(emoji)) {
      const err = new Error("Невалидна реакция.");
      err.status = 400;
      throw err;
    }
    const all = await this._readAll();
    const msg = all.find((m) => m.id === messageId && m.participants?.includes(me.id));
    if (!msg) {
      const err = new Error("Съобщението не е намерено.");
      err.status = 404;
      throw err;
    }
    msg.reactions = msg.reactions || {};
    const list = Array.isArray(msg.reactions[emoji]) ? msg.reactions[emoji] : [];
    const idx = list.indexOf(me.id);
    if (idx >= 0) list.splice(idx, 1);
    else list.push(me.id);
    msg.reactions[emoji] = list;
    await this._writeAll(all);
    return { ...msg, isMine: msg.from === me.id };
  }

  async listThreads(owner) {
    const me = normalizeUser(owner);
    if (!me.id) return [];
    const [all, people] = await Promise.all([this._readAll(), this._touchPerson(me)]);
    const mine = all
      .filter((m) => Array.isArray(m.participants) && m.participants.includes(me.id))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const byPeer = new Map();
    for (const msg of mine) {
      const peer = msg.from === me.id ? msg.to : msg.from;
      if (!byPeer.has(peer)) {
        const info = people[peer] || { name: msg.from === me.id ? "Потребител" : msg.fromName || "Потребител" };
        byPeer.set(peer, {
          peer,
          peerName: info.name,
          peerInitials: info.initials || initialsFor(info.name),
          lastMessage: msg.body || (msg.attachment ? `📎 ${msg.attachment.name}` : ""),
          lastAt: msg.createdAt,
          fromMe: msg.from === me.id,
        });
      }
    }
    return [...byPeer.values()];
  }

  async listMessages(owner, peerIdOrEmail) {
    const me = normalizeUser(owner);
    const peer = userHandleFor(peerIdOrEmail);
    if (!me.id || !peer) return [];
    const threadId = threadIdFor(me.id, peer);
    const all = await this._readAll();
    return all
      .filter((m) => m.threadId === threadId)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      .map((m) => ({ ...m, isMine: m.from === me.id }));
  }
}

let singleton = null;
export function getDirectMessageService() {
  if (!singleton) singleton = new DirectMessageService();
  return singleton;
}
