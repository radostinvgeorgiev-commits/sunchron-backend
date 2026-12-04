import { createHash, randomUUID } from "node:crypto";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";

export const PRODUCT_PLANS = Object.freeze([
  Object.freeze({
    id: "free",
    name: "Старт",
    amountCents: 0,
    credits: 100,
    days: 30,
  }),
  Object.freeze({
    id: "personal",
    name: "Личен",
    amountCents: 299,
    credits: 300,
    days: 30,
  }),
  Object.freeze({
    id: "professional",
    name: "Професионален",
    amountCents: 999,
    credits: 1100,
    days: 30,
  }),
]);
const FREE_PLAN = PRODUCT_PLANS.find((plan) => plan.id === "free");
const LEGACY_STARTER_CREDITS = 10;
// Prices are the real cost plus a small reserve. One credit covers the most
// expensive single member request (about 0.8 euro cents at full context);
// a typical request costs far less.
export const PUBLIC_REQUEST_CREDITS = 1;
export const PUBLIC_DAILY_CREDIT_CAP = 1000;
export const PUBLIC_MONTHLY_CREDIT_CAP = 10_000;
// Plain conversation with an economical model costs no units (owner's
// decision 2026-11-26): up to this many messages a day per person, and a
// shared daily ceiling so the bill stays bounded. Past it, units are used.
export const FREE_CHAT_DAILY_PER_PERSON = 50;
export const FREE_CHAT_DAILY_TOTAL = 3000;
// The site's own short check of a „Запомни: …“ (memoryFactCheck.js) costs a
// person nothing, so it has a daily count of its own, like free turns: past
// it the check is skipped and the one-time confirmation stays.
export const MEMORY_CHECK_DAILY_PER_PERSON = 50;
export const MEMORY_CHECK_DAILY_TOTAL = 3000;
export const COUNCIL_REQUEST_CREDITS = 6;
// The largest single charge: one generated video (see publicAiBudget.js).
export const MAX_RESERVE_CREDITS = 100;
export const ACCOUNT_COLLECTION = "synchron-product-accounts-v1";
const LEDGER_COLLECTION = "synchron-product-events-v1";
// One account's ledger is read a page at a time: a query returns at most
// 1000 documents and a commit takes at most 500 writes.
const LEDGER_PAGE_SIZE = 500;
// Per-person daily counters are `<name>-<YYYY-MM-DD>-<account>` and hold no
// account field, so account deletion and the data copy find them by exact
// id. A new per-person counter must be named here (countToday refuses
// others); the value is its name in the data copy.
const PERSON_DAILY_COUNTERS = Object.freeze({
  free: "freeChats",
  check: "memoryChecks",
});
// The first UTC day a per-person counter was written (free chat, #506).
const PERSON_COUNTERS_SINCE = Date.UTC(2026, 10, 26);
const DAY_MS = 86_400_000;
// Counter ids are read this many at a time.
const COUNTER_READ_BATCH = 25;
export class ProductError extends Error {
  constructor(message, code = "PRODUCT_UNAVAILABLE", status = 503) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
export function productAccountId(identity) {
  const owner = identity?.memoryOwnerId;
  if (typeof owner !== "string" || !owner.trim())
    throw new ProductError("Влез в профила си.", "AUTH_REQUIRED", 401);
  return createHash("sha256").update(owner).digest("hex");
}
function conflict(error) {
  return (
    [409, 412].includes(error?.upstreamStatus) ||
    ["FAILED_PRECONDITION", "ABORTED", "ALREADY_EXISTS"].includes(
      error?.upstreamErrorStatus,
    )
  );
}
export function createProductPlansService({
  store,
  env = process.env,
  now = () => Date.now(),
} = {}) {
  let runtimeStore = store;
  const db = () => (runtimeStore ||= createFirestoreDocumentStore({ env }));
  const initial = () => ({
    plan: "free",
    remaining: FREE_PLAN.credits,
    expiresAt: now() + FREE_PLAN.days * 86400000,
    createdAt: now(),
    starterCredits: FREE_PLAN.credits,
  });
  // Free accounts created when the starter allocation was 10 receive the
  // difference once. The grant is persisted with the next CAS write, so a
  // retry or a concurrent read can never apply it twice.
  function withStarterCredits(data) {
    // The free allocation renews every 30 days, and an expired paid plan
    // falls back to it, so nobody is left without a way to use the site.
    if (data && Number(data.expiresAt) <= now() && data.plan !== "owner") {
      return {
        ...data,
        plan: "free",
        remaining: FREE_PLAN.credits,
        expiresAt: now() + FREE_PLAN.days * 86400000,
        starterCredits: FREE_PLAN.credits,
      };
    }
    if (data?.plan !== "free") return data;
    const granted = Number(data.starterCredits) || LEGACY_STARTER_CREDITS;
    if (granted >= FREE_PLAN.credits) return data;
    return {
      ...data,
      remaining: (Number(data.remaining) || 0) + FREE_PLAN.credits - granted,
      starterCredits: FREE_PLAN.credits,
    };
  }
  async function account(id) {
    const row = await db().get(ACCOUNT_COLLECTION, id, {
      includeMetadata: true,
    });
    if (!row) return { data: initial(), updateTime: null };
    return { ...row, data: withStarterCredits(row.data) };
  }
  function balance(data) {
    return data.expiresAt > now()
      ? Math.max(0, Number(data.remaining) || 0)
      : 0;
  }
  async function usage(identity) {
    if (identity.role === "owner")
      return { plan: "owner", remaining: null, owner: true };
    const { data } = await account(productAccountId(identity));
    return {
      plan: data.plan,
      remaining: balance(data),
      expiresAt: data.expiresAt,
      owner: false,
    };
  }
  async function reserve(identity, credits, details = {}) {
    if (identity.role === "owner") return;
    if (!Number.isInteger(credits) || credits < 1 || credits > MAX_RESERVE_CREDITS)
      throw new ProductError("Невалидно потребление.");
    const id = productAccountId(identity);
    const reservationId = `ai_${randomUUID()}`;
    for (let attempt = 0; attempt < 5; attempt++) {
      const database = db();
      const row = await account(id);
      const data = row.data;
      const month = new Date(now()).toISOString().slice(0, 7);
      const day = new Date(now()).toISOString().slice(0, 10);
      const globalId = `public-${month}`;
      const globalRow = await database.get(LEDGER_COLLECTION, globalId, {
        includeMetadata: true,
      });
      const total = globalRow?.data || { used: 0, day, dayUsed: 0 };
      const daily = total.day === day ? Number(total.dayUsed) || 0 : 0;
      // Shared safety cap for all members together (owner's decision
      // 2026-11-26): about 30–50 active people a day, at most ~80 € a month.
      const monthlyLimit =
        Number(env.PUBLIC_AI_MONTHLY_CREDIT_CAP) || PUBLIC_MONTHLY_CREDIT_CAP;
      const dailyLimit =
        Number(env.PUBLIC_AI_DAILY_CREDIT_CAP) || PUBLIC_DAILY_CREDIT_CAP;
      if (total.used + credits > monthlyLimit || daily + credits > dailyLimit)
        throw new ProductError(
          "Временният общ лимит за AI е достигнат. Опитай по-късно.",
          "AI_CAPACITY_LIMIT",
          429,
        );
      if (balance(data) < credits)
        throw new ProductError(
          "Нямаш достатъчно AI единици. Виж „Планове и потребление“.",
          "AI_CREDITS_EXHAUSTED",
          402,
        );
      try {
        await database.commitOperations([
          {
            type: "set",
            collection: LEDGER_COLLECTION,
            id: reservationId,
            createOnly: true,
            data: {
              account: id,
              credits,
              createdAt: now(),
              provider: String(details.provider || "").slice(0, 80),
              model: String(details.model || "").slice(0, 120),
            },
          },
          {
            type: "set",
            collection: ACCOUNT_COLLECTION,
            id,
            data: {
              ...data,
              remaining: balance(data) - credits,
              updatedAt: now(),
            },
            ...(row.updateTime
              ? { updateTime: row.updateTime }
              : { createOnly: true }),
          },
          {
            type: "set",
            collection: LEDGER_COLLECTION,
            id: globalId,
            data: { used: total.used + credits, day, dayUsed: daily + credits },
            ...(globalRow?.updateTime
              ? { updateTime: globalRow.updateTime }
              : { createOnly: true }),
          },
        ]);
        return reservationId;
      } catch (error) {
        if (!conflict(error)) throw error;
      }
    }
    throw new ProductError(
      "Има едновременни заявки. Опитай отново.",
      "USAGE_CONFLICT",
      409,
    );
  }
  // Gives the units of one reservation back when the paid work did not
  // happen (for example a video the provider could not make). Each
  // reservation is returned at most once, and only to its own account.
  async function refund(identity, reservationId) {
    if (identity?.role === "owner" || typeof reservationId !== "string") return false;
    const id = productAccountId(identity);
    for (let attempt = 0; attempt < 5; attempt++) {
      const database = db();
      const entry = await database.get(LEDGER_COLLECTION, reservationId, { includeMetadata: true });
      const reserved = entry?.data;
      if (!reserved || reserved.account !== id || reserved.refundedAt) return false;
      const credits = Number(reserved.credits) || 0;
      const row = await account(id);
      const month = new Date(Number(reserved.createdAt) || now()).toISOString().slice(0, 7);
      const day = new Date(Number(reserved.createdAt) || now()).toISOString().slice(0, 10);
      const globalId = `public-${month}`;
      const globalRow = await database.get(LEDGER_COLLECTION, globalId, { includeMetadata: true });
      const operations = [
        {
          type: "set",
          collection: LEDGER_COLLECTION,
          id: reservationId,
          data: { ...reserved, refundedAt: now() },
          updateTime: entry.updateTime,
        },
        {
          type: "set",
          collection: ACCOUNT_COLLECTION,
          id,
          data: { ...row.data, remaining: balance(row.data) + credits, updatedAt: now() },
          ...(row.updateTime ? { updateTime: row.updateTime } : { createOnly: true }),
        },
      ];
      if (globalRow?.data) {
        const total = globalRow.data;
        operations.push({
          type: "set",
          collection: LEDGER_COLLECTION,
          id: globalId,
          data: {
            ...total,
            used: Math.max(0, (Number(total.used) || 0) - credits),
            dayUsed: total.day === day ? Math.max(0, (Number(total.dayUsed) || 0) - credits) : total.dayUsed,
          },
          updateTime: globalRow.updateTime,
        });
      }
      try {
        await database.commitOperations(operations);
        return true;
      } catch (error) {
        if (!conflict(error)) throw error;
      }
    }
    return false;
  }
  // Counts one more use of a free daily allowance, for the person and for
  // everybody together. Returns false when either is used up today.
  async function countToday(identity, prefix, perPerson, total) {
    if (!Object.hasOwn(PERSON_DAILY_COUNTERS, prefix))
      throw new ProductError("Невалиден дневен брояч.");
    const id = productAccountId(identity);
    const day = new Date(now()).toISOString().slice(0, 10);
    const personId = `${prefix}-${day}-${id}`;
    const totalId = `${prefix}-${day}-all`;
    for (let attempt = 0; attempt < 5; attempt++) {
      const database = db();
      const [mine, all] = await Promise.all([
        database.get(LEDGER_COLLECTION, personId, { includeMetadata: true }),
        database.get(LEDGER_COLLECTION, totalId, { includeMetadata: true }),
      ]);
      const used = Number(mine?.data?.used) || 0;
      const usedAll = Number(all?.data?.used) || 0;
      if (used >= perPerson || usedAll >= total) return false;
      try {
        await database.commitOperations([
          {
            type: "set",
            collection: LEDGER_COLLECTION,
            id: personId,
            data: { used: used + 1, day },
            ...(mine?.updateTime ? { updateTime: mine.updateTime } : { createOnly: true }),
          },
          {
            type: "set",
            collection: LEDGER_COLLECTION,
            id: totalId,
            data: { used: usedAll + 1, day },
            ...(all?.updateTime ? { updateTime: all.updateTime } : { createOnly: true }),
          },
        ]);
        return true;
      } catch (error) {
        if (!conflict(error)) throw error;
      }
    }
    return false;
  }
  // Counts one free conversation turn. Returns false when today's free turns
  // are used up (for this person or for everybody), so the turn uses units.
  async function useFreeChat(identity) {
    if (identity.role === "owner") return true;
    return countToday(
      identity,
      "free",
      Number(env.FREE_CHAT_DAILY_PER_PERSON) || FREE_CHAT_DAILY_PER_PERSON,
      Number(env.FREE_CHAT_DAILY_TOTAL) || FREE_CHAT_DAILY_TOTAL,
    );
  }
  // Counts one check of a „Запомни: …“ by the site's small model. Returns
  // false when today's checks are used up, so the confirmation stays.
  async function useMemoryCheck(identity) {
    if (identity.role === "owner") return true;
    return countToday(
      identity,
      "check",
      Number(env.MEMORY_CHECK_DAILY_PER_PERSON) || MEMORY_CHECK_DAILY_PER_PERSON,
      Number(env.MEMORY_CHECK_DAILY_TOTAL) || MEMORY_CHECK_DAILY_TOTAL,
    );
  }
  async function fulfill(session) {
    const plan = PRODUCT_PLANS.find(
      (p) => p.id === session?.metadata?.plan && p.amountCents > 0,
    );
    const id = session?.metadata?.account;
    if (
      !plan ||
      !/^[a-f0-9]{64}$/.test(id || "") ||
      session.payment_status !== "paid" ||
      session.currency !== "eur" ||
      session.amount_total !== plan.amountCents ||
      session.mode !== "payment" ||
      !/^cs_[A-Za-z0-9_]+$/.test(session.id || "")
    )
      throw new ProductError(
        "Невалидно потвърждение за плащане.",
        "PAYMENT_INVALID",
        400,
      );
    const receiptId = session.id;
    for (let attempt = 0; attempt < 5; attempt++) {
      const database = db();
      if (await database.get(LEDGER_COLLECTION, receiptId))
        return { duplicate: true };
      const row = await account(id);
      const data = row.data;
      try {
        await database.commitOperations([
          {
            type: "set",
            collection: ACCOUNT_COLLECTION,
            id,
            data: {
              ...data,
              plan: plan.id,
              remaining: balance(data) + plan.credits,
              expiresAt: Math.max(
                Number(data.expiresAt) || 0,
                now() + plan.days * 86400000,
              ),
              updatedAt: now(),
            },
            ...(row.updateTime
              ? { updateTime: row.updateTime }
              : { createOnly: true }),
          },
          {
            type: "set",
            collection: LEDGER_COLLECTION,
            id: receiptId,
            createOnly: true,
            data: {
              account: id,
              plan: plan.id,
              amountCents: plan.amountCents,
              credits: plan.credits,
              createdAt: now(),
            },
          },
        ]);
        return { applied: true };
      } catch (error) {
        if (!conflict(error)) throw error;
      }
    }
    throw new ProductError("Плащането чака обработка.", "PAYMENT_RETRY", 503);
  }
  // Every ledger entry of one account (AI usage ai_… and receipts cs_…),
  // page by page in id order. One exact match on the account field, served
  // by its automatic single-field index.
  async function forEachLedgerPage(database, id, visit) {
    let startAfterId;
    for (;;) {
      const page = await database.query(LEDGER_COLLECTION, {
        filters: [{ field: "account", op: "EQUAL", value: id }],
        orderBy: { field: "__name__", direction: "ASCENDING" },
        limit: LEDGER_PAGE_SIZE,
        ...(startAfterId ? { startAfterId } : {}),
      });
      await visit(page.filter((entry) => entry?.data?.account === id));
      if (page.length < LEDGER_PAGE_SIZE) return;
      const next = page.at(-1)?.id;
      if (!next || next === startAfterId)
        throw new ProductError("Записите за плана временно не са достъпни.");
      startAfterId = next;
    }
  }
  // The person's daily counters that exist. They have no account field, so
  // they are read by exact id for every UTC day one can exist: from the
  // first counter ever written (or yesterday, if earlier) through tomorrow.
  async function personCounters(database, id) {
    const today = Math.floor(now() / DAY_MS) * DAY_MS;
    const wanted = [];
    for (
      let time = Math.min(PERSON_COUNTERS_SINCE, today - DAY_MS);
      time <= today + DAY_MS;
      time += DAY_MS
    ) {
      const day = new Date(time).toISOString().slice(0, 10);
      for (const name of Object.keys(PERSON_DAILY_COUNTERS))
        wanted.push({ name, day, id: `${name}-${day}-${id}` });
    }
    const found = [];
    for (let start = 0; start < wanted.length; start += COUNTER_READ_BATCH) {
      const batch = wanted.slice(start, start + COUNTER_READ_BATCH);
      const rows = await Promise.all(
        batch.map((counter) => database.get(LEDGER_COLLECTION, counter.id)),
      );
      rows.forEach((row, index) => {
        if (row) found.push({ ...batch[index], used: Number(row.data?.used) || 0 });
      });
    }
    return found;
  }
  // Account deletion: the plan, every AI usage record and every daily
  // counter of this person go. Payment receipts (cs_…) stay, because
  // accounting law keeps them; site-wide totals are not touched.
  async function deletePlanData(identity) {
    const id = productAccountId(identity);
    const database = db();
    let reservations = 0;
    let receiptsKept = 0;
    await forEachLedgerPage(database, id, async (entries) => {
      const usageEntries = entries.filter((entry) => entry.id.startsWith("ai_"));
      receiptsKept += entries.filter((entry) => entry.id.startsWith("cs_")).length;
      if (usageEntries.length)
        await database.commitOperations(
          usageEntries.map((entry) => ({
            type: "delete",
            collection: LEDGER_COLLECTION,
            id: entry.id,
          })),
        );
      reservations += usageEntries.length;
    });
    const counters = await personCounters(database, id);
    for (let start = 0; start < counters.length; start += LEDGER_PAGE_SIZE)
      await database.commitOperations(
        counters.slice(start, start + LEDGER_PAGE_SIZE).map((counter) => ({
          type: "delete",
          collection: LEDGER_COLLECTION,
          id: counter.id,
        })),
      );
    const stored = await database.get(ACCOUNT_COLLECTION, id);
    // Deleted even when the read found nothing, in case a request of the
    // person wrote it in between.
    await database.commitOperations([
      { type: "delete", collection: ACCOUNT_COLLECTION, id },
    ]);
    return {
      account: stored ? 1 : 0,
      reservations,
      counters: counters.length,
      receiptsKept,
    };
  }
  // The data copy: the plan as the site shows it, the stored dates, every
  // receipt, every AI usage record and the daily free counts. Plain values
  // only: the account code, record ids and payment ids are left out.
  async function exportPlanData(identity) {
    const id = productAccountId(identity);
    const database = db();
    const row = await database.get(ACCOUNT_COLLECTION, id);
    const stored = row?.data || null;
    const data = stored ? withStarterCredits(stored) : initial();
    const owner = identity.role === "owner";
    const number = (value) =>
      typeof value === "number" && Number.isFinite(value) ? value : null;
    const text = (value) => (typeof value === "string" ? value : null);
    const receipts = [];
    const usageEntries = [];
    await forEachLedgerPage(database, id, (entries) => {
      for (const { id: entryId, data: entry } of entries) {
        if (entryId.startsWith("cs_"))
          receipts.push({
            plan: text(entry.plan),
            amountCents: number(entry.amountCents),
            credits: number(entry.credits),
            createdAt: number(entry.createdAt),
          });
        else if (entryId.startsWith("ai_"))
          usageEntries.push({
            createdAt: number(entry.createdAt),
            credits: number(entry.credits),
            provider: text(entry.provider),
            model: text(entry.model),
            refundedAt: number(entry.refundedAt),
          });
      }
    });
    const days = new Map();
    for (const counter of await personCounters(database, id)) {
      const day = days.get(counter.day) || {
        day: counter.day,
        freeChats: 0,
        memoryChecks: 0,
      };
      day[PERSON_DAILY_COUNTERS[counter.name]] = counter.used;
      days.set(counter.day, day);
    }
    const byTime = (a, b) => (a.createdAt || 0) - (b.createdAt || 0);
    return {
      plan: owner ? "owner" : text(data.plan),
      remaining: owner ? null : balance(data),
      expiresAt: owner ? null : number(data.expiresAt),
      starterCredits: stored ? number(data.starterCredits) : null,
      createdAt: stored ? number(stored.createdAt) : null,
      updatedAt: stored ? number(stored.updatedAt) : null,
      receipts: receipts.sort(byTime),
      usage: usageEntries.sort(byTime),
      dailyCounts: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
    };
  }
  return {
    usage,
    reserve,
    refund,
    useFreeChat,
    useMemoryCheck,
    fulfill,
    deletePlanData,
    exportPlanData,
  };
}
let runtimeService;
export function getProductPlansService() {
  return (runtimeService ||= createProductPlansService());
}
// Account deletion: the person's plan, AI usage records and daily counters
// go; payment receipts stay. Returns { account, reservations, counters,
// receiptsKept }.
export function deletePlanData(identity) {
  return getProductPlansService().deletePlanData(identity);
}
// The data copy of the person's plan, receipts, AI usage and daily counts.
export function exportPlanData(identity) {
  return getProductPlansService().exportPlanData(identity);
}
