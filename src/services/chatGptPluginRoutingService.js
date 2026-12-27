import {
  getAiProviderTimeoutMs,
  getConfiguredAiProvider,
  getDefaultChatModel,
  isAiProviderConfigured,
  NovariumError,
  requestAiResponse,
} from "./novariumService.js";
import { VertexAiGeminiError } from "./vertexAiGeminiService.js";
import { VertexOpenModelError } from "./vertexOpenModelsService.js";
import { ProductError } from "./productPlansService.js";
import { selectSmartModel, AUTO_FALLBACK_MODEL } from "./smartRoutingService.js";
import {
  buildPickedModelBackupNote,
  buildVertexBackupNote,
  resolveWorkAgentModel,
  resolveWorkAgentProvider,
  withVertexBackup,
} from "./workModeService.js";
import { logSafeError, safeErrorMetadata } from "../utils/safeLogging.js";

// The connector has no model picker. Reuse the site's default/auto model
// selection, with at most ONE configured backup. No retry on an uncertain
// transport failure/timeout or when the budget rejects a request.
const PRIMARY_DEADLINE = 120_000;
const BACKUP_DEADLINE = 30_000;
const SAFE_MODEL = /^[A-Za-z0-9._:/-]{1,120}$/u;
const providerFailure = (error) => error instanceof NovariumError || error instanceof VertexAiGeminiError || error instanceof VertexOpenModelError;
// A generic HTTP 400/403/429 can be safety or spend/quota denial. Only
// explicit configuration/authentication/model-unavailable rejections permit
// fallback. An unknown provider result, refusal, quota or rate limit stops.
const safeFallbackCodes = new Set([
  "OPENAI_NOT_CONFIGURED", "GEMINI_NOT_CONFIGURED", "GROK_NOT_CONFIGURED", "CLAUDE_NOT_CONFIGURED",
  "VERTEX_GEMINI_DISABLED", "VERTEX_GEMINI_API_DISABLED", "VERTEX_GEMINI_MODEL_NOT_FOUND",
  "VERTEX_GEMINI_UNAUTHORIZED", "VERTEX_GEMINI_ADC_AUTH_FAILED",
  "VERTEX_OPEN_MODEL_DISABLED", "VERTEX_OPEN_MODEL_AUTH_FAILED", "VERTEX_OPEN_MODEL_NOT_FOUND",
]);
const knownRejection = (error) => providerFailure(error) && (
  safeFallbackCodes.has(error.code) ||
  (error.status === 401 && /^(OPENAI|GEMINI|GROK|CLAUDE)_UPSTREAM_ERROR$/u.test(error.code || ""))
);

export class ChatGptPluginError extends Error {
  constructor(message, code, status = 503, provider) {
    super(message);
    this.name = "ChatGptPluginError";
    this.code = code;
    this.status = status;
    if (provider) this.provider = provider;
  }
}

function providerError(error, provider, timedOut = false) {
  if (error instanceof ProductError || error instanceof ChatGptPluginError) return error;
  const metadata = safeErrorMetadata(error);
  const code = timedOut ? "PLUGIN_AI_TIMEOUT" : providerFailure(error) && /^(?:OPENAI|GEMINI|GROK|CLAUDE|VERTEX|AI)_[A-Z0-9_]+$/u.test(metadata.code || "")
    ? metadata.code : "PLUGIN_AI_PROVIDER_ERROR";
  return new ChatGptPluginError(
    `NovariumAI could not obtain a response from ${provider} (${code}).`,
    code,
    timedOut ? 504 : metadata.status || 503,
    provider,
  );
}

async function boundedAsk(ask, options, signal) {
  // AbortSignal is passed to the actual adapter; race the same signal so a
  // non-responsive implementation cannot hold the connector open indefinitely.
  // Timeout is never retried, because an upstream result or charge is uncertain.
  if (signal.aborted) throw signal.reason;
  let rejectDeadline;
  const deadline = new Promise((_, reject) => { rejectDeadline = reject; });
  const abort = () => rejectDeadline(signal.reason || new Error("Provider deadline"));
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([Promise.resolve().then(() => ask(options)), deadline]);
  } finally { signal.removeEventListener("abort", abort); }
}

