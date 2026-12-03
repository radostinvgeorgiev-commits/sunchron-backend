import { AsyncLocalStorage } from "node:async_hooks";

// Google's rule for Gmail data (Limited Use, т. 10 от списъка): what the site
// keeps from a person's mail is kept at most 30 days, and all of it is deleted
// at once when the person disconnects Google.
//
// How it works:
// - every chat request runs inside its own small scope; any read from Gmail
//   in that request marks the scope;
// - a conversation turn saved from a marked scope gets `gmailDerived: true`
//   and `gmailExpiresAt` (a Firestore timestamp, 30 days ahead), so a
//   Firestore TTL policy on that field can remove it too;
// - a request that reads back a saved reply made from Gmail (the history of
//   its conversation, or a conversation a tool reads) carries that reply's
//   end: what it saves was made with the mail too, so it gets the mark and
//   the earliest end among those replies, never a fresh 30 days;
// - an answer the page sends back counts only when the conversation's saved
//   turns hold it (chat.js pageTurnsKnownToServer): one deleted on
//   disconnect, expired or never saved is not sent to a model again;
// - when a request could not read the saved turns, whether it carries a
//   Gmail reply's end is unknown: what it makes is neither saved nor made a
//   lasting note (markGmailCarryUnknown);
// - expired turns are never shown or sent to a model again, and they are
//   deleted when met and by a sweep at most once an hour;
// - on disconnect every Gmail-derived turn of the person is deleted before
//   the Google link is cut;
// - another app (Claude, ChatGPT) that gets the mail, or a saved reply made
//   from it, through the connector keeps it in its own conversation: for 30
//   days after such a call, what that app saves here is marked too, the
//   message it sent included (gmailExposureService.js).

export const GMAIL_RETENTION_DAYS = 30;
export const GMAIL_RETENTION_MS = GMAIL_RETENTION_DAYS * 24 * 60 * 60 * 1000;
export const GMAIL_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

const turn = new AsyncLocalStorage();

// Express middleware: a fresh scope for each request.
export function gmailTurnScope(_req, _res, next) {
  return turn.run({ gmailRead: false }, next);
}

// Runs `work` inside a fresh scope (for code that is not an Express request).
export function runInGmailTurnScope(work) {
  return turn.run({ gmailRead: false }, work);
}

// Runs `work` in the scope it is already in, or in a fresh one when there is
// none, so a connector turn is marked like a site chat request and a nested
// call still marks the request around it.
export function withGmailTurnScope(work) {
  return turn.getStore() ? work() : turn.run({ gmailRead: false }, work);
}

// Called by every function that reads a person's mail from Gmail.
export function markGmailDataRead() {
  const scope = turn.getStore();
  if (scope) scope.gmailRead = true;
}

export function gmailDataReadThisTurn() {
  return turn.getStore()?.gmailRead === true;
}

// The conversation's saved turns could not be read, and the request goes on
// with the turns the page sent: whether one of them is a reply made from
// Gmail is unknown, so nothing it makes is saved (saveConversationTurn
// refuses) or becomes a lasting note.
export function markGmailCarryUnknown() {
  const scope = turn.getStore();
  if (scope) scope.carryUnknown = true;
}

export function gmailCarryUnknownThisTurn() {
  return turn.getStore()?.carryUnknown === true;
}

// True when this request read Gmail, read back a saved reply made from it,
// or could not tell (markGmailCarryUnknown): then nothing it makes may
// become a lasting note.
export function gmailDataInThisTurn() {
  const scope = turn.getStore();
  return (
    scope?.gmailRead === true ||
    Number.isFinite(scope?.carriedExpiresAt) ||
    scope?.carryUnknown === true
  );
}

