import { createHash, randomUUID } from "node:crypto";
import { resolvePersistenceBackend } from "../config/memoryBackend.js";
import { logSafeError } from "../utils/safeLogging.js";
import { createFirestoreOperationalStore } from "./firestoreOperationalStore.js";
import { resetLocalDocumentStoreForTests } from "./localDocumentStore.js";

// The action log is kept for a year (security checks and finding faults);
// older entries are removed by the cleanup timer. Nothing needs them: the
// log's readers (the owner's page, the MCP action history, the chat's action
// history) show only the newest 100 entries at most.
export const AUDIT_RETENTION_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;
// One cleanup removes up to 20 batches of 50; the rest goes next time.
const AUDIT_CLEANUP_BATCH_SIZE = 50;
const AUDIT_CLEANUP_MAX_BATCHES = 20;
// Exact lookups for one person run a few at a time.
const AUDIT_LOOKUP_CONCURRENCY = 8;
const MAX_AUDIT_ID_LENGTH = 500;
// Actor names the server writes itself: "novarium", "novarium-memory",
// "chatgpt-mcp", ... and, until the rename of 2026-11-27, "synchron-x",
// "synchron-x-google", "ai-core-avatar", ... (entries of that time are still
// kept). Everyone shares them, so they never name a person.
const SYSTEM_ACTOR =
  /^(?:(?:novarium|synchron-x|ai-core)(?:-[a-z0-9]+)*|[a-z0-9]+-mcp)$/u;
// Session ids the memory routes write when a request names none. Everyone
// shares them, so a person's delete or copy never matches by them.
const SHARED_SESSION_IDS = new Set(["archive-preview", "memory-archive"]);

const MAX_FALLBACK_EVENTS = 500;
const fallbackEvents = [];
let firestoreOperationalStore = null;
let firestoreOperationalConfiguration = null;
let firestoreOperationalStoreOverride = null;

export function setFirestoreAuditStoreForTests(store) {
  firestoreOperationalStoreOverride = store || null;
  firestoreOperationalStore = null;
  firestoreOperationalConfiguration = null;
}

