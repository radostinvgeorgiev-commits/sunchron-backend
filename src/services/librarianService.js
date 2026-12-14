import { listProfileMemories } from "./memoryService.js";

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

export function reviewLibrary(records, { now = Date.now(), staleDays = LIBRARIAN_STALE_DAYS } = {}) {
  const books = (Array.isArray(records) ? records : [])
    .filter((record) => record?.id && cleanFact(record.fact) && [undefined, "active"].includes(record.status))
    .slice(0, LIBRARIAN_MAX_RECORDS)
    .map((record) => ({
      id: String(record.id),
      fact: cleanFact(record.fact).slice(0, 300),
      projectId: String(record.projectId || ""),
      time: recordTime(record),
      tokens: librarianTokens(record.fact),
    }));
  const stale = books
    .filter((book) => book.time !== null && now - book.time > staleDays * DAY_MS)
    .sort((a, b) => a.time - b.time)
    .map(({ id, fact, time }) => ({ id, fact, days: Math.floor((now - time) / DAY_MS) }));
  const duplicates = [];
  const conflicts = [];
  for (let i = 0; i < books.length; i += 1) {
    for (let j = i + 1; j < books.length; j += 1) {
      const a = books[i];
      const b = books[j];
      if (a.projectId !== b.projectId) continue;
      const words = overlap(a.tokens.words, b.tokens.words);
      const pair = [{ id: a.id, fact: a.fact }, { id: b.id, fact: b.fact }];
      if (a.tokens.negated === b.tokens.negated && sameIds(a.tokens.ids, b.tokens.ids) && words >= 0.8) {
        duplicates.push(pair);
      } else if (
        words >= 0.6 &&
        (a.tokens.negated !== b.tokens.negated ||
          (a.tokens.ids.size > 0 && b.tokens.ids.size > 0 && !sameIds(a.tokens.ids, b.tokens.ids)))
      ) {
        conflicts.push(pair);
      }
    }
  }
  return {
    total: books.length,
    stale: stale.slice(0, MAX_ITEMS_PER_KIND),
    duplicates: duplicates.slice(0, MAX_ITEMS_PER_KIND),
    conflicts: conflicts.slice(0, MAX_ITEMS_PER_KIND),
    counts: { stale: stale.length, duplicates: duplicates.length, conflicts: conflicts.length },
    checkedAt: new Date(now).toISOString(),
  };
}

const quote = (text) => `„${text}“`;

export function renderLibrarianReport(review, { english = false } = {}) {
  const { counts } = review;
  const lines = [];
  if (english) {
    lines.push(`Librarian: I looked over ${review.total} memories in your Library.`);
    if (!counts.stale && !counts.duplicates && !counts.conflicts) lines.push("Nothing looks old, repeated or contradictory.");
    if (counts.conflicts) {
      lines.push(`\nMay contradict each other (${counts.conflicts}):`);
      for (const [a, b] of review.conflicts) lines.push(`- ${quote(a.fact)} ↔ ${quote(b.fact)}`);
    }
    if (counts.duplicates) {
      lines.push(`\nSay the same thing (${counts.duplicates}):`);
      for (const [a, b] of review.duplicates) lines.push(`- ${quote(a.fact)} = ${quote(b.fact)}`);
    }
    if (counts.stale) {
      lines.push(`\nNot updated for over ${LIBRARIAN_STALE_DAYS} days (${counts.stale}):`);
      for (const book of review.stale) lines.push(`- ${quote(book.fact)} (${book.days} days)`);
    }
    lines.push("\nNothing was deleted. To remove one, write “forget …”.");
    return lines.join("\n");
  }
  lines.push(`Библиотекарят прегледа ${review.total} спомена в Библиотеката ти.`);
  if (!counts.stale && !counts.duplicates && !counts.conflicts) lines.push("Няма стари, повтарящи се или противоречиви.");
  if (counts.conflicts) {
    lines.push(`\nМоже да си противоречат (${counts.conflicts}):`);
    for (const [a, b] of review.conflicts) lines.push(`- ${quote(a.fact)} ↔ ${quote(b.fact)}`);
  }
  if (counts.duplicates) {
    lines.push(`\nКазват едно и също (${counts.duplicates}):`);
    for (const [a, b] of review.duplicates) lines.push(`- ${quote(a.fact)} = ${quote(b.fact)}`);
  }
  if (counts.stale) {
    lines.push(`\nНе са обновявани над ${LIBRARIAN_STALE_DAYS} дни (${counts.stale}):`);
    for (const book of review.stale) lines.push(`- ${quote(book.fact)} (${book.days} дни)`);
  }
  lines.push("\nНищо не е изтрито. Ако искаш да махнеш някой, напиши „забрави …“.");
  return lines.join("\n");
}

// "провери библиотеката", "библиотекар", or the same typed in Latin letters.
const LIBRARIAN_COMMAND =
  /^(?:(?:провери|прегледай|подреди)\s+(?:ми\s+)?(?:моята\s+)?библиотека(?:та)?|библиотекар(?:ю|ят)?|(?:proveri|pregledai|pregledaj|podredi)\s+(?:mi\s+)?(?:moqta\s+|moyata\s+|moiata\s+)?bibliotek(?:a|ata)|bibliotekar|check\s+my\s+library|librarian)\s*[.!?]*$/iu;

export function isLibrarianCommand(message) {
  return LIBRARIAN_COMMAND.test(cleanFact(message));
}

// One review per person a day: a second ask the same day reuses it unless a
// memory was added or removed in between.
export function createLibrarian({ listMemories, now = () => Date.now(), ttlMs = DAY_MS } = {}) {
  const cache = new Map();
  return {
    async review(ownerId) {
      if (typeof ownerId !== "string" || !ownerId) throw new Error("LIBRARIAN_OWNER_REQUIRED");
      const records = await listMemories(ownerId);
      const key = records.map((record) => record?.id).join("|");
      const cached = cache.get(ownerId);
      if (cached && cached.key === key && now() - cached.at < ttlMs) return cached.review;
      const review = reviewLibrary(records, { now: now() });
      cache.set(ownerId, { key, at: now(), review });
      if (cache.size > 1000) cache.delete(cache.keys().next().value);
      return review;
    },
  };
}

let librarian = null;
export function getLibrarian() {
  librarian ||= createLibrarian({
    listMemories: (ownerId) => listProfileMemories({ ownerId, includeAutomatic: true }),
  });
  return librarian;
}
