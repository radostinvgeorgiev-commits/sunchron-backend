import crypto from "node:crypto";
import { logSafeError } from "../utils/safeLogging.js";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";

const COLLECTION = "synchron-direct-messages-v1";
const DOC_ID = "messages";
const PEOPLE_DOC_ID = "people";
const MAX_BODY = 1000;
const MAX_STORED = 400;
const MESSAGE_WRITE_ATTEMPTS = 5;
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
// The people list is one shared document. A change is written only if nobody
// wrote it after it was read; on a clash it is read and changed again (a
// removal tries harder than a "was here" update, which the next visit redoes).
const PEOPLE_WRITE_ATTEMPTS = 8;
const PEOPLE_TOUCH_ATTEMPTS = 3;
const WRITE_CLASHES = new Set(["ABORTED", "ALREADY_EXISTS", "FAILED_PRECONDITION"]);
// "Was here" is rewritten at most once a minute, not on every page check.
const SEEN_REFRESH_MS = 60 * 1000;
// A removed person's handle and the time of removal stay in the people
// document this long (nothing else), so a page of theirs that is still open
// cannot add them back before their sign-in is gone. Any change of the list
// after that, and removeExpiredPeopleHolds, drops it.
const REMOVAL_HOLD_MS = 10 * 60 * 1000;

function validMessageVersion(value) {
  const match = typeof value === "string" && /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/u.exec(value);
  if (!match) return false;
  const normalized = `${match[1]}.${(match[2] || "").padEnd(3, "0").slice(0, 3)}Z`;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === normalized;
}

function normalizeKey(value) {
  return String(value || "").trim().toLowerCase();
}

export function userHandleFor(emailOrId) {
  const raw = normalizeKey(emailOrId);
  if (!raw) return "";
  if (raw.startsWith("u_") && raw.length === 14) return raw;
  return `u_${crypto.createHash("sha256").update(`nv-dm-user::${raw}`).digest("hex").slice(0, 12)}`;
}

// The verified account identity is mapped identically by auth/session,
// message retrieval and RTC. No client-supplied identity is authoritative.
export function directMessageHandleForOwner(owner = {}) {
  return userHandleFor(owner?.email || owner?.memoryOwnerId || owner?.id || "");
}