const POLICY = Object.freeze({
  "github.read": Object.freeze({
    decision: "allow",
    risk: "low",
    reason: "GitHub достъпът е ограничен само до четене.",
  }),
  "github.write": Object.freeze({
    decision: "confirm",
    risk: "medium",
    reason: "Промените в GitHub изискват отделно разрешение.",
  }),
  "github.copilot.assignment": Object.freeze({
    decision: "allow",
    risk: "medium",
    reason:
      "Изрично поисканите кодови задачи се възлагат само към Copilot в конфигурираното хранилище; merge и deploy не се изпълняват.",
  }),
  "claude.agent.assignment": Object.freeze({
    decision: "allow",
    risk: "medium",
    reason:
      "Само изрично посочена съществуваща задача се възлага на Claude Code в акаунта на собственика; само четене, без merge и deploy.",
  }),
  "codex.agent.assignment": Object.freeze({
    decision: "allow",
    risk: "medium",
    reason:
      "Само изрично посочена съществуваща задача се възлага на Codex Cloud в акаунта на собственика; само четене, без merge и deploy.",
  }),
  "code.execute.read": Object.freeze({
    decision: "allow",
    risk: "medium",
    reason:
      "Кодовият агент (Claude) работи в изолирано копие на кода без запис и без мрежов достъп.",
  }),
  "calendar.read": Object.freeze({
    decision: "allow",
    risk: "low",
    reason: "Четенето на собствения календар е разрешено.",
  }),
  "calendar.write": Object.freeze({
    decision: "confirm",
    risk: "medium",
    reason: "Промените в календара изискват отделно потвърждение.",
  }),
  "drive.read": Object.freeze({
    decision: "allow",
    risk: "low",
    reason: "Четенето е ограничено до изрично свързания Google Drive.",
  }),
  "youtube.read": Object.freeze({
    decision: "allow",
    risk: "low",
    reason: "Четенето е ограничено до собствения YouTube канал на човека.",
  }),
  "mail.read": Object.freeze({
    decision: "allow",
    risk: "medium",
    reason: "Четенето е ограничено до изрично свързания Gmail.",
  }),
  "mail.draft": Object.freeze({
    decision: "allow",
    risk: "medium",
    reason: "Черновата не изпраща съобщение и остава видима за преглед.",
  }),
  "mail.send": Object.freeze({
    decision: "confirm",
    risk: "high",
    reason: "Изпращането на имейл изисква отделно точно потвърждение.",
  }),
  "mail.delete": Object.freeze({
    decision: "confirm",
    risk: "high",
    reason: "Преместването на имейл в кошчето изисква потвърждение.",
  }),
  "contacts.read": Object.freeze({
    decision: "allow",
    risk: "medium",
    reason: "Търсенето е ограничено до изрично свързаните Google контакти.",
  }),
  "contacts.write": Object.freeze({
    decision: "confirm",
    risk: "high",
    reason: "Добавянето или промяната на контакт изисква потвърждение.",
  }),
  "tasks.read": Object.freeze({
    decision: "allow",
    risk: "low",
    reason: "Четенето е ограничено до задачите на текущия профил.",
  }),
  "tasks.draft": Object.freeze({
    decision: "allow",
    risk: "low",
    reason: "Черновите и бележките са обратими и не стартират външно действие.",
  }),
  "tasks.update": Object.freeze({
    decision: "confirm",
    risk: "medium",
    reason: "Промяната на статус на задача изисква точно потвърждение.",
  }),
  // „Моите задачи“: each person's own list under their own account. Adding
  // to it is their own command and can be undone in the list (item 3).
  "todos.read": Object.freeze({
    decision: "allow",
    risk: "low",
    reason: "Четенето е ограничено до „Моите задачи“ на текущия профил.",
  }),
  "todos.write": Object.freeze({
    decision: "allow",
    risk: "low",
    reason: "Добавянето в „Моите задачи“ на текущия профил е командата на човека и се връща от списъка.",
  }),
  "web.read": Object.freeze({
    decision: "allow",
    risk: "low",
    reason: "Интернет търсенето е само за четене.",
  }),
  "infrastructure.read": Object.freeze({
    decision: "allow",
    risk: "low",
    reason:
      "Инфраструктурният достъп е ограничен само до статус и диагностика.",
  }),
  "infrastructure.write": Object.freeze({
    decision: "confirm",
    risk: "critical",
    reason:
      "IAM и Cloud Run промените са ограничени до точен проектен ресурс и изискват отделно потвърждение.",
  }),
  "image.read": Object.freeze({
    decision: "allow",
    risk: "medium",
    reason: "Анализира се само снимката, изпратена от Радко.",
  }),
  "memory.read": Object.freeze({
    decision: "allow",
    risk: "low",
    reason: "Четенето на собствената памет е разрешено.",
  }),
  "memory.test": Object.freeze({
    decision: "allow",
    risk: "low",
    reason:
      "Автоматичният тест използва отделен временен собственик и не променя истинската памет.",
  }),
  "memory.write": Object.freeze({
    decision: "confirm",
    risk: "medium",
    reason: "Записът в постоянната памет изисква изрично потвърждение.",
  }),
  "memory.delete": Object.freeze({
    decision: "confirm",
    risk: "high",
    reason: "Изтриването на постоянна памет изисква потвърждение.",
  }),
  "agent.chat": Object.freeze({
    decision: "allow",
    risk: "medium",
    reason:
      "Разговорът е ограничен до собствения NovariumAI профил и не изпълнява външни действия.",
  }),
  "external.send": Object.freeze({
    decision: "confirm",
    risk: "high",
    reason:
      "Изпращането или публикуването от името на Радко изисква потвърждение.",
  }),
  "notion.read": Object.freeze({
    decision: "allow",
    risk: "low",
    reason: "Четенето е ограничено до изрично свързаното Notion пространство.",
  }),
  "notion.write": Object.freeze({
    decision: "confirm",
    risk: "medium",
    reason: "Създаването на страници в Notion изисква отделно потвърждение.",
  }),
  "telegram.write": Object.freeze({
    decision: "confirm",
    risk: "high",
    reason: "Изпращането на Telegram съобщение изисква отделно потвърждение.",
  }),
  "discord.write": Object.freeze({
    decision: "confirm",
    risk: "high",
    reason: "Изпращането на Discord съобщение изисква отделно потвърждение.",
  }),
  "weather.read": Object.freeze({
    decision: "allow",
    risk: "low",
    reason: "Публична прогноза за времето от Open-Meteo без лични данни.",
  }),
  "fx.read": Object.freeze({
    decision: "allow",
    risk: "low",
    reason: "Публични валутни курсове на ЕЦБ без лични данни.",
  }),
  "market.read": Object.freeze({
    decision: "allow",
    risk: "low",
    reason: "Публични пазарни котировки само за четене без сделки.",
  }),
  payment: Object.freeze({
    decision: "confirm",
    risk: "critical",
    reason: "Плащане, покупка или резервация изисква потвърждение.",
  }),
});

