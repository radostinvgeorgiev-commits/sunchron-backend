import { AsyncLocalStorage } from "node:async_hooks";
import { PROJECT_REFERENCE_HEADER } from "./projectConversationContextService.js";
import { getAiSpendService } from "./aiSpendService.js";
import { logSafeError } from "../utils/safeLogging.js";
import { assertMicrosoftOwnedAiProvider } from "../config/microsoftOnlyPolicy.js";
import {
  getProductPlansService,
  ProductError,
  PUBLIC_REQUEST_CREDITS,
} from "./productPlansService.js";
const context = new AsyncLocalStorage();
export function createPublicAiBudgetContext({
  reserve = (identity, credits, details) =>
    getProductPlansService().reserve(identity, credits, details),
  refund = (identity, reservationId) =>
    getProductPlansService().refund(identity, reservationId),
  reserveSpend = (details) => getAiSpendService().reserve(details),
  env = process.env,
} = {}) {
  return (req, _res, next) => {
    return context.run(
      { identity: req.owner, calls: 0, reserve, refund, reserveSpend, env },
      next,
    );
  };
}
export const publicAiBudgetContext = createPublicAiBudgetContext();
// A plain conversation turn with an economical model: its text calls cost no
// units. Pictures, files, voice and drawings in the same turn still do.
export function markFreeChatTurn() {
  const scope = context.getStore();
  if (scope) scope.free = true;
}
export function isFreeChatTurn() {
  return context.getStore()?.free === true;
}
// A call the site makes for itself inside a person's request (the memory
// check before a write at once) costs the person nothing and is not one of
// their attempts.
export function outsidePublicAiBudget(run) {
  return context.exit(run);
}
export function publicAiOutputLimit() {
  const scope = context.getStore();
  return scope && scope.identity?.role !== "owner" ? 1024 : null;
}
export const PUBLIC_TEXT_RESERVATION_OUTPUT_TOKENS = 32768;
export const PUBLIC_FILE_RESERVATION_USD = 0.02;
export const PUBLIC_IMAGE_RESERVATION_USD = 0.02;
export const PUBLIC_VOICE_RESERVATION_USD = 0.01;
export const PUBLIC_VIDEO_RESERVATION_USD = 1.5;
export const PUBLIC_CLAUDE_WORK_RESERVATION_USD = 0.1;
export const PUBLIC_LIVE_RESERVATION_USD = 0.1;

async function reserveAiSpend(details) {
  assertMicrosoftOwnedAiProvider(
    details?.provider,
    context.getStore()?.env || process.env,
  );
  const reserve =
    context.getStore()?.reserveSpend ||
    ((value) => getAiSpendService().reserve(value));
  try {
    return await reserve(details);
  } catch (error) {
    if (error?.code === "AI_SPEND_LIMIT_REACHED") {
      throw new ProductError(error.message, error.code, error.status);
    }
    throw error;
  }
}

export async function releasePublicAiSpend(reservation) {
  return typeof reservation?.release === "function"
    ? reservation.release()
    : false;
}

export async function settlePublicAiSpend(reservation, usage = {}) {
  return typeof reservation?.settle === "function"
    ? reservation.settle(usage)
    : false;
}

async function reserveWithProduct({
  spend,
  credits = 0,
  provider = "",
  model = "",
}) {
  const scope = context.getStore();
  const reservation = await reserveAiSpend(spend);
  let productReservationId;
  try {
    if (
      credits > 0 &&
      scope?.identity &&
      scope.identity.role !== "owner"
    ) {
      productReservationId = await scope.reserve(scope.identity, credits, {
        provider,
        model,
      });
    }
    return { spendReservation: reservation, productReservationId, scope };
  } catch (error) {
    await releasePublicAiSpend(reservation).catch((releaseError) => {
      logSafeError("[AI spend] reservation rollback failed", releaseError);
    });
    throw error;
  }
}

