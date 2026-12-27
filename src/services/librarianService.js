import { createHash } from "node:crypto";
import { listLibrarianMemorySample } from "./memoryService.js";

// The Avatar's librarian: looks over the person's own memories ("books" of
// the Library) and reports which look old, repeated or contradictory. It only
// reports; it never deletes or changes a memory. The person decides.

const DAY_MS = 24 * 60 * 60 * 1000;
export const LIBRARIAN_STALE_DAYS = 180;
export const LIBRARIAN_MAX_RECORDS = 500;
const MAX_ITEMS_PER_KIND = 10;
const NEGATIONS = new Set(["не", "няма", "never", "not", "no"]);
const FILLERS = new Set(
  "вече винаги само още сега точно отсега нататък тези този тази това също always only still just from".split(" "),
);
const STOP_WORDS = new Set(
  "като който която които защо когато където после преди трябва много малко with that this have from your their about".split(" "),
);

function cleanFact(value) {
  return String(value || "").normalize("NFC").replace(/\s+/gu, " ").trim();
}

// Identifiers with a digit stay whole (ЗОРА-527); words of 4+ letters compare
// by their first 5 letters, so word endings do not matter.
export function librarianTokens(text) {
  const raw = cleanFact(text).toLowerCase().match(/[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*/gu) || [];
  const words = new Set();
  const ids = new Set();
  let negated = false;
  for (const token of raw) {
    if (NEGATIONS.has(token)) negated = true;
    else if (/\p{N}/u.test(token)) ids.add(token);
    else if ([...token].length >= 4 && !FILLERS.has(token) && !STOP_WORDS.has(token)) {
      words.add([...token].slice(0, 5).join(""));
    }
  }
  return { words, ids, negated };
}

function overlap(a, b) {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const item of a) if (b.has(item)) shared += 1;
  return shared / (a.size + b.size - shared);
}

function recordTime(record) {
  for (const value of [record.updatedAt, record.validFrom, record.createdAt, record.updateTime]) {
    const time = Date.parse(value || "");
    if (Number.isFinite(time)) return time;
  }
  return null;
}

function sameIds(a, b) {
  return a.size === b.size && [...a].every((id) => b.has(id));
}

function revision(record) {
  return createHash("sha256").update(JSON.stringify([
    record.id, cleanFact(record.fact), record.scope, record.projectId,
    record.status, record.readOnly, record.updatedAt, record.validFrom, record.createdAt,
    record.updateTime, record.source, record.confidence, record.sourceRefs,
  ])).digest("hex");
}

// Source references may contain account/session IDs, URLs or third-party
// record text. A review only needs origin categories, never their identifiers.
const SOURCE_REF_CATEGORIES = new Set([
  "conversation", "avatar-profile", "task-run", "task-outcome", "profile-memory",
  "memory", "email", "gmail", "file", "document", "web", "tool", "mcp",
  "drive", "google-drive", "calendar", "external", "chatgpt", "claude",
]);
const MEMORY_SOURCE_CATEGORIES = new Set([
  "explicit-chat-command", "confirmed-memory-update", "avatar-automatic",
  "conversation", "system-canonical", "novarium", "chatgpt", "claude",
  "gemini", "other",
]);
const CONFIDENCE_CATEGORIES = new Set([
  "user-confirmed", "user-stated", "inferred", "observed", "system",
]);

function publicSourceRefs(value) {
  return [...new Set((Array.isArray(value) ? value.slice(0, 8) : []).map((reference) =>
    SOURCE_REF_CATEGORIES.has(reference?.type) ? reference.type : "other"
  ))].map((type) => ({ type }));
}

function evidence(book) {
  return { id: book.displayId, fact: book.fact,
    scope: book.scope,
    source: book.source, sourceRefs: book.sourceRefs, originalConfidence: book.originalConfidence,
    lastChangedAt: book.lastChangedAt };
}