function cleanText(value, fallback = null) {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function belongsToOwner(event, ownerId) {
  const cleanOwnerId = cleanText(ownerId);
  if (!cleanOwnerId) return true;
  return (
    cleanText(event?.ownerId) === cleanOwnerId ||
    cleanText(event?.sessionId) === cleanOwnerId
  );
}

export function evaluatePermission(action) {
  const cleanAction = cleanText(action);
  const policy = cleanAction ? POLICY[cleanAction] : null;
  if (policy) return { action: cleanAction, ...policy };
  return {
    action: cleanAction || "unknown",
    decision: "deny",
    risk: "unknown",
    reason:
      "Действието не е описано в разрешенията и е блокирано по подразбиране.",
  };
}

export function listPermissions() {
  return Object.entries(POLICY).map(([action, policy]) => ({
    action,
    ...policy,
  }));
}

function referenceFingerprint(value) {
  const text = cleanText(value);
  return text ? createHash("sha256").update(text).digest("hex") : null;
}

function buildAuditEntry(event) {
  const permission = evaluatePermission(event.action);
  return {
    id: randomUUID(),
    auditId: cleanText(event.auditId),
    timestamp: new Date().toISOString(),
    actor: cleanText(event.actor, "novarium"),
    action: permission.action,
    capability: cleanText(event.capability),
    ownerId: cleanText(event.ownerId),
    decision: cleanText(event.decision, permission.decision),
    phase: cleanText(event.phase),
    outcome: cleanText(event.outcome, "attempted"),
    resource: cleanText(event.resource),
    details: cleanText(event.details),
    sessionId: cleanText(event.sessionId),
    confirmationRef: referenceFingerprint(event.confirmationId),
  };
}

function getFirestoreOperationalStoreOrThrow() {
  if (firestoreOperationalStoreOverride) {
    return firestoreOperationalStoreOverride;
  }
  const configuration = [
    process.env.GOOGLE_CLOUD_PROJECT,
    process.env.GCLOUD_PROJECT,
    process.env.GCP_PROJECT_ID,
    process.env.FIRESTORE_DATABASE_ID,
    process.env.FIRESTORE_AUDIT_COLLECTION,
  ].join("\0");
  if (
    !firestoreOperationalStore ||
    firestoreOperationalConfiguration !== configuration
  ) {
    firestoreOperationalStore = createFirestoreOperationalStore({
      env: process.env,
    });
    firestoreOperationalConfiguration = configuration;
  }
  return firestoreOperationalStore;
}

async function persistConfiguredAuditEntry(entry) {
  if (!resolvePersistenceBackend(process.env)) return false;
  await getFirestoreOperationalStoreOrThrow().saveAuditEntry(entry.id, entry);
  return true;
}

export class AuditSafetyError extends Error {
  constructor(message, code, status = 503, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = "AuditSafetyError";
    this.code = code;
    this.status = status;
    this.auditId = options.auditId || null;
    this.result = options.result;
  }
}

export function isAuditSafetyError(error) {
  return error instanceof AuditSafetyError;
}

export async function recordAuditEvent(event) {
  const entry = buildAuditEntry(event);
  const persisted = await persistConfiguredAuditEntry(entry);
  if (!persisted) {
    fallbackEvents.unshift(entry);
    if (fallbackEvents.length > MAX_FALLBACK_EVENTS) fallbackEvents.pop();
  }
  return entry;
}

export async function recordDurableAuditEvent(event) {
  const entry = buildAuditEntry(event);
  try {
    const persisted = await persistConfiguredAuditEntry(entry);
    if (!persisted) {
      throw new Error("persistent audit backend unavailable");
    }
  } catch (error) {
    throw new AuditSafetyError(
      "Устойчивият журнал не е достъпен.",
      "AUDIT_UNAVAILABLE",
      503,
      { cause: error },
    );
  }
  return entry;
}

export async function executeAuditedWriteAction({
  action,
  capability,
  actor,
  ownerId,
  sessionId,
  confirmationId,
  resource,
  details,
  auditDecision = "confirmed",
  execute,
  writeAudit,
}) {
  if (typeof execute !== "function") {
    throw new TypeError("Audit write action: липсва изпълнима функция.");
  }
  if (!["allowed", "confirmed"].includes(auditDecision)) {
    throw new TypeError("Audit write action: невалидно auditDecision.");
  }

  const auditId = randomUUID();
  const audit =
    typeof writeAudit === "function" ? writeAudit : recordDurableAuditEvent;
  const baseEvent = {
    auditId,
    actor,
    ownerId,
    action,
    capability,
    decision: auditDecision,
    resource,
    details,
    sessionId,
    confirmationId,
  };

  try {
    await audit({
      ...baseEvent,
      phase: "intent",
      outcome: "intent",
    });
  } catch (error) {
    throw new AuditSafetyError(
      "Журналът не е достъпен. Действието не беше стартирано.",
      "AUDIT_UNAVAILABLE",
      503,
      { auditId, cause: error },
    );
  }

  let result;
  try {
    result = await execute();
  } catch (executionError) {
    try {
      await audit({
        ...baseEvent,
        phase: "outcome",
        outcome: "failed",
        details: cleanText(executionError?.code, "WRITE_ACTION_FAILED"),
      });
    } catch (auditError) {
      throw new AuditSafetyError(
        "Действието върна грешка, но крайният журнал не можа да бъде записан. Провери състоянието преди повторение.",
        "AUDIT_OUTCOME_UNCERTAIN",
        502,
        { auditId, cause: auditError },
      );
    }
    throw executionError;
  }

  try {
    await audit({
      ...baseEvent,
      phase: "outcome",
      outcome: "succeeded",
    });
  } catch (error) {
    throw new AuditSafetyError(
      "Действието може да е извършено, но крайният журнал не можа да бъде записан. Не го повтаряй автоматично.",
      "AUDIT_OUTCOME_UNCERTAIN",
      502,
      { auditId, result, cause: error },
    );
  }

  return result;
}

export async function listAuditEvents(limit = 50, ownerId = null) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const cleanOwnerId = cleanText(ownerId);
  if (!resolvePersistenceBackend(process.env)) {
    return fallbackEvents
      .filter((entry) => belongsToOwner(entry, cleanOwnerId))
      .slice(0, safeLimit);
  }
  return getFirestoreOperationalStoreOrThrow().listAuditEntries(
    safeLimit,
    cleanOwnerId,
  );
}

