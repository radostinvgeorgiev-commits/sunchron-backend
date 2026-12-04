import { createHash } from "node:crypto";

import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import {
  GMAIL_RETENTION_MS,
  carryConnectorGmailEnd,
  gmailReadBackEndsThisTurn,
  gmailShownEndsThisTurn,
  guardGmailUse,
  markGmailCarryUnknown,
} from "./gmailRetentionService.js";
import { logSafeError } from "../utils/safeLogging.js";

// An app of the person (Claude, ChatGPT) that gets their mail through the
// connector, gets a saved reply made from it, or does something in the mail
// (a draft, sending, the bin) keeps that text in its own conversation and may
// send it back with a later call: a conversation it saves here, or a message
// to the assistant. So the end of every such call is kept here (only the
// date, never the text) until it passes: the end of a use of the mail before
// the request reaches Gmail, so it is there even when the call fails after
// it. The record is the person's, not one
// app's (which app made a call is not known for sure): while one end has not
// passed, what any connector call of the person saves gets the Gmail mark
// and the earliest of those ends (gmailRetentionService.js), so it goes with
// the mail and on disconnect. After the last end, what an app sends is kept
// like what the person types. The record goes with the account.

export const GMAIL_EXPOSURE_COLLECTION = "novarium-gmail-exposure-v1";

// An end is kept rounded down to the hour (ending sooner is always allowed),
// so a person has at most about 720 of them: every end is at most 30 days
// ahead, and the ones that passed are dropped on each write.
const HOUR_MS = 60 * 60 * 1000;

function roundedEnd(endMs, nowMs) {
  const hour = Math.floor(endMs / HOUR_MS) * HOUR_MS;
  return hour > nowMs ? hour : endMs;
}

export class GmailExposureError extends Error {
  constructor(message = "Записът за прочетената поща не можа да се обнови.") {
    super(message);
    this.name = "GmailExposureError";
    this.status = 503;
    this.code = "GMAIL_EXPOSURE_UNAVAILABLE";
  }
}

export function gmailExposureDocumentId(ownerId) {
  const owner = String(ownerId || "").trim();
  if (!owner) throw new GmailExposureError("Липсва профил.");
  return createHash("sha256")
    .update(`${GMAIL_EXPOSURE_COLLECTION}\0`)
    .update(owner)
    .digest("hex");
}

