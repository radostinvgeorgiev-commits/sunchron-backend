import { createHash } from "node:crypto";

import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import { logSafeError } from "../utils/safeLogging.js";

// Daily counts for the owner's „Активност“ page. Only numbers are kept:
// no names, addresses or message text. A person counts as active once a day
// through a one-way hash of their account id.
const DAILY = "activity_daily";
const SEEN = "activity_seen";
const MAX_DAYS = 31;
// A marker only stops a second count on the same day. Today's and
// yesterday's are kept; the cleanup deletes older ones, up to 20 rounds of
// 50 per run.
export const ACTIVITY_MARKER_KEEP_DAYS = 2;
const MARKER_CLEANUP_BATCH_SIZE = 50;
const MARKER_CLEANUP_MAX_BATCHES = 20;

// The one-way hash a person's marker is kept under. Never change it: it is
// part of every stored marker id.
function markerHash(accountId) {
  return createHash("sha256")
    .update(`aicore-activity\0${accountId}`)
    .digest("hex")
    .slice(0, 24);
}

// The calendar day `count` days before `day` (YYYY-MM-DD). Counted on the
// calendar, so a clock change cannot skip or repeat a day.
function dayBefore(day, count) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date - count))
    .toISOString()
    .slice(0, 10);
}

function keptDayCount(keepDays) {
  const count = Math.floor(Number(keepDays));
  if (!Number.isFinite(count) || count < 1) {
    throw new RangeError("Invalid activity marker keep days.");
  }
  return Math.min(count, 366);
}

// `now` is a time in ms or a Date; a function that returns one works too.
function timeOf(now) {
  const value = Number(typeof now === "function" ? now() : now);
  if (!Number.isFinite(value)) throw new RangeError("Invalid activity time.");
  return value;
}

export const ACTIVITY_FIELDS = Object.freeze([
  "landing_variant_1",
  "landing_variant_2",
  "landing_variant_3",
  "landing_smoke_test",
  "registrations",
  "registrations_campaign",
  "early_access",
  "messages",
  "active",
]);

export function activityDay(time = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Sofia",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(time));
}

export function campaignField(prefix, attribution) {
  const variant = String(attribution?.utm_content || "");
  return /^(?:variant-[123]|smoke-test)$/u.test(variant)
    ? `${prefix}_${variant.replace(/-/gu, "_")}`
    : null;
}