export async function requestChatGptPluginAnswer({ env = process.env, input, question, ask = requestAiResponse }) {
  const configuredDefault = getConfiguredAiProvider(env);
  if (!configuredDefault) throw new ChatGptPluginError("NovariumAI AI provider configuration is invalid.", "PLUGIN_AI_PROVIDER_INVALID");
  const configured = (provider) => isAiProviderConfigured(provider, env);
  const smartModel = selectSmartModel({ mode: "chat", message: question, defaultProvider: configuredDefault, isProviderConfigured: configured });
  const selectedProvider = resolveWorkAgentProvider(smartModel) || configuredDefault;
  const selectedModel = resolveWorkAgentModel(smartModel) || getDefaultChatModel(selectedProvider, env);
  const primary = { provider: selectedProvider, model: selectedModel };
  let attempts = configured(selectedProvider) ? [primary] : [];
  if (selectedProvider === "vertex-gemini" && configuredDefault !== selectedProvider && configured(configuredDefault)) {
    attempts.push({ provider: configuredDefault, model: getDefaultChatModel(configuredDefault, env) });
  } else if (selectedProvider === "vertex-gemini" && smartModel && configured("vertex-open")) {
    attempts.push({ provider: "vertex-open", model: resolveWorkAgentModel(AUTO_FALLBACK_MODEL) });
  } else if (attempts.length) {
    attempts = withVertexBackup(attempts, { configured: configured("vertex-gemini") });
  } else if (selectedProvider !== "vertex-gemini" && configured("vertex-gemini")) {
    attempts.push({ provider: "vertex-gemini" });
  }
  attempts = attempts.slice(0, 2);
  if (!attempts.length) throw new ChatGptPluginError("No NovariumAI provider is configured for this request.", "PLUGIN_AI_PROVIDER_NOT_CONFIGURED", 503, selectedProvider);
  let fallbackReason = attempts[0].provider === selectedProvider ? null : "PLUGIN_AI_PROVIDER_NOT_CONFIGURED";
  const language = /\p{Script=Cyrillic}/u.test(question) ? "bg" : "en";
  for (const [index, attempt] of attempts.entries()) {
    const cap = index === 0 && !fallbackReason ? PRIMARY_DEADLINE : BACKUP_DEADLINE;
    const signal = AbortSignal.timeout(Math.max(1, Math.min(cap, getAiProviderTimeoutMs(attempt.provider, env, cap))));
    try {
      const response = await boundedAsk(ask, { ...attempt, input, env, signal, reasoningEffort: "low", verbosity: "medium", requireReportedModel: true }, signal);
      if (signal.aborted) throw providerError(new Error(), attempt.provider, true);
      const text = typeof response === "string" ? response : response?.text;
      if (typeof text !== "string" || !text.trim()) throw new NovariumError("Empty provider response", "AI_EMPTY_RESPONSE", 502);
      if (typeof response === "object" && response?.provider !== attempt.provider)
        throw new ChatGptPluginError("Provider attribution does not match the attempted adapter.", "PLUGIN_AI_ATTRIBUTION_MISMATCH", 502, attempt.provider);
      const provider = attempt.provider;
      // The adapter's returned model/alias is distinct from the requested
      // model. If the upstream response did not identify one, say so.
      const candidateModel = typeof response === "object" && Object.hasOwn(response, "reportedModel")
        ? response.reportedModel : response?.model;
      const model = typeof candidateModel === "string" && SAFE_MODEL.test(candidateModel) ? candidateModel : null;
      const requestedModelCandidate = attempt.model || getDefaultChatModel(attempt.provider, env);
      const requestedModel = typeof requestedModelCandidate === "string" && SAFE_MODEL.test(requestedModelCandidate) ? requestedModelCandidate : null;
      const fallback = provider !== selectedProvider || Boolean(fallbackReason);
      const note = fallback
        ? provider === "vertex-gemini" ? buildVertexBackupNote(selectedProvider, language) : buildPickedModelBackupNote(selectedProvider, model || provider, language)
        : "";
      return { answer: note ? `${note}\n\n${text}` : text, provider, model, requestedModel, modelSource: model ? "provider-reported" : "not-reported", selectedProvider, fallback, ...(fallbackReason ? { fallbackReason } : {}) };
    } catch (error) {
      const timedOut = signal.aborted || error?.name === "AbortError" || error?.name === "TimeoutError" || /TIMEOUT/u.test(safeErrorMetadata(error).code || "");
      const failure = providerError(error, attempt.provider, timedOut);
      // A budget or uncertain network/timeout failure must not start another
      // potentially billable attempt; only a known provider rejection can.
      if (index === attempts.length - 1 || timedOut || !knownRejection(error) || error instanceof ProductError) throw failure;
      fallbackReason = failure.code;
      logSafeError("[NovariumAI plugin] Provider rejected; configured backup", failure);
    }
  }
  throw new ChatGptPluginError("NovariumAI did not obtain a model response.", "PLUGIN_AI_PROVIDER_ERROR");
}
