import { createHash } from "node:crypto";

import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";

export const PROSPECTIVE_REMINDERS_COLLECTION =
  "synchron-prospective-reminders-v1";

export class ProspectiveReminderError extends Error {
  constructor(message, status = 400, code = "REMINDER_INVALID") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function clean(value, maxLength) {
  return typeof value === "string"
    ? value
        .replace(/[\u0000-\u001f\u007f]/gu, " ")
        .trim()
        .slice(0, maxLength)
    : "";
}

function ownerHash(ownerId) {
  const owner = clean(ownerId, 200);
  if (!owner) {
    throw new ProspectiveReminderError(
      "Липсва профил.",
      401,
      "REMINDER_OWNER_REQUIRED",
    );
  }
  return createHash("sha256")
    .update(`synchron-reminder-owner-v1\0${owner}`)
    .digest("hex");
}

function safeReminder(id, data) {
  return Object.freeze({
    id,
    title: data.title,
    dueAt: data.dueAt,
    status: data.status,
    idempotencyKey: data.idempotencyKey,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
    deliveredAt: data.deliveredAt || null,
  });
}

function zonedParts(date, timeZone) {
  return Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .filter(({ type }) => type !== "literal")
      .map(({ type, value }) => [type, Number(value)]),
  );
}

function localDateTimeToIso({ year, month, day, hour, minute }, timeZone) {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute);
  const guess = new Date(targetAsUtc);
  const represented = zonedParts(guess, timeZone);
  const representedAsUtc = Date.UTC(
    represented.year,
    represented.month - 1,
    represented.day,
    represented.hour,
    represented.minute,
  );
  const result = new Date(targetAsUtc + targetAsUtc - representedAsUtc);
  const verified = zonedParts(result, timeZone);
  if (
    verified.year !== year ||
    verified.month !== month ||
    verified.day !== day ||
    verified.hour !== hour ||
    verified.minute !== minute
  ) {
    throw new ProspectiveReminderError(
      "Този местен час не съществува за избраната дата.",
      400,
      "REMINDER_LOCAL_TIME_INVALID",
    );
  }
  return result.toISOString();
}

export function parseProspectiveReminderText(
  message,
  { now = new Date(), timeZone = "Europe/Sofia" } = {},
) {
  const text = clean(message, 2_000);
  if (!isProspectiveReminderRequest(text)) return null;
  const match =
    /(?<!\p{L})(днес|утре|вдругиден)(?!\p{L})\s+в\s+(\d{1,2})(?::(\d{2}))?/iu.exec(
      text,
    );
  if (!match) {
    throw new ProspectiveReminderError(
      "Кажи кога да напомня, например „утре в 9“.",
      400,
      "REMINDER_TIME_REQUIRED",
    );
  }
  const hour = Number(match[2]);
  const minute = Number(match[3] || 0);
  if (hour > 23 || minute > 59) {
    throw new ProspectiveReminderError(
      "Часът на напомнянето е невалиден.",
      400,
      "REMINDER_TIME_INVALID",
    );
  }
  const localNow = zonedParts(new Date(now), timeZone);
  const dayName = match[1].toLocaleLowerCase("bg-BG");
  const dayOffset = dayName === "днес" ? 0 : dayName === "утре" ? 1 : 2;
  const localDay = new Date(
    Date.UTC(localNow.year, localNow.month - 1, localNow.day + dayOffset, 12),
  );
  const title = text
    .replace(match[0], " ")
    .replace(/(?<!\p{L})напомни(?:\s+ми)?(?!\p{L})/iu, " ")
    .replace(/^[\s,:-]*(?:ми\s+)?(?:да\s+)?/iu, "")
    .replace(/[\s,.!?]+$/u, "")
    .trim();
  if (!title) {
    throw new ProspectiveReminderError(
      "Кажи за какво да напомня.",
      400,
      "REMINDER_TITLE_REQUIRED",
    );
  }
  return Object.freeze({
    title,
    dueAt: localDateTimeToIso(
      {
        year: localDay.getUTCFullYear(),
        month: localDay.getUTCMonth() + 1,
        day: localDay.getUTCDate(),
        hour,
        minute,
      },
      timeZone,
    ),
  });
}

export function isProspectiveReminderRequest(message) {
  const text = clean(message, 2_000);
  return /^(?:моля[,\s]+)?(?:напомни(?:\s+ми)?(?=\s|[:,]|$)|(?:днес|утре|вдругиден)\s+в\s+\d{1,2}(?::\d{2})?)/iu.test(
    text,
  );
}

