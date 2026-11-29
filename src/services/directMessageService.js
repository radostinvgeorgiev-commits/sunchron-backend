import crypto from "node:crypto";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";

const COLLECTION = "synchron-direct-messages-v1";
const DOC_ID = "messages";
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

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function threadIdFor(a, b) {
  const pair = [normalizeEmail(a), normalizeEmail(b)].sort();
  return crypto.createHash("sha256").update(pair.join("::")).digest("hex").slice(0, 32);
}

function normalizeUser(owner = {}) {
  const email = normalizeEmail(owner.email || owner.id || "");
  const name = String(owner.displayName || owner.name || email.split("@")[0] || "Потребител")
    .trim()
    .slice(0, 60);
  return { email, name };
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
  }

  _docStore() {
    if (this._store) return this._store;
    try {
      this._store = createFirestoreDocumentStore({ collection: COLLECTION });
      return this._store;
    } catch {
      return null;
    }
  }

  async _readAll() {
    const store = this._docStore();
    if (!store) return [...this._mem];
    try {
      const doc = await store.get(DOC_ID);
      return Array.isArray(doc?.items) ? doc.items : [];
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
      await store.set(DOC_ID, { items: trimmed, updatedAt: new Date().toISOString() });
    } catch {}
  }

  async sendMessage(owner, { to, body, attachment } = {}) {
    const sender = normalizeUser(owner);
    const recipientEmail = normalizeEmail(to);
    const text = String(body || "").trim();
    const safeAttachment = attachment ? sanitizeAttachment(attachment) : null;
    if (!sender.email) {
      const err = new Error("Нужен е вход в профила.");
      err.status = 401;
      throw err;
    }
    if (!recipientEmail || !recipientEmail.includes("@")) {
      const err = new Error("Въведи валиден имейл на получателя.");
      err.status = 400;
      throw err;
    }
    if (recipientEmail === sender.email) {
      const err = new Error("Не можеш да изпратиш лично съобщение на себе си.");
      err.status = 400;
      throw err;
    }
    if ((!text && !safeAttachment) || text.length > MAX_BODY) {
      const err = new Error(`Напиши съобщение (до ${MAX_BODY} знака) или прикачи снимка/файл.`);
      err.status = 400;
      throw err;
    }

    const threadId = threadIdFor(sender.email, recipientEmail);
    const message = {
      id: crypto.randomUUID(),
      threadId,
      participants: [sender.email, recipientEmail].sort(),
      from: sender.email,
      fromName: sender.name,
      to: recipientEmail,
      body: text,
      attachment: safeAttachment,
      reactions: {},
      createdAt: new Date().toISOString(),
    };

    const all = await this._readAll();
    all.push(message);
    await this._writeAll(all);
    return message;
  }

  async toggleReaction(owner, messageId, emoji) {
    const me = normalizeUser(owner);
    if (!me.email) {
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
    const msg = all.find((m) => m.id === messageId && m.participants?.includes(me.email));
    if (!msg) {
      const err = new Error("Съобщението не е намерено.");
      err.status = 404;
      throw err;
    }
    msg.reactions = msg.reactions || {};
    const list = Array.isArray(msg.reactions[emoji]) ? msg.reactions[emoji] : [];
    const idx = list.indexOf(me.email);
    if (idx >= 0) list.splice(idx, 1);
    else list.push(me.email);
    msg.reactions[emoji] = list;
    await this._writeAll(all);
    return msg;
  }

  async listThreads(owner) {
    const me = normalizeUser(owner);
    if (!me.email) return [];
    const all = await this._readAll();
    const mine = all
      .filter((m) => Array.isArray(m.participants) && m.participants.includes(me.email))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const byPeer = new Map();
    for (const msg of mine) {
      const peer = msg.from === me.email ? msg.to : msg.from;
      if (!byPeer.has(peer)) {
        byPeer.set(peer, {
          peer,
          lastMessage: msg.body || (msg.attachment ? `📎 ${msg.attachment.name}` : ""),
          lastAt: msg.createdAt,
          fromMe: msg.from === me.email,
        });
      }
    }
    return [...byPeer.values()];
  }

  async listMessages(owner, peerEmail) {
    const me = normalizeUser(owner);
    const peer = normalizeEmail(peerEmail);
    if (!me.email || !peer) return [];
    const threadId = threadIdFor(me.email, peer);
    const all = await this._readAll();
    return all
      .filter((m) => m.threadId === threadId)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  }
}

let singleton = null;
export function getDirectMessageService() {
  if (!singleton) singleton = new DirectMessageService();
  return singleton;
}