function timeOf(value) {
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

// Fields added to a stored record that holds data read from Gmail.
export function gmailRetentionFields(nowMs = Date.now()) {
  return {
    gmailDerived: true,
    gmailExpiresAt: new Date(nowMs + GMAIL_RETENTION_MS),
  };
}

// True for a Gmail-derived record whose 30 days are over. A Gmail-derived
// record with a missing or broken date counts as expired: when in doubt,
// it goes.
export function isExpiredGmailRecord(data, nowMs = Date.now()) {
  if (!data || data.gmailDerived !== true) return false;
  const expiresAt = timeOf(data.gmailExpiresAt);
  if (!Number.isFinite(expiresAt)) return true;
  return expiresAt <= nowMs;
}

export function isGmailRecord(data) {
  return data?.gmailDerived === true;
}

// Called with saved records this request read back. Those made from Gmail
// and not yet expired pass their end on to what the request saves. Returns
// whether any did. Outside a request scope nothing is carried.
export function carryGmailData(records, nowMs = Date.now()) {
  const scope = turn.getStore();
  if (!scope || !Array.isArray(records)) return false;
  let earliest = Number.POSITIVE_INFINITY;
  for (const record of records) {
    if (!isGmailRecord(record) || isExpiredGmailRecord(record, nowMs)) continue;
    earliest = Math.min(earliest, timeOf(record.gmailExpiresAt));
  }
  if (!Number.isFinite(earliest)) return false;
  scope.carriedExpiresAt = Math.min(scope.carriedExpiresAt ?? Number.POSITIVE_INFINITY, earliest);
  scope.readBackExpiresAt = Math.min(scope.readBackExpiresAt ?? Number.POSITIVE_INFINITY, earliest);
  return true;
}

// A connector call from an app that may still hold the person's mail from
// an earlier call (gmailExposureService.js): what this call saves ends with
// that earlier read, and the message the app sent is marked as well as the
// reply, since the app wrote it.
export function carryConnectorGmailEnd(endMs) {
  const scope = turn.getStore();
  if (!scope || !Number.isFinite(endMs)) return;
  scope.carriedExpiresAt = Math.min(scope.carriedExpiresAt ?? Number.POSITIVE_INFINITY, endMs);
  scope.connectorHeldGmail = true;
}

export function connectorHeldGmailThisTurn() {
  return turn.getStore()?.connectorHeldGmail === true;
}

// When what this request showed (a fresh Gmail read, or saved replies made
// from Gmail that it read back) stops being kept: the earliest such end, or
// null when it showed nothing from Gmail. An end carried in by
// carryConnectorGmailEnd does not count: that app had it already.
export function gmailShownEndThisTurn(nowMs = Date.now()) {
  const scope = turn.getStore();
  if (!scope) return null;
  const ends = [];
  if (scope.gmailRead === true) ends.push(nowMs + GMAIL_RETENTION_MS);
  if (Number.isFinite(scope.readBackExpiresAt)) ends.push(scope.readBackExpiresAt);
  return ends.length ? Math.min(...ends) : null;
}

// The fields for a record this request saves, or null when it holds nothing
// from Gmail: a reply made from a fresh read is kept 30 days, one made with
// an earlier reply from Gmail ends with it, and the earliest end wins.
export function gmailFieldsForThisTurn(nowMs = Date.now()) {
  const scope = turn.getStore();
  if (!scope) return null;
  const ends = [];
  if (scope.gmailRead === true) ends.push(nowMs + GMAIL_RETENTION_MS);
  if (Number.isFinite(scope.carriedExpiresAt)) ends.push(scope.carriedExpiresAt);
  if (!ends.length) return null;
  return { gmailDerived: true, gmailExpiresAt: new Date(Math.min(...ends)) };
}

// Once an hour per server instance at most, without making the caller wait.
export function createGmailSweeper({
  sweep,
  now = () => Date.now(),
  intervalMs = GMAIL_SWEEP_INTERVAL_MS,
  onError = () => console.warn("[Gmail retention] old mail data could not be removed this time."),
} = {}) {
  let lastRun = Number.NEGATIVE_INFINITY;
  let running = null;
  return function maybeSweep() {
    const current = now();
    if (running || current - lastRun < intervalMs) return running;
    lastRun = current;
    running = Promise.resolve()
      .then(() => sweep(current))
      .catch(onError)
      .finally(() => {
        running = null;
      });
    return running;
  };
}