async function refundableReservation(options) {
  const reserved = await reserveWithProduct(options);
  let finished = false;
  const refund = async () => {
    if (finished) return false;
    finished = true;
    let released = false;
    let productRefund = false;
    try {
      released = await releasePublicAiSpend(reserved.spendReservation);
    } catch (error) {
      logSafeError("[AI spend] reservation release failed", error);
    }
    try {
      productRefund =
        reserved.productReservationId && reserved.scope
          ? await reserved.scope.refund(
              reserved.scope.identity,
              reserved.productReservationId,
            )
          : false;
    } catch (error) {
      logSafeError("[AI budget] credit refund failed", error);
    }
    return Boolean(released || productRefund);
  };
  refund.settle = async (usage = {}) => {
    if (finished) return false;
    finished = true;
    return settlePublicAiSpend(reserved.spendReservation, usage);
  };
  return refund;
}

// A picture or PDF costs more than a text turn: one call, fixed price.
export const PUBLIC_FILE_CREDITS = 2;
export async function reservePublicAiFile(provider = "", model = "") {
  const scope = context.getStore();
  if (scope?.identity?.role !== "owner" && scope?.calls >= 6)
    throw new ProductError(
      "Достигнат е лимитът за опити в тази задача.",
      "AI_ATTEMPT_LIMIT",
      429,
    );
  const reserved = await reserveWithProduct({
    spend: {
      provider,
      model,
      kind: "file",
      fixedCostUsd: PUBLIC_FILE_RESERVATION_USD,
    },
    credits: PUBLIC_FILE_CREDITS,
    provider,
    model,
  });
  if (scope) scope.calls++;
  return reserved.spendReservation;
}
// A meeting recording is priced by size: 2 units per started 10 MB
// (about 10 minutes of a phone voice memo), whatever the number of calls.
export function meetingCredits(bytes = 0) {
  return PUBLIC_FILE_CREDITS * Math.max(1, Math.ceil(Number(bytes || 0) / (10 * 1024 * 1024)));
}
export async function reservePublicAiMeeting(bytes, provider = "", model = "") {
  const credits = meetingCredits(bytes);
  const reserved = await reserveWithProduct({
    spend: {
      provider,
      model,
      kind: "meeting",
      fixedCostUsd:
        PUBLIC_VOICE_RESERVATION_USD * Math.max(1, credits / PUBLIC_FILE_CREDITS),
    },
    credits,
    provider,
    model,
  });
  return reserved.spendReservation;
}
export const PUBLIC_CONTEXT_LIMIT = 32000;
// A member's long conversation used to stop with "Контекстът е твърде дълъг"
// after about ten exchanges. Instead the oldest turns are left out, as a person
// forgets the start of a long talk; the instructions and the newest message
// always stay. The linked-chats reference, which comes before the history,
// goes only when no older turn is left to drop. Only applies inside a
// member's request (the owner has no cap).
export function fitPublicAiInput(input, limit = PUBLIC_CONTEXT_LIMIT) {
  const scope = context.getStore();
  if (!scope || scope.identity?.role === "owner" || !Array.isArray(input))
    return input;
  const size = (items) => JSON.stringify(items).length;
  if (size(input) <= limit) return input;
  const kept = [...input];
  // Drops the oldest items `canDrop` allows until the input fits; the newest
  // item is never dropped.
  const dropOldest = (canDrop) => {
    for (let index = 0; index < kept.length - 1 && size(kept) > limit; ) {
      if (canDrop(kept[index])) kept.splice(index, 1);
      else index += 1;
    }
  };
  dropOldest((item) => item?.role !== "system" && !isLinkedChatsReference(item));
  dropOldest((item) => item?.role !== "system");
  return kept;
}