export function createActivityService({ store = null, now = () => Date.now() } = {}) {
  let resolvedStore = store;
  const getStore = () => (resolvedStore ||= createFirestoreDocumentStore());
  const seenToday = new Set();

  async function bump(fields) {
    const clean = Object.fromEntries(
      Object.entries(fields).filter(([field]) => ACTIVITY_FIELDS.includes(field)),
    );
    if (!Object.keys(clean).length) return;
    await getStore().increment(DAILY, activityDay(now()), clean);
  }

  async function markActive(accountId) {
    const id = String(accountId || "").trim();
    if (!id) return;
    const day = activityDay(now());
    const key = `${day}_${markerHash(id)}`;
    if (seenToday.has(key)) return;
    if (seenToday.size > 5000) seenToday.clear();
    seenToday.add(key);
    try {
      await getStore().set(SEEN, key, { day }, { createOnly: true });
    } catch (error) {
      const status = error?.upstreamErrorStatus || error?.code;
      if (["ALREADY_EXISTS", "FAILED_PRECONDITION"].includes(status)) return;
      throw error;
    }
    await bump({ active: 1 });
  }

  async function summary(days = 14) {
    const count = Math.min(Math.max(Number(days) || 14, 1), MAX_DAYS);
    const dates = Array.from({ length: count }, (_, index) =>
      activityDay(now() - index * 86_400_000),
    );
    const documents = await Promise.all(dates.map((date) => getStore().get(DAILY, date)));
    return dates.map((date, index) => {
      const data = documents[index]?.data || {};
      return Object.fromEntries([
        ["date", date],
        ...ACTIVITY_FIELDS.map((field) => [field, Number(data[field]) || 0]),
      ]);
    });
  }

  // Markers of days before the kept ones (today and the days before it,
  // Sofia time) go, from the store and from this server's memory, up to 20
  // rounds of 50 per run. Returns how many went. Never throws: a failure is
  // logged and the rest goes at the next run.
  async function removeOldMarkers(options = {}) {
    let removed = 0;
    try {
      const keep = keptDayCount(options.keepDays ?? ACTIVITY_MARKER_KEEP_DAYS);
      const oldest = dayBefore(activityDay(timeOf(options.now ?? now)), keep - 1);
      for (const key of seenToday) {
        if (key.slice(0, 10) < oldest) seenToday.delete(key);
      }
      // One range filter and no ordering: the single-field index serves it.
      for (let batch = 0; batch < MARKER_CLEANUP_MAX_BATCHES; batch += 1) {
        const old = await getStore().query(SEEN, {
          filters: [{ field: "day", op: "LESS_THAN", value: oldest }],
          limit: MARKER_CLEANUP_BATCH_SIZE,
        });
        if (old.length) {
          await getStore().commitOperations(
            old.map(({ id }) => ({ type: "delete", collection: SEEN, id })),
          );
        }
        removed += old.length;
        if (old.length < MARKER_CLEANUP_BATCH_SIZE) break;
      }
    } catch (error) {
      logSafeError("[Activity] Old marker cleanup failure", error);
    }
    return removed;
  }

  // The person's marker ids for the kept days and the day before them (the
  // cleanup may not have reached that one yet), newest first.
  function markerKeys(accountId, options) {
    const keep = keptDayCount(options.keepDays ?? ACTIVITY_MARKER_KEEP_DAYS);
    const today = activityDay(timeOf(options.now ?? now));
    const hash = markerHash(accountId);
    return Array.from({ length: keep + 1 }, (_, index) => {
      const day = dayBefore(today, index);
      return { day, key: `${day}_${hash}` };
    });
  }

  // Account deletion: the person's markers go, from the store and from this
  // server's memory. Returns how many were stored.
  async function forgetMarkers(accountId, options = {}) {
    const id = String(accountId || "").trim();
    if (!id) return 0;
    const keys = markerKeys(id, options).map(({ key }) => key);
    for (const key of keys) seenToday.delete(key);
    const rows = await Promise.all(keys.map((key) => getStore().get(SEEN, key)));
    // Deleted even when a read found nothing, so a marker made a moment ago
    // goes too.
    await getStore().commitOperations(
      keys.map((key) => ({ type: "delete", collection: SEEN, id: key })),
    );
    return rows.filter(Boolean).length;
  }

  // The person's data copy: the kept days on which they were counted
  // active, oldest first.
  async function markerDays(accountId, options = {}) {
    const id = String(accountId || "").trim();
    if (!id) return [];
    const entries = markerKeys(id, options);
    const rows = await Promise.all(entries.map(({ key }) => getStore().get(SEEN, key)));
    return entries
      .filter((_, index) => rows[index])
      .map(({ day }) => day)
      .reverse();
  }

  return Object.freeze({
    bump,
    markActive,
    summary,
    removeOldMarkers,
    forgetMarkers,
    markerDays,
  });
}

let shared = null;
export function getActivityService() {
  return (shared ||= createActivityService());
}
export function setActivityServiceForTests(service) {
  shared = service;
}

// Never blocks or breaks the request it counts.
export function recordActivity(fields) {
  void getActivityService()
    .bump(fields)
    .catch((error) => logSafeError("[Activity] count", error));
}
export function recordActiveUser(accountId) {
  void getActivityService()
    .markActive(accountId)
    .catch((error) => logSafeError("[Activity] active", error));
}

// For the server's cleanup timer, also with no arguments: deletes markers
// older than the kept days. Never throws.
export async function removeOldActivityMarkers({
  now,
  keepDays = ACTIVITY_MARKER_KEEP_DAYS,
} = {}) {
  try {
    return await getActivityService().removeOldMarkers({ now, keepDays });
  } catch (error) {
    logSafeError("[Activity] Old marker cleanup failure", error);
    return 0;
  }
}

// Account deletion: pass the id the chat counts (identity.id). The daily
// counts stay: they are numbers only.
export function forgetActivityMarkers(userId, options = {}) {
  return getActivityService().forgetMarkers(userId, options);
}

// The data copy: the kept days on which the person was counted active.
export function exportActivityMarkers(userId, options = {}) {
  return getActivityService().markerDays(userId, options);
}
