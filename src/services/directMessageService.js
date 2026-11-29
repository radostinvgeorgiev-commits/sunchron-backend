import crypto from "node:crypto";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";

const COLLECTION = "synchron-direct-messages-v1";
const DOC_ID = "messages";
const MAX_BODY = 1000;
const MAX_STORED = 500;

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

  async sendMessage(owner, { to, body } = {}) {
    const sender = normalizeUser(owner);
    const recipientEmail = normalizeEmail(to);
    const text = String(body || "").trim();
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
    if (!text || text.length > MAX_BODY) {
      const err = new Error(`Съобщението трябва да е между 1 и ${MAX_BODY} знака.`);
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
      createdAt: new Date().toISOString(),
    };

    const all = await this._readAll();
    all.push(message);
    await this._writeAll(all);
    return message;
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
          lastMessage: msg.body,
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
