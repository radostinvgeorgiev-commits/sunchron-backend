import { AsyncLocalStorage } from "node:async_hooks";

// A turn in which the person picked a free-only model. Everything done for it
// runs inside this context, and every paid AI adapter refuses there: no other
// model answers, plans, remembers or draws on the side.
const context = new AsyncLocalStorage();

export const FREE_ONLY_PROVIDERS = new Set(["groq"]);

export const runFreeOnly = (run) => context.run(true, run);
export const isFreeOnlyTurn = () => context.getStore() === true;

export function assertPaidAiAllowed() {
  if (!isFreeOnlyTurn()) return;
  const error = new Error("Избран е само безплатният модел; платен AI не се пуска.");
  error.name = "FreeOnlyTurnError";
  error.code = "FREE_ONLY_BLOCKED";
  error.status = 503;
  throw error;
}