// The linked-chats reference: the user item that starts with the header
// buildProjectConversationReference writes.
function isLinkedChatsReference(item) {
  return (
    item?.role === "user" &&
    typeof item.content === "string" &&
    item.content.startsWith(PROJECT_REFERENCE_HEADER)
  );
}
export async function reservePublicAiCall(
  input,
  provider = "",
  model = "",
  credits = PUBLIC_REQUEST_CREDITS,
  spendOptions = {},
) {
  const scope = context.getStore();
  if (
    JSON.stringify(input || "").length > PUBLIC_CONTEXT_LIMIT &&
    scope?.identity?.role !== "owner"
  )
    throw new ProductError(
      "Контекстът е твърде дълъг. Започни нов разговор.",
      "AI_CONTEXT_LIMIT",
      413,
    );
  if (scope?.identity?.role !== "owner" && scope?.calls >= 6)
    throw new ProductError(
      "Достигнат е лимитът за опити в тази задача.",
      "AI_ATTEMPT_LIMIT",
      429,
    );
  const maxOutputTokens =
    Number.isInteger(spendOptions.maxOutputTokens) &&
    spendOptions.maxOutputTokens > 0
      ? spendOptions.maxOutputTokens
      : PUBLIC_TEXT_RESERVATION_OUTPUT_TOKENS;
  const reserved = await reserveWithProduct({
    spend: {
      provider,
      model,
      kind: spendOptions.kind || "text",
      input,
      maxOutputTokens: maxOutputTokens || PUBLIC_TEXT_RESERVATION_OUTPUT_TOKENS,
      ...(spendOptions.fixedCostUsd
        ? { fixedCostUsd: spendOptions.fixedCostUsd }
        : {}),
    },
    credits: scope?.free ? 0 : credits,
    provider,
    model,
  });
  if (scope) scope.calls++;
  return reserved.spendReservation;
}
// A drawn picture: about 1.1 US cents at cost, so two credits.
export const PUBLIC_IMAGE_CREDITS = 2;
export async function reservePublicAiImage(provider = "", model = "") {
  const scope = context.getStore();
  const reserved = await reserveWithProduct({
    spend: {
      provider,
      model,
      kind: "image",
      fixedCostUsd: PUBLIC_IMAGE_RESERVATION_USD,
    },
    credits: PUBLIC_IMAGE_CREDITS,
    provider,
    model,
  });
  if (scope) scope.calls++;
  return reserved.spendReservation;
}
// Turning speech into text is cheap: one credit per recording.
export const PUBLIC_VOICE_CREDITS = 1;
export async function reservePublicAiVoice(provider = "", model = "") {
  const scope = context.getStore();
  const reserved = await reserveWithProduct({
    spend: {
      provider,
      model,
      kind: "voice",
      fixedCostUsd: PUBLIC_VOICE_RESERVATION_USD,
    },
    credits: PUBLIC_VOICE_CREDITS,
    provider,
    model,
  });
  if (scope) scope.calls++;
  return reserved.spendReservation;
}
export const PUBLIC_LIVE_CREDITS = 2;
export async function reservePublicAiLive(provider = "", model = "") {
  const scope = context.getStore();
  const reserved = await reserveWithProduct({
    spend: {
      provider,
      model,
      kind: "live-voice",
      fixedCostUsd: PUBLIC_LIVE_RESERVATION_USD,
    },
    credits: PUBLIC_LIVE_CREDITS,
    provider,
    model,
  });
  if (scope) scope.calls++;
  return reserved.spendReservation;
}
// A generated video (Gemini Omni Flash, up to 10 seconds at 720p with sound):
// about 1 US dollar at cost, so 100 units. Units are given back when the
// video could not be made. Returns a function that does that refund.
export const PUBLIC_VIDEO_CREDITS = 100;
export async function reservePublicAiVideo(provider = "", model = "") {
  const scope = context.getStore();
  const refund = await refundableReservation({
    spend: {
      provider,
      model,
      kind: "video",
      fixedCostUsd: PUBLIC_VIDEO_RESERVATION_USD,
    },
    credits: PUBLIC_VIDEO_CREDITS,
    provider,
    model,
  });
  if (scope) scope.calls++;
  return refund;
}
// A task for "Работа с Claude": several Claude turns in Anthropic's container,
// with skills and up to five web searches. About 5-8 US cents at most with
// the economical model, so 10 units. Units come back if nothing was made.
export const PUBLIC_CLAUDE_WORK_CREDITS = 10;
export async function reservePublicAiClaudeWork(provider = "", model = "") {
  const scope = context.getStore();
  const refund = await refundableReservation({
    spend: {
      provider,
      model,
      kind: "work",
      fixedCostUsd: PUBLIC_CLAUDE_WORK_RESERVATION_USD,
    },
    credits: PUBLIC_CLAUDE_WORK_CREDITS,
    provider,
    model,
  });
  if (scope) scope.calls++;
  return refund;
}