// The values under which the log keeps one member's entries (see the callers
// of recordAuditEvent): the data owner id (task steps and the MCP connector,
// which also writes it as the session), the sign-in id (connections and
// account changes write it as actor and session), the Gmail panel session and
// the chat session ids (the site's chat and memory panel write only those).
// Pass only the person's own chats: a chat id another account also saved
// messages under (one browser, two accounts) names both, and most of its
// entries name nobody, so the caller leaves it out.
export function auditIdentifiersFor(identity, chatSessionIds = []) {
  const ownerId = cleanText(identity?.memoryOwnerId);
  const userId = cleanText(identity?.id);
  return {
    ownerIds: ownerId ? [ownerId] : [],
    sessionIds: [
      ...(ownerId ? [ownerId, `gmail-panel:${ownerId}`] : []),
      ...(userId ? [userId] : []),
      ...(Array.isArray(chatSessionIds) ? chatSessionIds : []),
    ],
    actors: userId ? [userId] : [],
  };
}

function idList(values) {
  const list = Array.isArray(values) ? values : [];
  return [
    ...new Set(
      list
        .map((value) => cleanText(value))
        .filter((value) => value && value.length <= MAX_AUDIT_ID_LENGTH),
    ),
  ];
}

// The owner's data id. A member's delete or copy never reaches the owner's
// log, also when a member started a chat under that name.
function ownerDataIds() {
  return new Set(
    ["primary-user", cleanText(process.env.MEMORY_OWNER_ID)].filter(Boolean),
  );
}

// The exact values that name one person. A value everyone shares (a server
// actor, a default session, the owner's id) is dropped, and a session id
// shaped like an account id ("<provider>:<id>", "gmail-panel:<owner>") is
// used only when it is this person's own: anyone can name a chat session.
function personAuditIds({ ownerIds, sessionIds, actors } = {}) {
  const reserved = ownerDataIds();
  const owners = idList(ownerIds).filter((id) => !reserved.has(id));
  const people = idList(actors).filter(
    (id) => !reserved.has(id) && !SYSTEM_ACTOR.test(id),
  );
  // The person's own account ids, also written as a session, and their Gmail
  // panel. Every other session id is a chat.
  const own = new Set([
    ...owners,
    ...people,
    ...owners.map((id) => `gmail-panel:${id}`),
  ]);
  const sessions = idList(sessionIds).filter(
    (id) =>
      !reserved.has(id) &&
      !SHARED_SESSION_IDS.has(id) &&
      (own.has(id) || !id.includes(":")),
  );
  return {
    ownerSet: new Set(owners),
    sessionSet: new Set(sessions),
    chatSet: new Set(sessions.filter((id) => !own.has(id))),
    peopleSet: new Set(people),
    lookups: [
      ...owners.map((value) => ({ field: "ownerId", value })),
      ...people.map((value) => ({ field: "actor", value })),
      ...sessions.map((value) => ({
        field: "sessionId",
        value,
        chat: !own.has(value),
      })),
    ],
  };
}