function timeOf(value) {
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

// The ends that have not passed, earliest first, without repeats.
function liveEnds(values, nowMs) {
  return [
    ...new Set(
      (Array.isArray(values) ? values : [])
        .map(timeOf)
        .filter((end) => Number.isFinite(end) && end > nowMs),
    ),
  ].sort((left, right) => left - right);
}

// A write that lost a race with another call: read again and retry.
function isWriteConflict(error) {
  return (
    [409, 412].includes(Number(error?.upstreamStatus)) ||
    ["ABORTED", "ALREADY_EXISTS", "FAILED_PRECONDITION"].includes(
      String(error?.upstreamErrorStatus || ""),
    )
  );
}

function hasOwner(ownerId) {
  return typeof ownerId === "string" && ownerId.trim().length > 0;
}

export function createGmailExposureService({
  store,
  env = process.env,
  now = () => Date.now(),
} = {}) {
  let runtimeStore = store;
  const db = () => (runtimeStore ||= createFirestoreDocumentStore({ env }));

  async function readRow(ownerId, options) {
    try {
      return await db().get(
        GMAIL_EXPOSURE_COLLECTION,
        gmailExposureDocumentId(ownerId),
        options,
      );
    } catch (error) {
      if ((error?.statusCode || error?.status) === 404) return null;
      throw error;
    }
  }

  // The earliest end among this person's reads that have not passed, or null.
  async function earliestLiveEnd(ownerId) {
    const ends = liveEnds((await readRow(ownerId))?.data?.ends, now());
    return ends.length ? ends[0] : null;
  }

  // Keeps more ends (one, or a list), in one write. Two calls at once each
  // name the version they read; the one that lost reads again, so no end is
  // lost.
  async function record(ownerId, endsMs) {
    const wanted = (Array.isArray(endsMs) ? endsMs : [endsMs]).filter((end) => Number.isFinite(end));
    if (!hasOwner(ownerId) || !wanted.length) return;
    const id = gmailExposureDocumentId(ownerId);
    for (let attempt = 0; ; attempt += 1) {
      const nowMs = now();
      const fresh = [
        ...new Set(wanted.filter((end) => end > nowMs).map((end) => roundedEnd(end, nowMs))),
      ];
      if (!fresh.length) return;
      const row = await readRow(ownerId, { includeMetadata: true });
      const current = liveEnds(row?.data?.ends, nowMs);
      const added = fresh.filter((end) => !current.includes(end));
      if (!added.length) return;
      const ends = [...current, ...added].sort((left, right) => left - right);
      try {
        await db().set(
          GMAIL_EXPOSURE_COLLECTION,
          id,
          {
            ends: ends.map((value) => new Date(value)),
            // The last end: the record means nothing after it.
            expiresAt: new Date(ends.at(-1)),
          },
          row?.updateTime ? { updateTime: row.updateTime } : { createOnly: true },
        );
        return;
      } catch (error) {
        if (attempt < 4 && isWriteConflict(error)) continue;
        throw error;
      }
    }
  }

  // Runs one connector call. Before it: when the person's mail may still be
  // with one of their apps, what the call saves is marked to end with the
  // earliest such end; when that cannot be read, the call saves nothing
  // (gmailRetentionService.js). During it: before its first request to Gmail
  // (a read, a draft, sending, the bin), the end of that use is kept; when it
  // cannot be, no request of the call reaches Gmail (googleFetch). After it:
  // the end of everything it showed from the mail is kept, saved replies made
  // from the mail included; after a failed call, those saved replies. When
  // that cannot be kept after a call that answered, the answer is withheld,
  // so the app never gets mail this record does not know of; an action in
  // the mail may already have been done (the error says so).
  // Must run inside a Gmail scope.
  async function guardCall(ownerId, call) {
    if (!hasOwner(ownerId)) return call();
    try {
      const end = await earliestLiveEnd(ownerId);
      if (end !== null) carryConnectorGmailEnd(end);
    } catch (error) {
      logSafeError("[Gmail retention] connector read record unreadable; nothing saved this call", error);
      markGmailCarryUnknown();
    }
    let useKept = null;
    guardGmailUse(() => (useKept ||= keepUseEnd(ownerId)));
    let result;
    try {
      result = await call();
    } catch (error) {
      // One step of a task sent a letter and the next failed: the end of that
      // use was kept before the request (keepUseEnd); the saved replies made
      // from the mail that the call read back are kept here, and the call's
      // own error goes to the app.
      const failedEnds = gmailReadBackEndsThisTurn();
      if (failedEnds.length) {
        try {
          await record(ownerId, failedEnds);
        } catch (recordError) {
          logSafeError("[Gmail retention] failed connector call not recorded", recordError);
        }
      }
      throw error;
    }
    const shownEnds = gmailShownEndsThisTurn(now());
    if (shownEnds.length) {
      try {
        await record(ownerId, shownEnds);
      } catch (error) {
        logSafeError("[Gmail retention] connector read not recorded; answer withheld", error);
        throw new GmailExposureError(
          "NovariumAI не можа да запише кога е използвана пощата ти, затова отговорът е спрян. Ако си поискал действие (например изпращане на писмо), провери дали вече е направено, преди да го повториш.",
        );
      }
    }
    return result;
  }

  // The end of a use of the mail, kept before the request reaches Gmail.
  async function keepUseEnd(ownerId) {
    try {
      await record(ownerId, now() + GMAIL_RETENTION_MS);
    } catch (error) {
      logSafeError("[Gmail retention] connector use of Gmail not recorded; request not made", error);
      throw new GmailExposureError(
        "NovariumAI не можа да запише, че ползва пощата ти, затова не я отвори и не направи нищо в нея. Опитай пак след малко; ако си потвърдил действие, подготви го отново.",
      );
    }
  }

  // The site's cleanup (periodicCleanupService.js): a record whose last end
  // has passed goes, in rounds of `limit`, up to `maxRounds` a run; the next
  // run goes on with the rest. A record that changed since it was read (a
  // new end) stays.
  async function removeEnded({ limit = 200, maxRounds = 25 } = {}) {
    let removed = 0;
    for (let round = 0; round < maxRounds; round += 1) {
      const ended = await db().query(GMAIL_EXPOSURE_COLLECTION, {
        filters: [{ field: "expiresAt", op: "LESS_THAN_OR_EQUAL", value: new Date(now()) }],
        limit,
        includeMetadata: true,
      });
      let gone = 0;
      for (const row of ended) {
        try {
          await db().delete(
            GMAIL_EXPOSURE_COLLECTION,
            row.id,
            row.updateTime ? { updateTime: row.updateTime } : {},
          );
          gone += 1;
        } catch (error) {
          if (!isWriteConflict(error) && (error?.statusCode || error?.status) !== 404) throw error;
        }
      }
      removed += gone;
      // A short page is the last one; a page where nothing could go would
      // only come back the same.
      if (ended.length < limit || gone === 0) break;
    }
    return removed;
  }

  // The data copy (accountDataService.js): the ends kept now.
  async function exportAll(ownerId) {
    const ends = liveEnds((await readRow(ownerId))?.data?.ends, now());
    return { ends: ends.map((end) => new Date(end).toISOString()) };
  }

  // Goes with the account (accountDataService.js).
  async function forget(ownerId) {
    try {
      await db().delete(GMAIL_EXPOSURE_COLLECTION, gmailExposureDocumentId(ownerId));
    } catch (error) {
      if ((error?.statusCode || error?.status) === 404) return;
      throw error;
    }
  }

  return Object.freeze({ earliestLiveEnd, record, guardCall, removeEnded, exportAll, forget });
}

let defaultService = null;
export function getGmailExposureService() {
  return (defaultService ||= createGmailExposureService());
}

export function setGmailExposureServiceForTests(service) {
  defaultService = service || null;
}