export function reviewLibrary(records, { now = Date.now(), staleDays = LIBRARIAN_STALE_DAYS, limited = false } = {}) {
  const active = (Array.isArray(records) ? records : [])
    .filter((record) => record?.id && !record.readOnly && cleanFact(record.fact) && [undefined, "active"].includes(record.status));
  const books = active
    .slice(0, LIBRARIAN_MAX_RECORDS)
    .map((record, index) => ({
      id: String(record.id),
      displayId: `record-${index + 1}`,
      fact: cleanFact(record.fact).slice(0, 300),
      projectId: String(record.projectId || ""),
      scope: String(record.scope || "personal"),
      time: recordTime(record),
      exact: cleanFact(record.fact).toLowerCase(),
      source: MEMORY_SOURCE_CATEGORIES.has(record.source) ? record.source : (record.source ? "other" : null),
      sourceRefs: publicSourceRefs(record.sourceRefs),
      originalConfidence: CONFIDENCE_CATEGORIES.has(record.confidence) ? record.confidence : null,
      lastChangedAt: recordTime(record) === null ? null : new Date(recordTime(record)).toISOString(),
      tokens: librarianTokens(record.fact),
    }));
  const stale = books
    .filter((book) => book.time !== null && now - book.time > staleDays * DAY_MS)
    .sort((a, b) => a.time - b.time)
    .map((book) => ({ ...evidence(book), days: Math.floor((now - book.time) / DAY_MS) }));
  const duplicates = [];
  const conflicts = [];
  let duplicateCount = 0;
  let conflictCount = 0;
  for (let i = 0; i < books.length; i += 1) {
    for (let j = i + 1; j < books.length; j += 1) {
      const a = books[i];
      const b = books[j];
      if (a.id === b.id || a.scope !== b.scope || a.projectId !== b.projectId) continue;
      const words = overlap(a.tokens.words, b.tokens.words);
      if (a.tokens.negated === b.tokens.negated && sameIds(a.tokens.ids, b.tokens.ids) && (a.exact === b.exact || words >= 0.8)) {
        duplicateCount++;
        if (duplicates.length < MAX_ITEMS_PER_KIND) duplicates.push([evidence(a), evidence(b)]);
      } else if (
        words >= 0.6 &&
        (a.tokens.negated !== b.tokens.negated ||
          (a.tokens.ids.size > 0 && b.tokens.ids.size > 0 && !sameIds(a.tokens.ids, b.tokens.ids)))
      ) {
        conflictCount++;
        if (conflicts.length < MAX_ITEMS_PER_KIND) conflicts.push([evidence(a), evidence(b)]);
      }
    }
  }
  // These IDs are display-local, not approval tokens or content fingerprints.
  const candidate = (kind, sources, confidence, index) => ({
    id: `${kind}-${index + 1}`,
    kind, status: "needs_review", confidence, actionAuthority: "none", sources,
  });
  return {
    total: books.length,
    coverage: { limited: limited || active.length > books.length, unknownDates: books.filter(({ time }) => time === null).length, maxRecords: LIBRARIAN_MAX_RECORDS },
    staleDays,
    candidates: [
      ...conflicts.slice(0, MAX_ITEMS_PER_KIND).map((pair, index) => candidate("conflict", pair, "low", index)),
      ...duplicates.slice(0, MAX_ITEMS_PER_KIND).map((pair, index) => candidate("duplicate", pair, "low", index)),
      ...stale.slice(0, MAX_ITEMS_PER_KIND).map((book, index) => candidate("stale", [book], "dated", index)),
    ],
    stale: stale.slice(0, MAX_ITEMS_PER_KIND),
    duplicates: duplicates.slice(0, MAX_ITEMS_PER_KIND),
    conflicts: conflicts.slice(0, MAX_ITEMS_PER_KIND),
    counts: { stale: stale.length, duplicates: duplicateCount, conflicts: conflictCount },
    checkedAt: new Date(now).toISOString(),
  };
}

const quote = (text) => `„${text}“`;