// An entry found by one of the person's values is theirs unless its owner or
// its personal actor is another account; such an entry is left alone. Most
// entries name nobody (the chat writes only its session, and no entry before
// 2026-12-02 holds an owner), so this alone cannot split a shared chat.
function entryOfPerson(entry, ids) {
  const owner = cleanText(entry?.ownerId);
  if (owner && !ids.ownerSet.has(owner)) return false;
  const actor = cleanText(entry?.actor);
  if (actor && !SYSTEM_ACTOR.test(actor) && !ids.peopleSet.has(actor)) {
    return false;
  }
  return true;
}

// The entry holds the person's data owner id or sign-in id; the owner and
// actor lookups find every such entry.
function namesPerson(entry, ids) {
  return (
    ids.ownerSet.has(cleanText(entry?.ownerId)) ||
    ids.peopleSet.has(cleanText(entry?.actor))
  );
}

// A chat with an entry that names another account was used by two accounts
// (one browser, one after the other). Its entries that name nobody cannot be
// told apart, so neither account's copy or deletion takes them; they stay
// until the yearly cleanup. Only the entries that name the person are theirs.
function sharedChat(entries, ids) {
  return entries.some((entry) => !entryOfPerson(entry, ids));
}

function chatEntriesOfPerson(entries, ids) {
  const shared = sharedChat(entries, ids);
  return entries.filter(
    (entry) => entryOfPerson(entry, ids) && (!shared || namesPerson(entry, ids)),
  );
}

// The in-memory log (no persistent backend), under the same rules.
function fallbackEntriesOfPerson(ids) {
  const sharedChats = new Set();
  for (const entry of fallbackEvents) {
    const session = cleanText(entry?.sessionId);
    if (ids.chatSet.has(session) && !entryOfPerson(entry, ids)) {
      sharedChats.add(session);
    }
  }
  return fallbackEvents.filter((entry) => {
    const session = cleanText(entry?.sessionId);
    const bySession = ids.sessionSet.has(session) && !sharedChats.has(session);
    return (bySession || namesPerson(entry, ids)) && entryOfPerson(entry, ids);
  });
}