function initialsFor(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "П";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

// A copy of the people map in a stored people document (empty if none).
function peopleOf(data) {
  return data?.people && typeof data.people === "object" && !Array.isArray(data.people)
    ? { ...data.people }
    : {};
}

// The removal holds of a stored people document that still run, and how
// many have run out.
function holdsOf(data, currentAt) {
  const stored = data?.holds && typeof data.holds === "object" && !Array.isArray(data.holds)
    ? data.holds
    : {};
  const live = {};
  for (const [handle, at] of Object.entries(stored)) {
    if (Number.isFinite(at) && Math.abs(currentAt - at) < REMOVAL_HOLD_MS) live[handle] = at;
  }
  return { live, expired: Object.keys(stored).length - Object.keys(live).length };
}

function threadIdFor(a, b) {
  const pair = [userHandleFor(a), userHandleFor(b)].sort();
  return crypto.createHash("sha256").update(pair.join("::")).digest("hex").slice(0, 32);
}

function normalizeUser(owner = {}) {
  const rawKey = normalizeKey(owner.email || owner.memoryOwnerId || owner.id || "");
  const id = directMessageHandleForOwner(owner);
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
  constructor({ store = null, now = Date.now } = {}) {
    this._store = store;
    this._now = now;
    this._memPeople = {};
    this._memHolds = {};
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

  _messageError(code) {
    const messages = {
      DM_STORAGE_UNAVAILABLE: "Съобщенията временно не са достъпни. Няма потвърден запис.",
      DM_WRITE_BUSY: "Разговорът е зает. Записът не е направен. Опитай отново след малко.",
      DM_COMMIT_UNCERTAIN: "Записът не е потвърден. Провери разговора, преди да повториш.",
    };
    return Object.assign(new Error(messages[code]), { status: 503, code });
  }

  async _readMessageRecord(store) {
    if (!store || typeof store.get !== "function") throw this._messageError("DM_STORAGE_UNAVAILABLE");
    let row;
    try { row = await store.get(COLLECTION, DOC_ID, { includeMetadata: true }); }
    catch { throw this._messageError("DM_STORAGE_UNAVAILABLE"); }
    if (row === null) return { items: [], precondition: { createOnly: true } };
    // A missing/unversioned/corrupt snapshot is not an empty conversation.
    // Never overwrite durable data from unversioned or process-local state.
    if (!row || !validMessageVersion(row.updateTime) || !Array.isArray(row.data?.items) || row.data.items.some(item => !item || typeof item !== "object" || Array.isArray(item))) {
      throw this._messageError("DM_STORAGE_UNAVAILABLE");
    }
    return { items: structuredClone(row.data.items), precondition: { updateTime: row.updateTime } };
  }

  async _readAll() {
    return (await this._readMessageRecord(this._docStore())).items;
  }

  // Serialize all mutations to the existing shared message document, keeping
  // its schema and 400-item retention. Only a documented CAS rejection can
  // retry the mutation. An ambiguous response must never toggle/reappend.
  async _changeMessages(change, { readBack } = {}) {
    const store = this._docStore();
    if (!store || typeof store.commitOperations !== "function") throw this._messageError("DM_STORAGE_UNAVAILABLE");
    for (let attempt = 0; attempt < MESSAGE_WRITE_ATTEMPTS; attempt += 1) {
      const { items, precondition } = await this._readMessageRecord(store);
      const value = change(items);
      const trimmed = items.slice(-MAX_STORED);
      try {
        const receipt = await store.commitOperations([
          { type: "set", collection: COLLECTION, id: DOC_ID, data: { items: trimmed, updatedAt: new Date().toISOString() }, ...precondition },
        ]);
        if (Array.isArray(receipt?.writeResults) && receipt.writeResults.length === 1 &&
            receipt.writeResults[0] && typeof receipt.writeResults[0] === "object" && !Array.isArray(receipt.writeResults[0]) &&
            (store.backend !== "firestore" || validMessageVersion(receipt.writeResults[0].updateTime))) {
          return value;
        }
      } catch (error) {
        // The HTTP and canonical provider status must agree. A stray
        // clash label on a transport/5xx response is not a rejected write.
        if ((error?.upstreamStatus === 409 && ["ABORTED", "ALREADY_EXISTS"].includes(error.upstreamErrorStatus)) ||
            (error?.upstreamStatus === 400 && error.upstreamErrorStatus === "FAILED_PRECONDITION")) continue;
        // A timeout/transport failure can follow a successful commit.
        // Only the already-generated, exact message ID permits read-back.
      }
      if (typeof readBack === "function") try {
        const confirmed = readBack((await this._readMessageRecord(store)).items);
        if (confirmed) return confirmed;
      } catch { /* No verified result; do not retry an uncertain operation. */ }
      throw this._messageError("DM_COMMIT_UNCERTAIN");
    }
    throw this._messageError("DM_WRITE_BUSY");
  }

  async _readPeople() {
    const store = this._docStore();
    if (!store) return { ...this._memPeople };
    try {
      const row = await store.get(COLLECTION, PEOPLE_DOC_ID);
      const data = row?.data || row;
      return peopleOf(data);
    } catch {
      // No older copy from memory: it could still list a removed person.
      return {};
    }
  }

  async _writePeople(store, { people, holds }, precondition) {
    const data = { people, holds, updatedAt: new Date(this._now()).toISOString() };
    if (typeof store.commitOperations === "function") {
      await store.commitOperations([
        { type: "set", collection: COLLECTION, id: PEOPLE_DOC_ID, data, ...precondition },
      ]);
    } else if (typeof store.set === "function") {
      await store.set(PEOPLE_DOC_ID, data);
    }
  }

  // Applies `change` to a fresh copy of the list ({ people, holds }) and
  // writes it only if nobody wrote the list in between, so two servers never
  // undo each other: a removed person never comes back from an older copy.
  // Every write drops removal holds that ran out, and a write is made for
  // that alone when one has. `change(state, currentAt)` returns
  // { write, value }. With `strict`, a failure throws; otherwise the list as
  // read is returned and nothing is written. `pruned` counts dropped holds.
  async _changePeople(change, { strict = false } = {}) {
    const store = this._docStore();
    if (!store) {
      const currentAt = this._now();
      const { live, expired } = holdsOf({ holds: this._memHolds }, currentAt);
      const state = { people: { ...this._memPeople }, holds: live };
      const { write, value } = change(state, currentAt);
      if (write) this._memPeople = state.people;
      this._memHolds = state.holds;
      return { people: state.people, value, pruned: expired };
    }
    let people = {};
    const attempts = strict ? PEOPLE_WRITE_ATTEMPTS : PEOPLE_TOUCH_ATTEMPTS;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt > 0 && strict) {
        await new Promise((resolve) => setTimeout(resolve, 20 + Math.floor(Math.random() * 80)));
      }
      let record;
      try {
        record = await store.get(COLLECTION, PEOPLE_DOC_ID, { includeMetadata: true });
      } catch (error) {
        if (strict) throw error;
        return { people: {}, value: undefined, pruned: 0 };
      }
      const currentAt = this._now();
      const data = record?.data || record;
      const { live, expired } = holdsOf(data, currentAt);
      const state = { people: peopleOf(data), holds: live };
      people = state.people;
      const { write, value } = change(state, currentAt);
      if (!write && !expired) return { people, value, pruned: 0 };
      const precondition = !record
        ? { createOnly: true }
        : record.updateTime ? { updateTime: record.updateTime } : {};
      try {
        await this._writePeople(store, state, precondition);
        return { people, value, pruned: expired };
      } catch (error) {
        if (!WRITE_CLASHES.has(error?.upstreamErrorStatus)) {
          if (strict) throw error;
          return { people, value, pruned: 0 };
        }
      }
    }
    if (strict) {
      const error = new Error("Списъкът с хора е зает. Опитай отново след малко.");
      error.status = 503;
      error.code = "DM_PEOPLE_BUSY";
      throw error;
    }
    return { people, value: undefined, pruned: 0 };
  }

  async _touchPerson(user) {
    if (!user?.id) return {};
    const { people } = await this._changePeople(({ people: list, holds }, currentAt) => {
      // Removed a moment ago (account deletion): not added back.
      if (Object.hasOwn(holds, user.id)) return { write: false };
      const current = list[user.id];
      const seenRecently = currentAt - Date.parse(current?.lastSeenAt || "") < SEEN_REFRESH_MS;
      if (current && current.name === user.name && current.initials === user.initials && seenRecently) {
        return { write: false };
      }
      list[user.id] = {
        id: user.id,
        name: user.name,
        initials: user.initials,
        lastSeenAt: new Date(currentAt).toISOString(),
      };
      return { write: true };
    });
    return people;
  }

  // Account deletion: the person's entry in the shared people list goes, so
  // nobody finds or sees them there any more. The entry is found by the same
  // handle the chat uses for this owner. For 10 minutes the list keeps only
  // that handle and the time, so a page of theirs that is still open cannot
  // add them back. Messages stay: each one also belongs to the other person.
  // Returns whether an entry was removed; throws when the list could not be
  // read or changed.
  async forgetPerson(owner) {
    const me = normalizeUser(owner);
    if (!me.id) return false;
    const { value } = await this._changePeople(({ people: list, holds }, currentAt) => {
      const removed = Object.hasOwn(list, me.id);
      delete list[me.id];
      holds[me.id] = currentAt;
      return { write: true, value: removed };
    }, { strict: true });
    // The copy in memory (used only without a store) must not keep it either.
    delete this._memPeople[me.id];
    return value === true;
  }

  // Drops removal holds whose 10 minutes are over; returns how many went.
  async removeExpiredHolds() {
    const { pruned } = await this._changePeople(() => ({ write: false }), { strict: true });
    return pruned;
  }

  // The data copy: the person's entry in the people list and every stored
  // message they sent or received (attachments included), oldest first.
  // Throws when the store cannot be read, so a copy never silently lacks them.
  async exportPerson(owner) {
    const me = normalizeUser(owner);
    if (!me.id) return { handle: null, person: null, messages: [] };
    const store = this._docStore();
    const { items } = await this._readMessageRecord(store);
    let peopleRow;
    try { peopleRow = await store.get(COLLECTION, PEOPLE_DOC_ID); }
    catch { throw this._messageError("DM_STORAGE_UNAVAILABLE"); }
    const people = peopleOf(peopleRow?.data || peopleRow);
    const entry = people[me.id];
    const messages = items
      .filter((m) => Array.isArray(m?.participants) && m.participants.includes(me.id))
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      .map((m) => ({
        id: m.id,
        sentByMe: m.from === me.id,
        from: m.from,
        fromName: m.fromName || null,
        to: m.to,
        body: m.body || "",
        attachment: m.attachment
          ? { name: m.attachment.name, mimeType: m.attachment.mimeType, dataUrl: m.attachment.dataUrl }
          : null,
        reactions: m.reactions && typeof m.reactions === "object" ? m.reactions : {},
        createdAt: m.createdAt || null,
      }));
    return {
      handle: me.id,
      person: entry
        ? { name: entry.name || null, initials: entry.initials || null, lastSeenAt: entry.lastSeenAt || null }
        : null,
      messages,
    };
  }

  async listPeople(owner, { query = "" } = {}) {
    const me = normalizeUser(owner);
    const people = me.id ? await this._touchPerson(me) : await this._readPeople();
    const q = String(query || "").trim().toLowerCase();
    return Object.values(people)
      .filter((p) => p.id !== me.id)
      .filter((p) => !q || String(p.name || "").toLowerCase().includes(q))
      .sort((a, b) => String(b.lastSeenAt || "").localeCompare(String(a.lastSeenAt || "")))
      .slice(0, 100)
      // Others see only who is there, never when someone was last here
      // (Поверителност: only your name is in the people list).
      .map(({ id, name, initials }) => ({ id, name, initials }));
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

    const committed = await this._changeMessages((items) => {
      if (items.some(item => item.id === message.id)) throw this._messageError("DM_COMMIT_UNCERTAIN");
      items.push(message);
      return message;
    }, { readBack: (items) => items.find((stored) => {
      // ID was generated once for this request, not supplied by a caller.
      // Confirm its immutable fields, not mutable reactions, after lost ACK.
      return stored?.id === message.id && stored.threadId === message.threadId &&
        stored.from === message.from && stored.to === message.to && stored.fromName === message.fromName &&
        stored.body === message.body && stored.createdAt === message.createdAt &&
        Array.isArray(stored.participants) && stored.participants.length === 2 &&
        stored.participants.every((id, index) => id === message.participants[index]) &&
        (message.attachment === null ? stored.attachment === null :
          stored.attachment?.name === message.attachment.name && stored.attachment?.mimeType === message.attachment.mimeType && stored.attachment?.dataUrl === message.attachment.dataUrl);
    }) });
    const result = { ...committed, isMine: true };
    // Internal receipt only; public message schema is unchanged.
    Object.defineProperty(result, "durableCommitConfirmed", { value: true });
    return result;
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
    // A toggle has no unique durable operation ID, so a lost response must
    // return uncertainty, even when the current emoji happens to match.
    return this._changeMessages((items) => {
      const msg = items.find((m) => m.id === messageId && m.participants?.includes(me.id));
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
      return { ...msg, isMine: msg.from === me.id };
    });
  }

  async listThreads(owner) {
    const me = normalizeUser(owner);
    if (!me.id) return [];
    const [all, people] = await Promise.all([this._readAll(), this._touchPerson(me)]);
    // Reverse persisted insertion order before the stable sort: distinct
    // messages can share an ISO millisecond. A notification cursor is the
    // message ID, never only its timestamp.
    const mine = all
      .filter((m) => Array.isArray(m.participants) && m.participants.includes(me.id))
      .reverse()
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
      // A newer outgoing text (or ordinary incoming text) must not hide an
      // incoming call invitation between two global polls. Expose only the
      // newest respective inbound records already owned by this recipient.
      if (msg.from !== me.id && msg.to === me.id) {
        const thread = byPeer.get(peer);
        const call = /nvcall:\/\/([a-zA-Z0-9_-]{1,48})\?video=(0|1)/u.test(msg.body || "");
        const key = call ? "lastIncomingCall" : "lastIncomingMessage";
        if (!thread[key]) thread[key] = {
          id: msg.id, createdAt: msg.createdAt,
          preview: msg.body || (msg.attachment ? `📎 ${msg.attachment.name}` : ""),
        };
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

// For the server's cleanup timer: drops removal holds whose 10 minutes are
// over from the people list; returns how many went. Never throws: a failure
// is logged and the next run tries again.
export async function removeExpiredPeopleHolds(options = {}) {
  try {
    const service = options?.service || getDirectMessageService();
    return await service.removeExpiredHolds();
  } catch (error) {
    logSafeError("[Direct messages] Removal hold cleanup failure", error);
    return 0;
  }
}