export function createProspectiveReminderService({
  store,
  env = process.env,
  now = () => new Date().toISOString(),
} = {}) {
  let runtimeStore = store;
  const db = () => (runtimeStore ||= createFirestoreDocumentStore({ env }));
  const at = () => {
    const value = now();
    return typeof value === "string" ? value : new Date(value).toISOString();
  };

  async function create(ownerId, { title, dueAt, idempotencyKey } = {}) {
    const cleanTitle = clean(title, 240);
    const cleanKey = clean(idempotencyKey, 160);
    const parsedDueAt = Date.parse(dueAt);
    if (!cleanTitle || !cleanKey || !Number.isFinite(parsedDueAt)) {
      throw new ProspectiveReminderError(
        "Задай текст, валиден час и idempotency ключ за напомнянето.",
        400,
        "REMINDER_FIELDS_INVALID",
      );
    }
    const hash = ownerHash(ownerId);
    const keyHash = createHash("sha256").update(cleanKey).digest("hex");
    const id = `rem-${createHash("sha256").update(`${hash}\0${keyHash}`).digest("hex").slice(0, 40)}`;
    const existing = await db().get(PROSPECTIVE_REMINDERS_COLLECTION, id);
    if (existing) {
      if (
        existing.data?.ownerHash !== hash ||
        existing.data?.idempotencyKey !== keyHash ||
        existing.data?.title !== cleanTitle ||
        existing.data?.dueAt !== new Date(parsedDueAt).toISOString()
      ) {
        throw new ProspectiveReminderError(
          "Idempotency ключът вече е използван за друго напомняне.",
          409,
          "REMINDER_IDEMPOTENCY_CONFLICT",
        );
      }
      return safeReminder(id, existing.data);
    }
    const timestamp = at();
    const data = {
      ownerHash: hash,
      title: cleanTitle,
      dueAt: new Date(parsedDueAt).toISOString(),
      status: "scheduled",
      idempotencyKey: keyHash,
      createdAt: timestamp,
      updatedAt: timestamp,
      deliveredAt: null,
    };
    try {
      await db().set(PROSPECTIVE_REMINDERS_COLLECTION, id, data, {
        createOnly: true,
      });
    } catch (error) {
      const raced = await db().get(PROSPECTIVE_REMINDERS_COLLECTION, id);
      if (
        raced?.data?.ownerHash === hash &&
        raced.data.idempotencyKey === keyHash &&
        raced.data.title === cleanTitle &&
        raced.data.dueAt === data.dueAt
      ) {
        return safeReminder(id, raced.data);
      }
      throw error;
    }
    return safeReminder(id, data);
  }

  async function list(ownerId, { includeCompleted = true } = {}) {
    const hash = ownerHash(ownerId);
    const documents = await db().queryEqual(
      PROSPECTIVE_REMINDERS_COLLECTION,
      "ownerHash",
      hash,
      500,
    );
    return Object.freeze(
      documents
        .map(({ id, data }) => safeReminder(id, data))
        .filter((item) => includeCompleted || item.status === "scheduled")
        .sort((left, right) => left.dueAt.localeCompare(right.dueAt)),
    );
  }

  async function markDelivered(ownerId, reminderId) {
    const hash = ownerHash(ownerId);
    const row = await db().get(
      PROSPECTIVE_REMINDERS_COLLECTION,
      clean(reminderId, 160),
      { includeMetadata: true },
    );
    if (!row || row.data?.ownerHash !== hash) {
      throw new ProspectiveReminderError(
        "Напомнянето не е намерено.",
        404,
        "REMINDER_NOT_FOUND",
      );
    }
    if (row.data.status === "delivered") return safeReminder(row.id, row.data);
    if (row.data.status !== "scheduled") {
      throw new ProspectiveReminderError(
        "Напомнянето не може да бъде доставено.",
        409,
        "REMINDER_INVALID_TRANSITION",
      );
    }
    const timestamp = at();
    if (Date.parse(row.data.dueAt) > Date.parse(timestamp)) {
      throw new ProspectiveReminderError(
        "Напомнянето още не е настъпило.",
        409,
        "REMINDER_NOT_DUE",
      );
    }
    const updated = {
      ...row.data,
      status: "delivered",
      deliveredAt: timestamp,
      updatedAt: timestamp,
    };
    await db().set(PROSPECTIVE_REMINDERS_COLLECTION, row.id, updated, {
      ...(row.updateTime ? { updateTime: row.updateTime } : {}),
    });
    return safeReminder(row.id, updated);
  }

  return Object.freeze({ create, list, markDelivered });
}

let defaultService;
export function getProspectiveReminderService() {
  return (defaultService ||= createProspectiveReminderService());
}
