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
// - expired turns are never shown or sent to a model again, and they are
//   deleted when met and by a sweep at most once an hour;
// - on disconnect every Gmail-derived turn of the person is deleted before
//   the Google link is cut.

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