export function renderLibrarianReport(review, { english = false } = {}) {
  const { counts } = review;
  const lines = [];
  if (english) {
    lines.push(`Librarian: I looked over ${review.total} memories in your Library.`);
    if (!counts.stale && !counts.duplicates && !counts.conflicts) lines.push("No candidates were found among the records checked.");
    if (counts.conflicts) {
      lines.push(`\nMay contradict each other (${counts.conflicts}):`);
      for (const [a, b] of review.conflicts) lines.push(`- ${quote(a.fact)} ↔ ${quote(b.fact)}`);
    }
    if (counts.duplicates) {
      lines.push(`\nMay be duplicates (${counts.duplicates}):`);
      for (const [a, b] of review.duplicates) lines.push(`- ${quote(a.fact)} = ${quote(b.fact)}`);
    }
    if (counts.stale) {
      lines.push(`\nNot updated for over ${review.staleDays} days (${counts.stale}):`);
      for (const book of review.stale) lines.push(`- ${quote(book.fact)} (${book.days} days)`);
    }
    if (review.coverage.limited) lines.push("Only a bounded sample was checked.");
    if (review.coverage.unknownDates) lines.push(`No usable date for ${review.coverage.unknownDates} records.`);
    lines.push(`Last checked: ${review.checkedAt}.`);
    lines.push("Age does not imply a memory is false. These are review suggestions only.");
    lines.push("\nNothing was deleted. To remove one, write “forget …”.");
    return lines.join("\n");
  }
  lines.push(`Библиотекарят прегледа ${review.total} спомена в Библиотеката ти.`);
  if (!counts.stale && !counts.duplicates && !counts.conflicts) lines.push("Сред прегледаните записи няма сигнали за преглед.");
  if (counts.conflicts) {
    lines.push(`\nМоже да си противоречат (${counts.conflicts}):`);
    for (const [a, b] of review.conflicts) lines.push(`- ${quote(a.fact)} ↔ ${quote(b.fact)}`);
  }
  if (counts.duplicates) {
    lines.push(`\nМоже да се повтарят (${counts.duplicates}):`);
    for (const [a, b] of review.duplicates) lines.push(`- ${quote(a.fact)} = ${quote(b.fact)}`);
  }
  if (counts.stale) {
    lines.push(`\nНе са обновявани над ${review.staleDays} дни (${counts.stale}):`);
    for (const book of review.stale) lines.push(`- ${quote(book.fact)} (${book.days} дни)`);
  }
  if (review.coverage.limited) lines.push("Прегледът обхваща ограничена извадка.");
  if (review.coverage.unknownDates) lines.push(`За ${review.coverage.unknownDates} записа няма установена дата.`);
  lines.push(`Последен преглед: ${review.checkedAt}.`);
  lines.push("Стар запис не означава грешен запис. Това са само предложения за преглед.");
  lines.push("\nНищо не е изтрито. Ако искаш да махнеш някой, напиши „забрави …“.");
  return lines.join("\n");
}

// "провери библиотеката", "библиотекар", or the same typed in Latin letters.
const LIBRARIAN_COMMAND =
  /^(?:(?:провери|прегледай|подреди)\s+(?:ми\s+)?(?:моята\s+)?библиотека(?:та)?|библиотекар(?:ю|ят)?|(?:proveri|pregledai|pregledaj|podredi)\s+(?:mi\s+)?(?:moqta\s+|moyata\s+|moiata\s+)?bibliotek(?:a|ata)|bibliotekar|check\s+my\s+library|librarian)\s*[.!?]*$/iu;

export function isLibrarianCommand(message) {
  return LIBRARIAN_COMMAND.test(cleanFact(message));
}

// Cache computation, not the owner-scoped Firestore read. Edits and changed evidence invalidate it.
export function createLibrarian({ listMemories, now = () => Date.now(), ttlMs = DAY_MS } = {}) {
  const cache = new Map();
  return {
    async review(ownerId) {
      if (typeof ownerId !== "string" || !ownerId) throw new Error("LIBRARIAN_OWNER_REQUIRED");
      const value = await listMemories(ownerId);
      const records = Array.isArray(value) ? value : value?.records;
      if (!Array.isArray(records)) throw new Error("LIBRARIAN_SAMPLE_UNAVAILABLE");
      const limited = value?.limited === true || records.length > LIBRARIAN_MAX_RECORDS;
      const sample = records.slice(0, LIBRARIAN_MAX_RECORDS);
      const key = JSON.stringify([limited, sample.map((record) => revision(record || {}))]);
      const cached = cache.get(ownerId);
      if (cached && cached.key === key && now() - cached.at < ttlMs) return cached.review;
      const review = reviewLibrary(sample, { now: now(), limited });
      cache.set(ownerId, { key, at: now(), review });
      if (cache.size > 1000) cache.delete(cache.keys().next().value);
      return review;
    },
  };
}

let librarian = null;
export function getLibrarian() {
  librarian ||= createLibrarian({
    listMemories: listLibrarianMemorySample,
  });
  return librarian;
}
