import { AsyncLocalStorage } from "node:async_hooks";
import { PROJECT_REFERENCE_HEADER } from "./projectConversationContextService.js";
import {
  getProductPlansService,
  ProductError,
  PUBLIC_REQUEST_CREDITS,
} from "./productPlansService.js";
const context = new AsyncLocalStorage();
const prepaidAdapter = new AsyncLocalStorage();
export function createPublicAiBudgetContext({
  reserve = (identity, credits, details) =>
    getProductPlansService().reserve(identity, credits, details),
  refund = (identity, reservationId) =>
    getProductPlansService().refund(identity, reservationId),
} = {}) {
  return (req, _res, next) => {
    if (req.owner?.role === "owner") return next();
    return context.run({ identity: req.owner, calls: 0, reserve, refund }, next);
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
  return context.getStore() ? 1024 : null;
}
// A picture or PDF costs more than a text turn: one call, fixed price.
export const PUBLIC_FILE_CREDITS = 2;
export async function reservePublicAiFile(provider = "", model = "") {
  const scope = context.getStore();
  if (!scope) return;
  if (scope.calls >= 6)
    throw new ProductError(
      "Достигнат е лимитът за опити в тази задача.",
      "AI_ATTEMPT_LIMIT",
      429,
    );
  scope.calls++;
  await scope.reserve(scope.identity, PUBLIC_FILE_CREDITS, { provider, model });
}
// A meeting recording is priced by size: 2 units per started 10 MB
// (about 10 minutes of a phone voice memo), whatever the number of calls.
export function meetingCredits(bytes = 0) {
  return PUBLIC_FILE_CREDITS * Math.max(1, Math.ceil(Number(bytes || 0) / (10 * 1024 * 1024)));
}
export async function reservePublicAiMeeting(bytes, provider = "", model = "") {
  const scope = context.getStore();
  if (!scope) return;
  await scope.reserve(scope.identity, meetingCredits(bytes), { provider, model });
}
export const PUBLIC_CONTEXT_LIMIT = 32000;
// A member's long conversation used to stop with "Контекстът е твърде дълъг"
// after about ten exchanges. Instead the oldest turns are left out, as a person
// forgets the start of a long talk; the instructions and the newest message
// always stay. The linked-chats reference, which comes before the history,
// goes only when no older turn is left to drop. Only applies inside a
// member's request (the owner has no cap).
export function fitPublicAiInput(input, limit = PUBLIC_CONTEXT_LIMIT) {
  if (!context.getStore() || !Array.isArray(input)) return input;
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
export async function reservePublicAiCall(input, provider = "", model = "", credits = PUBLIC_REQUEST_CREDITS) {
  const scope = context.getStore();
  if (!scope) return;
  if (JSON.stringify(input || "").length > PUBLIC_CONTEXT_LIMIT)
    throw new ProductError(
      "Контекстът е твърде дълъг. Започни нов разговор.",
      "AI_CONTEXT_LIMIT",
      413,
    );
  // The trusted media caller has already purchased one specialized call.
  // This receipt is local to that callback, single-use, and bound to the
  // same account context/provider/model. It never suppresses input/output
  // caps or lets a fallback/provider change reuse the reservation.
  const receipt = prepaidAdapter.getStore();
  if (receipt?.scope === scope) {
    if (receipt.used || receipt.provider !== provider || receipt.model !== model)
      throw new ProductError("Разрешеният медиен опит вече е използван или променен.", "AI_MEDIA_RESERVATION_MISMATCH", 409);
    receipt.used = true;
    return;
  }
  if (scope.calls >= 6)
    throw new ProductError(
      "Достигнат е лимитът за опити в тази задача.",
      "AI_ATTEMPT_LIMIT",
      429,
    );
  scope.calls++;
  if (scope.free) return;
  await scope.reserve(scope.identity, credits, { provider, model });
}
// A drawn picture: about 1.1 US cents at cost, so two credits.
export const PUBLIC_IMAGE_CREDITS = 2;
export async function reservePublicAiImage(provider = "", model = "") {
  const scope = context.getStore();
  if (!scope) return;
  scope.calls++;
  await scope.reserve(scope.identity, PUBLIC_IMAGE_CREDITS, { provider, model });
}
// Turning speech into text is cheap: one credit per recording.
export const PUBLIC_VOICE_CREDITS = 1;
export async function reservePublicAiVoice(provider = "", model = "") {
  const scope = context.getStore();
  if (!scope) return;
  scope.calls++;
  await scope.reserve(scope.identity, PUBLIC_VOICE_CREDITS, { provider, model });
}
// A specialized Vertex call also enters the generic text adapter. Reserve
// the advertised specialized price once, then consume one exact scoped
// receipt at the adapter's own charge gate. Non-Vertex file providers keep
// their existing reservePublicAiFile call; a second attempt requires a new
// explicit user request, not another call within this receipt.
export async function runPublicAiMediaAdapter(kind, provider, model, input, run) {
  const scope = context.getStore();
  if (!scope) return run();
  if (JSON.stringify(fitPublicAiInput(input) || "").length > PUBLIC_CONTEXT_LIMIT)
    throw new ProductError("Контекстът е твърде дълъг. Започни нов разговор.", "AI_CONTEXT_LIMIT", 413);
  if (!["voice", "file", "image"].includes(kind) || prepaidAdapter.getStore()?.scope === scope || scope.calls >= 6)
    throw new ProductError("Достигнат е лимитът за медийни опити.", "AI_ATTEMPT_LIMIT", 429);
  if (kind === "voice") await reservePublicAiVoice(provider, model);
  else if (kind === "image") await reservePublicAiImage(provider, model);
  else await reservePublicAiFile(provider, model);
  return prepaidAdapter.run({ scope, provider, model, used: false }, run);
}
// A generated video (Gemini Omni Flash, up to 10 seconds at 720p with sound):
// about 1 US dollar at cost, so 100 units. Units are given back when the
// request was proved not to have been dispatched or explicitly rejected
// at the start. Accepted/uncertain attempts are not automatically refunded.
// Returns a function that attempts the refund when that proof exists.
export const PUBLIC_VIDEO_CREDITS = 100;
export async function reservePublicAiVideo(provider = "", model = "") {
  const scope = context.getStore();
  if (!scope) return async () => false;
  scope.calls++;
  const reservationId = await scope.reserve(scope.identity, PUBLIC_VIDEO_CREDITS, { provider, model });
  let returned = false;
  return async () => {
    if (returned || !reservationId || !scope.refund) return false;
    returned = true;
    return scope.refund(scope.identity, reservationId);
  };
}
// A task for "Работа с Claude": several Claude turns in Anthropic's container,
// with skills and up to five web searches. About 5-8 US cents at most with
// the economical model, so 10 units. Units come back if nothing was made.
export const PUBLIC_CLAUDE_WORK_CREDITS = 10;
export async function reservePublicAiClaudeWork(provider = "", model = "") {
  const scope = context.getStore();
  if (!scope) return async () => false;
  scope.calls++;
  const reservationId = await scope.reserve(scope.identity, PUBLIC_CLAUDE_WORK_CREDITS, { provider, model });
  let returned = false;
  return async () => {
    if (returned || !reservationId || !scope.refund) return false;
    returned = true;
    return scope.refund(scope.identity, reservationId);
  };
}