// Runs `run` over the items, at most `limit` at a time; stops at a failure.
async function eachLimited(items, limit, run) {
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const item = items[next];
      next += 1;
      try {
        await run(item);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
}

/**
 * Account deletion: removes every entry whose ownerId, sessionId or actor
 * equals one of the given values exactly (auditIdentifiersFor builds them),
 * unless the entry names another account; of a chat with an entry that
 * names another account, only the entries that name this person go. Returns
 * how many went. Throws when the log cannot be reached. A chat's entries are
 * found only by its session id, so a retry is complete only while the caller
 * still has those ids: read them before the chats are deleted and run this
 * before deleting them.
 */
export async function deleteAuditEntriesFor({
  ownerIds = [],
  sessionIds = [],
  actors = [],
} = {}) {
  const ids = personAuditIds({ ownerIds, sessionIds, actors });
  if (!ids.lookups.length) return 0;
  if (!resolvePersistenceBackend(process.env)) {
    const gone = new Set(fallbackEntriesOfPerson(ids));
    const kept = fallbackEvents.filter((entry) => !gone.has(entry));
    fallbackEvents.splice(0, fallbackEvents.length, ...kept);
    return gone.size;
  }
  const store = getFirestoreOperationalStoreOrThrow();
  const shouldDelete = (entry) => entryOfPerson(entry, ids);
  let deleted = 0;
  const remove = async ({ field, value, chat }) => {
    if (chat) {
      // Whether a chat is shared shows only once all of it is read. In a
      // shared chat the entries that name this person went with the owner
      // and actor lookups; the rest stay.
      const found = await store.listAuditEntriesBy(field, value);
      if (!found.length || sharedChat(found, ids)) return;
    }
    const count = await store.deleteAuditEntriesBy(field, value, {
      shouldDelete,
    });
    deleted += count;
  };
  // Owner and actor lookups finish first, so no session lookup can meet an
  // entry already counted; an entry has one session id, so the session
  // lookups never meet the same entry twice.
  const sessionLookups = ids.lookups.filter(
    ({ field }) => field === "sessionId",
  );
  for (const lookup of ids.lookups) {
    if (lookup.field !== "sessionId") await remove(lookup);
  }
  await eachLimited(sessionLookups, AUDIT_LOOKUP_CONCURRENCY, remove);
  return deleted;
}

// The data copy shows what was done and when; internal ids, the session and
// the confirmation fingerprint stay out.
function exportedAuditEntry(entry) {
  return {
    action: cleanText(entry?.action),
    capability: cleanText(entry?.capability),
    decision: cleanText(entry?.decision),
    outcome: cleanText(entry?.outcome),
    resource: cleanText(entry?.resource),
    details: cleanText(entry?.details),
    timestamp: cleanText(entry?.timestamp),
  };
}

/**
 * The data copy: every entry of the person (same values and rules as
 * deleteAuditEntriesFor), each once, newest first. Throws when the log cannot
 * be read, so a copy is never silently missing it.
 */
export async function listAuditEntriesForExport({
  ownerIds = [],
  sessionIds = [],
  actors = [],
} = {}) {
  const ids = personAuditIds({ ownerIds, sessionIds, actors });
  if (!ids.lookups.length) return [];
  let entries;
  if (!resolvePersistenceBackend(process.env)) {
    entries = fallbackEntriesOfPerson(ids);
  } else {
    const store = getFirestoreOperationalStoreOrThrow();
    entries = [];
    await eachLimited(
      ids.lookups,
      AUDIT_LOOKUP_CONCURRENCY,
      async ({ field, value, chat }) => {
        const found = await store.listAuditEntriesBy(field, value);
        entries.push(
          ...(chat
            ? chatEntriesOfPerson(found, ids)
            : found.filter((entry) => entryOfPerson(entry, ids))),
        );
      },
    );
  }
  const seen = new Set();
  return entries
    .filter((entry) => {
      const id = cleanText(entry?.id);
      if (!id) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .sort(
      (left, right) =>
        String(right?.timestamp || "").localeCompare(
          String(left?.timestamp || ""),
        ) || String(left?.id || "").localeCompare(String(right?.id || "")),
    )
    .map(exportedAuditEntry);
}

function timeOf(now) {
  const value = typeof now === "function" ? now() : now;
  const time = value instanceof Date ? value.getTime() : Number(value);
  return Number.isFinite(time) ? time : Date.now();
}

/**
 * The cleanup timer: removes entries written more than `maxAgeDays` days
 * before `now` (by their stored timestamp), up to 20 batches of 50 per run.
 * Never throws; a failure is logged and the rest goes at the next run.
 */
export async function removeExpiredAuditEntries({
  now = Date.now(),
  maxAgeDays = AUDIT_RETENTION_DAYS,
} = {}) {
  let removed = 0;
  try {
    const days = Number(maxAgeDays);
    // Less than a day would remove the log of today; the default is kept.
    const keepDays =
      Number.isFinite(days) && days >= 1 ? days : AUDIT_RETENTION_DAYS;
    const before = new Date(timeOf(now) - keepDays * DAY_MS).toISOString();
    if (!resolvePersistenceBackend(process.env)) {
      const kept = fallbackEvents.filter(
        (entry) =>
          !(typeof entry?.timestamp === "string" && entry.timestamp < before),
      );
      removed = fallbackEvents.length - kept.length;
      fallbackEvents.splice(0, fallbackEvents.length, ...kept);
      return removed;
    }
    const store = getFirestoreOperationalStoreOrThrow();
    if (typeof store.removeAuditEntriesBefore !== "function") return 0;
    for (let batch = 0; batch < AUDIT_CLEANUP_MAX_BATCHES; batch += 1) {
      const count = await store.removeAuditEntriesBefore(
        before,
        AUDIT_CLEANUP_BATCH_SIZE,
      );
      removed += count;
      if (count < AUDIT_CLEANUP_BATCH_SIZE) break;
    }
  } catch (error) {
    logSafeError("[Audit] Retention cleanup failure", error);
  }
  return removed;
}

export function resetAuditFallbackForTests() {
  fallbackEvents.length = 0;
  resetLocalDocumentStoreForTests();
  setFirestoreAuditStoreForTests(null);
}
