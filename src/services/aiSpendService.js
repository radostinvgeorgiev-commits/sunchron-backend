import { randomUUID } from "node:crypto";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";

// Estimated AI spend for the month, from the token counts each provider
// returns. Provider balances cannot be read with an ordinary API key, so this
// is an estimate from list prices, shown next to a limit Радко sets himself.

export const AI_SPEND_COLLECTION = "synchron-ai-spend-v1";
const SETTINGS_ID = "settings";
const DEFAULT_LIMIT_USD = 10;
const MAX_LIMIT_USD = 10_000;
const MIN_RESERVATION_USD = 0.000001;
const DEFAULT_UNPRICED_RESERVATION_USD = 0.02;
const RESERVATION_TTL_MS = 15 * 60_000;
const MAX_CAS_ATTEMPTS = 8;

// USD per 1M tokens [input, output], standard tier, checked 2026-11-25.
// Prefix match, longest first, so dated or versioned ids resolve too.
export const AI_MODEL_PRICES = Object.freeze({
  "claude-haiku-5-5": [0.1, 0.5],
  "gpt-4.1-mini": [0.4, 1.6],
  "gpt-5.3-codex": [1.75, 14],
  "gemini-3.5-flash-lite": [0.3, 2.5],
  "gemini-3.8-flash": [0.75, 3.75],
  "grok-3-mini": [0.3, 0.5],
  // Vertex AI Model Garden list prices (checked 2026-11-26).
  "openai/gpt-oss-120b": [0.09, 0.36],
  "google/gemma-4-26b": [0.15, 0.6],
  "deepseek-ai/deepseek-v4.1-flash": [0.3, 1.2],
  "zai-org/glm-5.2": [1.4, 4.4],
});

export function priceForModel(model) {
  const id = String(model || "").toLowerCase().replace(/^models\//u, "");
  const match = Object.keys(AI_MODEL_PRICES)
    .sort((a, b) => b.length - a.length)
    .find((key) => id.startsWith(key));
  return match ? AI_MODEL_PRICES[match] : null;
}

export function estimateCostUsd(model, { inputTokens = 0, outputTokens = 0 } = {}) {
  const price = priceForModel(model);
  if (!price) return null;
  return (inputTokens * price[0] + outputTokens * price[1]) / 1_000_000;
}

function monthId(now) {
  return new Date(now()).toISOString().slice(0, 7);
}

function modelKey(model) {
  return String(model || "unknown")
    .replace(/^models\//u, "")
    .replace(/[^A-Za-z0-9._-]/gu, "_")
    .slice(0, 80);
}

const round = (value) => Math.round(value * 1_000_000) / 1_000_000;
const roundUp = (value) =>
  Math.ceil((Math.max(0, Number(value)) || 0) * 1_000_000) / 1_000_000;

function conflict(error) {
  return (
    [409, 412].includes(error?.upstreamStatus) ||
    ["FAILED_PRECONDITION", "ABORTED", "ALREADY_EXISTS"].includes(
      error?.upstreamErrorStatus,
    )
  );
}

function finiteNonNegative(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function currentReservations(data, at) {
  return Object.fromEntries(
    Object.entries(data?.reservations || {}).filter(([, reservation]) => {
      const amount = Number(reservation?.amountUsd);
      return (
        Number.isFinite(amount) &&
        amount > 0 &&
        Number(reservation?.expiresAt) > at
      );
    }),
  );
}

function reservedTotal(reservations) {
  return roundUp(
    Object.values(reservations).reduce(
      (total, reservation) => total + (Number(reservation?.amountUsd) || 0),
      0,
    ),
  );
}

export function estimateInputTokens(input) {
  let serialized;
  try {
    serialized = JSON.stringify(input ?? "");
  } catch {
    serialized = String(input ?? "");
  }
  // This intentionally overestimates typical text by at least 2x and also
  // covers multi-byte Bulgarian/Cyrillic payloads before a provider call.
  return Math.max(1, Math.ceil(Buffer.byteLength(serialized, "utf8") / 2));
}

function limitError({ totalUsd, reservedUsd, requestedUsd, limitUsd }) {
  const error = new Error(
    "Месечният лимит за AI разходи е достигнат. Платената операция е спряна.",
  );
  error.name = "AiSpendLimitError";
  error.status = 429;
  error.code = "AI_SPEND_LIMIT_REACHED";
  error.limitUsd = limitUsd;
  error.totalUsd = totalUsd;
  error.reservedUsd = reservedUsd;
  error.requestedUsd = requestedUsd;
  return error;
}

export function createAiSpendService({
  store,
  env = process.env,
  now = () => Date.now(),
} = {}) {
  let runtimeStore = store;
  const db = () => (runtimeStore ||= createFirestoreDocumentStore({ env }));

  const unpricedReservationUsd = () => {
    const configured = Number(env.AI_SPEND_UNPRICED_RESERVATION_USD);
    return Number.isFinite(configured) && configured >= MIN_RESERVATION_USD
      ? configured
      : DEFAULT_UNPRICED_RESERVATION_USD;
  };

  function reservationAmountUsd({
    model,
    inputTokens = 0,
    outputTokens = 0,
    fixedCostUsd,
  }) {
    const fixed = Number(fixedCostUsd);
    if (Number.isFinite(fixed) && fixed > 0) return roundUp(fixed);
    const priced = estimateCostUsd(model, {
      inputTokens: finiteNonNegative(inputTokens),
      outputTokens: finiteNonNegative(outputTokens),
    });
    return roundUp(
      Math.max(MIN_RESERVATION_USD, priced ?? unpricedReservationUsd()),
    );
  }

  // Council fires several providers at once; writes from this instance go
  // one after another so they do not fight over the same month document.
  let queue = Promise.resolve();
  function record(usage) {
    const run = queue.then(() => writeRecord(usage));
    queue = run.catch(() => {});
    return run;
  }

  async function writeRecord({
    provider,
    model,
    inputTokens = 0,
    outputTokens = 0,
    reservationId,
  }) {
    if (reservationId) {
      return settleReservation(reservationId, undefined, {
        provider,
        model,
        inputTokens,
        outputTokens,
      });
    }
    const cost = estimateCostUsd(model, { inputTokens, outputTokens });
    const key = modelKey(model);
    const id = monthId(now);
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      const row = await db().get(AI_SPEND_COLLECTION, id, { includeMetadata: true });
      const data = row?.data || { month: id, totalUsd: 0, models: {} };
      const entry = data.models?.[key] || {
        provider: String(provider || ""),
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        usd: 0,
        priced: cost !== null,
      };
      const next = {
        ...data,
        totalUsd: round((Number(data.totalUsd) || 0) + (cost || 0)),
        models: {
          ...data.models,
          [key]: {
            ...entry,
            calls: entry.calls + 1,
            inputTokens: entry.inputTokens + inputTokens,
            outputTokens: entry.outputTokens + outputTokens,
            usd: round((Number(entry.usd) || 0) + (cost || 0)),
            priced: cost !== null,
          },
        },
        updatedAt: now(),
      };
      try {
        await db().commitOperations([
          {
            type: "set",
            collection: AI_SPEND_COLLECTION,
            id,
            data: next,
            ...(row?.updateTime ? { updateTime: row.updateTime } : { createOnly: true }),
          },
        ]);
        return;
      } catch (error) {
        if (!conflict(error) || attempt === MAX_CAS_ATTEMPTS - 1) throw error;
      }
    }
  }

  async function settingsRow() {
    return db().get(AI_SPEND_COLLECTION, SETTINGS_ID, {
      includeMetadata: true,
    });
  }

  function settingLimit(row) {
    const value = Number(row?.data?.limitUsd);
    return Number.isFinite(value) && value > 0 ? value : DEFAULT_LIMIT_USD;
  }

  function monthOperation(row, id, data) {
    return {
      type: "set",
      collection: AI_SPEND_COLLECTION,
      id,
      data,
      ...(row?.updateTime
        ? { updateTime: row.updateTime }
        : { createOnly: true }),
    };
  }

  function settingsLockOperation(row, at) {
    return {
      type: "set",
      collection: AI_SPEND_COLLECTION,
      id: SETTINGS_ID,
      data:
        row?.data || {
          limitUsd: DEFAULT_LIMIT_USD,
          createdAt: at,
          updatedAt: at,
        },
      ...(row?.updateTime
        ? { updateTime: row.updateTime }
        : { createOnly: true }),
    };
  }

  async function reserve({
    provider = "",
    model = "",
    input = null,
    inputTokens,
    outputTokens = 0,
    maxOutputTokens = 0,
    fixedCostUsd,
    kind = "request",
  } = {}) {
    const promptTokens =
      inputTokens === undefined
        ? estimateInputTokens(input)
        : finiteNonNegative(inputTokens);
    const outputEstimate = Math.max(
      finiteNonNegative(outputTokens),
      finiteNonNegative(maxOutputTokens),
    );
    const amountUsd = reservationAmountUsd({
      model,
      inputTokens: promptTokens,
      outputTokens: outputEstimate,
      fixedCostUsd,
    });
    const id = monthId(now);
    const reservationId = `ai_${id}_${randomUUID()}`;

    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      const at = now();
      const [monthRow, settings] = await Promise.all([
        db().get(AI_SPEND_COLLECTION, id, { includeMetadata: true }),
        settingsRow(),
      ]);
      const data = monthRow?.data || {
        month: id,
        totalUsd: 0,
        models: {},
        reservations: {},
      };
      const reservations = currentReservations(data, at);
      const totalUsd = finiteNonNegative(data.totalUsd);
      const alreadyReservedUsd = reservedTotal(reservations);
      const limitUsd = settingLimit(settings);
      if (roundUp(totalUsd + alreadyReservedUsd + amountUsd) > limitUsd) {
        throw limitError({
          totalUsd,
          reservedUsd: alreadyReservedUsd,
          requestedUsd: amountUsd,
          limitUsd,
        });
      }
      const reservation = {
        provider: String(provider || "").slice(0, 80),
        model: String(model || "").slice(0, 160),
        kind: String(kind || "request").slice(0, 40),
        amountUsd,
        inputTokens: promptTokens,
        outputTokens: outputEstimate,
        createdAt: at,
        expiresAt: at + RESERVATION_TTL_MS,
      };
      try {
        await db().commitOperations([
          monthOperation(monthRow, id, {
            ...data,
            month: id,
            reservations: {
              ...reservations,
              [reservationId]: reservation,
            },
            updatedAt: at,
          }),
          // A concurrent limit change must lose or win atomically with the
          // reservation; otherwise a stale high limit could be used.
          settingsLockOperation(settings, at),
        ]);
        return Object.freeze({
          id: reservationId,
          month: id,
          amountUsd,
          settle: (usage) =>
            settleReservation(reservationId, id, {
              provider: String(usage?.provider || provider),
              model: String(usage?.model || model),
              inputTokens: finiteNonNegative(usage?.inputTokens),
              outputTokens: finiteNonNegative(usage?.outputTokens),
            }),
          release: () => releaseReservation(reservationId, id),
        });
      } catch (error) {
        if (!conflict(error) || attempt === MAX_CAS_ATTEMPTS - 1) throw error;
      }
    }
  }

  async function settleReservation(
    reservationId,
    reservationMonth,
    { provider = "", model = "", inputTokens = 0, outputTokens = 0 },
  ) {
    const safeId = String(reservationId || "");
    if (!safeId) return false;
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      const at = now();
      const encodedMonth = safeId.match(/^ai_(\d{4}-\d{2})_/u)?.[1];
      const id = reservationMonth || encodedMonth || monthId(() => at);
      const row = await db().get(AI_SPEND_COLLECTION, id, {
        includeMetadata: true,
      });
      const data = row?.data;
      const reservations = currentReservations(data, at);
      const reservation = reservations[safeId];
      if (!reservation) return false;
      const actualModel = String(model || reservation.model);
      const hasUsage =
        finiteNonNegative(inputTokens) > 0 ||
        finiteNonNegative(outputTokens) > 0;
      const actualCost = hasUsage
        ? estimateCostUsd(actualModel, {
            inputTokens: finiteNonNegative(inputTokens),
            outputTokens: finiteNonNegative(outputTokens),
          })
        : null;
      const actualUsd = roundUp(actualCost ?? reservation.amountUsd);
      const key = modelKey(actualModel);
      const entry = data.models?.[key] || {
        provider: String(provider || reservation.provider || ""),
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        usd: 0,
        priced: actualCost !== null,
      };
      const { [safeId]: _finished, ...remainingReservations } = reservations;
      const next = {
        ...data,
        totalUsd: round(
          finiteNonNegative(data.totalUsd) + finiteNonNegative(actualUsd),
        ),
        reservations: remainingReservations,
        models: {
          ...data.models,
          [key]: {
            ...entry,
            provider: String(provider || entry.provider || ""),
            calls: entry.calls + 1,
            inputTokens:
              entry.inputTokens + finiteNonNegative(inputTokens),
            outputTokens:
              entry.outputTokens + finiteNonNegative(outputTokens),
            usd: round((Number(entry.usd) || 0) + actualUsd),
            priced: actualCost !== null,
          },
        },
        updatedAt: at,
      };
      try {
        await db().commitOperations([
          monthOperation(row, id, next),
        ]);
        return {
          settled: true,
          actualUsd,
          reservationUsd: reservation.amountUsd,
          overrunUsd: roundUp(
            Math.max(0, actualUsd - Number(reservation.amountUsd)),
          ),
        };
      } catch (error) {
        if (!conflict(error) || attempt === MAX_CAS_ATTEMPTS - 1) throw error;
      }
    }
    return false;
  }

  async function releaseReservation(reservationId, reservationMonth) {
    const safeId = String(reservationId || "");
    if (!safeId) return false;
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      const at = now();
      const encodedMonth = safeId.match(/^ai_(\d{4}-\d{2})_/u)?.[1];
      const id = reservationMonth || encodedMonth || monthId(() => at);
      const row = await db().get(AI_SPEND_COLLECTION, id, {
        includeMetadata: true,
      });
      const data = row?.data;
      const reservations = currentReservations(data, at);
      if (!reservations[safeId]) return false;
      const { [safeId]: _released, ...remainingReservations } = reservations;
      try {
        await db().commitOperations([
          monthOperation(row, id, {
            ...data,
            reservations: remainingReservations,
            updatedAt: at,
          }),
        ]);
        return true;
      } catch (error) {
        if (!conflict(error) || attempt === MAX_CAS_ATTEMPTS - 1) throw error;
      }
    }
    return false;
  }

  async function summary() {
    const id = monthId(now);
    const at = now();
    const [month, settings] = await Promise.all([
      db().get(AI_SPEND_COLLECTION, id, { includeMetadata: true }),
      db().get(AI_SPEND_COLLECTION, SETTINGS_ID, { includeMetadata: true }),
    ]);
    const data = month?.data || {};
    const limitUsd = settingLimit(settings);
    const models = Object.entries(data.models || {})
      .map(([model, value]) => ({ model, ...value }))
      .sort((a, b) => (b.usd || 0) - (a.usd || 0));
    const totalUsd = Number(data.totalUsd) || 0;
    const reservations = currentReservations(data, at);
    const reservedUsd = reservedTotal(reservations);
    const projectedUsd = round(totalUsd + reservedUsd);
    return {
      month: id,
      totalUsd: round(totalUsd),
      reservedUsd,
      projectedUsd,
      limitUsd,
      remainingUsd: round(Math.max(0, limitUsd - projectedUsd)),
      activeReservations: Object.keys(reservations).length,
      hardLimit: true,
      percent: Math.min(100, Math.round((projectedUsd / limitUsd) * 1000) / 10),
      models,
      estimated: true,
    };
  }

  async function setLimit(value) {
    const limitUsd = Number(value);
    if (!Number.isFinite(limitUsd) || limitUsd <= 0 || limitUsd > MAX_LIMIT_USD) {
      const error = new Error("Лимитът трябва да е между $0.01 и $10 000.");
      error.status = 400;
      error.code = "AI_SPEND_INVALID_LIMIT";
      throw error;
    }
    const roundedLimit = Math.round(limitUsd * 100) / 100;
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      const row = await settingsRow();
      try {
        await db().set(
          AI_SPEND_COLLECTION,
          SETTINGS_ID,
          {
            ...row?.data,
            limitUsd: roundedLimit,
            updatedAt: now(),
          },
          row?.updateTime
            ? { updateTime: row.updateTime }
            : { createOnly: true },
        );
        break;
      } catch (error) {
        if (!conflict(error) || attempt === MAX_CAS_ATTEMPTS - 1) throw error;
      }
    }
    return summary();
  }

  return { reserve, record, summary, setLimit };
}

let defaultService = null;
export function getAiSpendService() {
  return (defaultService ||= createAiSpendService());
}
