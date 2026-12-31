import { assertPaidAiAllowed } from "./freeOnlyTurn.js";
import {
  fitPublicAiInput,
  publicAiOutputLimit,
  reservePublicAiCall,
} from "./publicAiBudget.js";
import {
  isVertexAiConfigured,
  requestVertexAiGeminiResponse,
  resolveVertexAiModel,
  resolveVertexAiTimeoutMs,
} from "./vertexAiGeminiService.js";
import { requestVertexOpenModel } from "./vertexOpenModelsService.js";
import { claudeAuthHeaders, claudeFederationConfig, hasClaudeAccess } from "./claudeAuth.js";

const DEFAULT_OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";
export const DEFAULT_GEMINI_API_URL =
  "https://generativelanguage.googleapis.com/v1beta";
const DEFAULT_GROK_API_URL = "https://api.x.ai/v1/chat/completions";
// Groq (not Grok): one fixed official address and only these models, so no
// setting can point the key at a paid proxy, tool system or another model.
const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";
export const GROQ_MODELS = Object.freeze(["openai/gpt-oss-20b", "openai/gpt-oss-120b"]);
export const DEFAULT_GROQ_CHAT_MODEL = GROQ_MODELS[0];
const DEFAULT_AI_TIMEOUT_MS = 120_000;
export const AI_PROVIDERS = new Set([
  "openai",
  "gemini",
  "grok",
  "groq",
  "claude",
  "vertex-gemini",
  "vertex-open",
]);

export const DEFAULT_OPENAI_CHAT_MODEL = "gpt-5.3-codex";
export const DEFAULT_CODEX_COUNCIL_MODEL = "gpt-5.3-codex";
export const DEFAULT_OPENAI_PLANNER_MODEL = "gpt-5.3-codex";
export const DEFAULT_GEMINI_CHAT_MODEL = "gemini-3.8-flash";
export const DEFAULT_GROK_CHAT_MODEL = "grok-4.5";
export const DEFAULT_CLAUDE_CHAT_MODEL = "claude-sonnet-5-5";
// Used when AI_CORE_PROVIDER is not set in Cloud Run. Keep provider and model
// choices here in code; only API keys belong in the runtime environment.
export const DEFAULT_AI_PROVIDER = "gemini";

// Token usage of every successful AI call is handed to one recorder, set at
// startup (aiSpendService). It must never break or slow down a reply.
let aiUsageRecorder = null;
export function setAiUsageRecorder(recorder) {
  aiUsageRecorder = typeof recorder === "function" ? recorder : null;
}
export function reportAiUsage(provider, model, inputTokens, outputTokens) {
  return withUsage({ provider, model }, inputTokens, outputTokens).usage;
}
function withUsage(result, inputTokens, outputTokens) {
  const usage = {
    inputTokens: Math.max(0, Number(inputTokens) || 0),
    outputTokens: Math.max(0, Number(outputTokens) || 0),
  };
  if (!usage.inputTokens && !usage.outputTokens) return result;
  if (aiUsageRecorder) {
    try {
      Promise.resolve(
        aiUsageRecorder({ provider: result.provider, model: result.model, ...usage }),
      ).catch(() => {});
    } catch {
      // usage accounting is best effort
    }
  }
  return { ...result, usage };
}

export class NovariumError extends Error {
  constructor(message, code = "NOVARIUM_ERROR", status = 502) {
    super(message);
    this.name = "NovariumError";
    this.code = code;
    this.status = status;
  }
}

function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function extractTextContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (!part || typeof part !== "object") return "";
      return (
        [part.text, part.input_text, part.output_text].find(
          (value) => typeof value === "string",
        ) || ""
      );
    })
    .join("");
}

function normalizeChatMessages(input) {
  return (Array.isArray(input) ? input : [])
    .map((item) => ({
      role:
        item?.role === "assistant" || item?.role === "model"
          ? "assistant"
          : item?.role === "system"
            ? "system"
            : "user",
      content: extractTextContent(item?.content),
    }))
    .filter((item) => item.content.trim());
}

export function extractOpenAIOutputText(data) {
  if (typeof data?.output_text === "string" && data.output_text.trim()) {
    return data.output_text;
  }

  const text = (Array.isArray(data?.output) ? data.output : [])
    .filter((item) => item?.type === "message")
    .flatMap((item) => (Array.isArray(item?.content) ? item.content : []))
    .filter((item) => item?.type === "output_text")
    .map((item) => (typeof item?.text === "string" ? item.text : ""))
    .join("");

  return text;
}

export function extractGeminiOutputText(data) {
  return (Array.isArray(data?.candidates) ? data.candidates : [])
    .flatMap((candidate) =>
      Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [],
    )
    .map((part) => (typeof part?.text === "string" ? part.text : ""))
    .join("");
}

export function extractGrokOutputText(data) {
  return (Array.isArray(data?.choices) ? data.choices : [])
    .map((choice) => extractTextContent(choice?.message?.content))
    .join("");
}

// Only reasoning models (gpt-5 family, o-series, codex) accept the
// `reasoning` and `text.verbosity` parameters; older chat models such as
// gpt-4.1-mini reject them with HTTP 400.
export function supportsOpenAIReasoning(model) {
  return /^(gpt-5|o\d|codex)/iu.test(String(model || "").trim());
}

// Codex models think at least a little: they take low, medium, high and
// xhigh, not "none" or "minimal", so those become "low" for them.
export function openAIReasoningEffort(model, effort) {
  if (!effort) return effort;
  return /codex/iu.test(String(model || "")) && (effort === "none" || effort === "minimal")
    ? "low"
    : effort;
}

// A call's own output cap (maxOutputTokens), or the member cap inside a
// member request, whichever is smaller; null when neither applies.
function outputTokenLimit(callLimit) {
  const caps = [publicAiOutputLimit(), callLimit].filter(
    (cap) => Number.isInteger(cap) && cap > 0,
  );
  return caps.length ? Math.min(...caps) : null;
}

export async function requestOpenAIResponse({
  apiKey = process.env.OPENAI_API_KEY,
  responsesUrl = process.env.OPENAI_RESPONSES_URL ||
    DEFAULT_OPENAI_RESPONSES_URL,
  input,
  model = process.env.OPENAI_CHAT_MODEL || DEFAULT_OPENAI_CHAT_MODEL,
  fetchImpl = fetch,
  signal,
  verbosity = "low",
  reasoningEffort = "none",
  outputSchema,
  outputSchemaName = "structured_response",
  maxOutputTokens,
  requireReportedModel = false,
}) {
  assertPaidAiAllowed();
  if (!apiKey) {
    throw new NovariumError(
      "OpenAI не е конфигуриран.",
      "OPENAI_NOT_CONFIGURED",
      503,
    );
  }

  const schemaName = String(outputSchemaName || "structured_response")
    .replace(/[^A-Za-z0-9_-]/gu, "_")
    .slice(0, 64);
  const textOptions = {
    ...(verbosity && supportsOpenAIReasoning(model) ? { verbosity } : {}),
    ...(outputSchema && typeof outputSchema === "object"
      ? {
          format: {
            type: "json_schema",
            name: schemaName || "structured_response",
            strict: true,
            schema: outputSchema,
          },
        }
      : {}),
  };

  const outputLimit = outputTokenLimit(maxOutputTokens);
  await reservePublicAiCall(input, "openai", model);
  const response = await fetchImpl(responsesUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      input,
      ...(supportsOpenAIReasoning(model) && reasoningEffort
        ? { reasoning: { effort: openAIReasoningEffort(model, reasoningEffort) } }
        : {}),
      ...(Object.keys(textOptions).length ? { text: textOptions } : {}),
      store: false,
      ...(outputLimit ? { max_output_tokens: outputLimit } : {}),
    }),
    signal,
  });

  if (!response.ok) {
    console.error(`[OpenAI] Upstream request failed: ${response.status}`);
    throw new NovariumError(
      `OpenAI върна грешка ${response.status}.`,
      "OPENAI_UPSTREAM_ERROR",
      response.status,
    );
  }

  const data = await response.json();
  const text = extractOpenAIOutputText(data);
  if (!text.trim()) {
    throw new NovariumError(
      "OpenAI не върна текстов отговор.",
      "OPENAI_EMPTY_RESPONSE",
    );
  }
  return withUsage(
    {
      text,
      ...(data?.incomplete_details?.reason === "max_output_tokens"
        ? { truncated: true }
        : {}),
      provider: "openai",
      ...(requireReportedModel ? { reportedModel: typeof data?.model === "string" ? data.model : null } : {}),
      model:
        typeof data?.model === "string" && data.model.trim()
          ? data.model.trim()
          : model,
    },
    data?.usage?.input_tokens,
    data?.usage?.output_tokens,
  );
}

export async function requestGeminiResponse({
  apiKey = process.env.GEMINI_API_KEY,
  apiUrl = process.env.GEMINI_API_URL || DEFAULT_GEMINI_API_URL,
  input,
  model = process.env.GEMINI_MODEL || DEFAULT_GEMINI_CHAT_MODEL,
  fetchImpl = fetch,
  signal,
  jsonMode = false,
  maxOutputTokens,
  requireReportedModel = false,
}) {
  assertPaidAiAllowed();
  if (!apiKey) {
    throw new NovariumError(
      "Gemini не е конфигуриран.",
      "GEMINI_NOT_CONFIGURED",
      503,
    );
  }

  const messages = normalizeChatMessages(input);
  const systemMessages = messages
    .filter((item) => item.role === "system")
    .map((item) => item.content);
  const contents = messages
    .filter((item) => item.role !== "system")
    .map((item) => ({
      role: item.role === "assistant" ? "model" : "user",
      parts: [{ text: item.content }],
    }));
  const baseUrl = String(apiUrl).replace(/\/+$/u, "");
  const outputLimit = outputTokenLimit(maxOutputTokens);
  await reservePublicAiCall(input, "gemini", model);
  const response = await fetchImpl(
    `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        ...(systemMessages.length
          ? {
              systemInstruction: {
                parts: [{ text: systemMessages.join("\n\n") }],
              },
            }
          : {}),
        contents,
        ...(jsonMode || outputLimit
          ? {
              generationConfig: {
                ...(jsonMode ? { responseMimeType: "application/json" } : {}),
                ...(outputLimit ? { maxOutputTokens: outputLimit } : {}),
              },
            }
          : {}),
      }),
      signal,
    },
  );

  if (!response.ok) {
    console.error(`[Gemini] Upstream request failed: ${response.status}`);
    throw new NovariumError(
      `Gemini върна грешка ${response.status}.`,
      "GEMINI_UPSTREAM_ERROR",
      response.status,
    );
  }

  const data = await response.json();
  const text = extractGeminiOutputText(data);
  if (!text.trim()) {
    throw new NovariumError(
      "Gemini не върна текстов отговор.",
      "GEMINI_EMPTY_RESPONSE",
    );
  }
  return withUsage(
    {
      text,
      ...(data?.candidates?.[0]?.finishReason === "MAX_TOKENS"
        ? { truncated: true }
        : {}),
      provider: "gemini",
      ...(requireReportedModel ? { reportedModel: typeof data?.modelVersion === "string" ? data.modelVersion : null } : {}),
      model:
        typeof data?.modelVersion === "string" && data.modelVersion.trim()
          ? data.modelVersion.trim()
          : model,
    },
    data?.usageMetadata?.promptTokenCount,
    (Number(data?.usageMetadata?.candidatesTokenCount) || 0) +
      (Number(data?.usageMetadata?.thoughtsTokenCount) || 0),
  );
}

export async function requestGrokResponse({
  apiKey = process.env.GROK_API_KEY,
  apiUrl = process.env.GROK_API_URL || DEFAULT_GROK_API_URL,
  input,
  model = process.env.GROK_MODEL || DEFAULT_GROK_CHAT_MODEL,
  fetchImpl = fetch,
  signal,
  jsonMode = false,
  maxOutputTokens,
  requireReportedModel = false,
}) {
  assertPaidAiAllowed();
  if (!apiKey) {
    throw new NovariumError(
      "Grok не е конфигуриран.",
      "GROK_NOT_CONFIGURED",
      503,
    );
  }

  const outputLimit = outputTokenLimit(maxOutputTokens);
  await reservePublicAiCall(input, "grok", model);
  const response = await fetchImpl(apiUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: normalizeChatMessages(input),
      stream: false,
      // Official xAI chat-completions reference: max_completion_tokens
      // bounds visible output, not reasoning or total billing. Keep the
      // historical max_tokens for existing member-budget calls.
      ...(outputLimit ? Number.isInteger(maxOutputTokens) && maxOutputTokens > 0
        ? { max_completion_tokens: outputLimit }
        : { max_tokens: outputLimit } : {}),
      ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
    }),
    signal,
  });

  if (!response.ok) {
    console.error(`[Grok] Upstream request failed: ${response.status}`);
    throw new NovariumError(
      `Grok върна грешка ${response.status}.`,
      "GROK_UPSTREAM_ERROR",
      response.status,
    );
  }

  const data = await response.json();
  const text = extractGrokOutputText(data);
  if (!text.trim()) {
    throw new NovariumError(
      "Grok не върна текстов отговор.",
      "GROK_EMPTY_RESPONSE",
    );
  }
  return withUsage(
    {
      text,
      ...(data?.choices?.[0]?.finish_reason === "length"
        ? { truncated: true }
        : {}),
      provider: "grok",
      ...(requireReportedModel ? { reportedModel: typeof data?.model === "string" ? data.model : null } : {}),
      model:
        typeof data?.model === "string" && data.model.trim()
          ? data.model.trim()
          : model,
    },
    data?.usage?.prompt_tokens,
    data?.usage?.completion_tokens,
  );
}

// One request, no retry and no other model: a reached free limit (429) is
// reported as it is and the caller's existing backup rules decide.
export async function requestGroqResponse({
  apiKey = process.env.GROQ_API_KEY,
  input,
  model = DEFAULT_GROQ_CHAT_MODEL,
  fetchImpl = fetch,
  signal,
  jsonMode = false,
  maxOutputTokens,
  requireReportedModel = false,
}) {
  if (!apiKey) {
    throw new NovariumError("Groq не е конфигуриран.", "GROQ_NOT_CONFIGURED", 503);
  }
  if (!GROQ_MODELS.includes(model)) {
    throw new NovariumError("Този Groq модел не е разрешен.", "GROQ_MODEL_NOT_ALLOWED", 400);
  }

  const outputLimit = outputTokenLimit(maxOutputTokens);
  await reservePublicAiCall(input, "groq", model);
  const response = await fetchImpl(GROQ_API_URL, {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: normalizeChatMessages(input),
      stream: false,
      ...(outputLimit ? { max_completion_tokens: outputLimit } : {}),
      ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
    }),
    signal,
  });

  if (!response.ok) {
    console.error(`[Groq] Upstream request failed: ${response.status}`);
    throw new NovariumError(
      response.status === 429
        ? "Безплатният лимит на Groq е достигнат."
        : `Groq върна грешка ${response.status}.`,
      "GROQ_UPSTREAM_ERROR",
      response.status,
    );
  }

  const data = await response.json();
  const text = extractGrokOutputText(data);
  if (!text.trim()) {
    throw new NovariumError("Groq не върна текстов отговор.", "GROQ_EMPTY_RESPONSE");
  }
  return withUsage(
    {
      text,
      ...(data?.choices?.[0]?.finish_reason === "length" ? { truncated: true } : {}),
      provider: "groq",
      ...(requireReportedModel ? { reportedModel: typeof data?.model === "string" ? data.model : null } : {}),
      model: typeof data?.model === "string" && data.model.trim() ? data.model.trim() : model,
    },
    data?.usage?.prompt_tokens,
    data?.usage?.completion_tokens,
  );
}

// Claude rejects (400) a conversation that starts with an assistant turn or
// ends with one (newer models do not support assistant prefill). Merge
// consecutive turns of the same role and keep the last turn from the user.
export function toClaudeMessages(normalized) {
  const merged = [];
  for (const { role, content } of normalized) {
    if (role === "system") continue;
    const claudeRole = role === "assistant" ? "assistant" : "user";
    const last = merged[merged.length - 1];
    if (last && last.role === claudeRole) {
      last.content = `${last.content}\n\n${content}`;
    } else {
      merged.push({ role: claudeRole, content });
    }
  }
  while (merged.length && merged[0].role !== "user") merged.shift();
  while (merged.length && merged[merged.length - 1].role !== "user") merged.pop();
  return merged;
}

// Provider response bodies can contain arbitrary request/user text. Keep
// only the HTTP status, as for the other model adapters; #900 recognizes it.
export async function requestClaudeResponse({
  apiKey = process.env.ANTHROPIC_API_KEY,
  env = process.env,
  apiUrl = "https://api.anthropic.com/v1/messages",
  input,
  model = process.env.ANTHROPIC_MODEL || DEFAULT_CLAUDE_CHAT_MODEL,
  fetchImpl = fetch,
  signal,
  maxTokens = 2048,
  requireReportedModel = false,
}) {
  assertPaidAiAllowed();
  if (!apiKey && !claudeFederationConfig(env)) {
    throw new NovariumError(
      "Claude не е конфигуриран.",
      "CLAUDE_NOT_CONFIGURED",
      503,
    );
  }
  const normalized = normalizeChatMessages(input);
  const system = normalized.filter((item) => item.role === "system").map((item) => item.content).join("\n\n");
  const messages = toClaudeMessages(normalized);
  if (!messages.length) {
    throw new NovariumError(
      "Няма потребителско съобщение за Claude.",
      "CLAUDE_EMPTY_REQUEST",
      400,
    );
  }
  await reservePublicAiCall(input, "claude", model, creditsForChatModel(model));
  const response = await fetchImpl(apiUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(await claudeAuthHeaders({ apiKey, env, fetchImpl })),
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      max_tokens: publicAiOutputLimit() || maxTokens,
      ...(system ? { system } : {}),
      ...(CLAUDE_LOW_EFFORT_MODELS.has(model) ? { output_config: { effort: "low" } } : {}),
      messages,
    }),
    signal,
  });
  if (!response.ok) {
    console.error(`[Claude] Upstream request failed: ${response.status}`);
    throw new NovariumError(
      `Claude върна грешка ${response.status}.`,
      "CLAUDE_UPSTREAM_ERROR",
      response.status,
    );
  }
  const data = await response.json();
  const text = Array.isArray(data?.content)
    ? data.content
        .filter((item) => item?.type === "text")
        .map((item) => item.text || "")
        .join("\n")
        .trim()
    : "";
  if (!text)
    throw new NovariumError(
      "Claude не върна текстов отговор.",
      "CLAUDE_EMPTY_RESPONSE",
    );
  return withUsage(
    {
      text,
      ...(data?.stop_reason === "max_tokens" ? { truncated: true } : {}),
      provider: "claude",
      ...(requireReportedModel ? { reportedModel: typeof data?.model === "string" ? data.model : null } : {}),
      model: data?.model || model,
    },
    (Number(data?.usage?.input_tokens) || 0) +
      (Number(data?.usage?.cache_read_input_tokens) || 0) +
      (Number(data?.usage?.cache_creation_input_tokens) || 0),
    data?.usage?.output_tokens,
  );
}

// GLM 5.2 costs several times more per answer than the economical models
// (about 1.8 US cents for a full context), so it takes two credits.
// Claude Sonnet 5.5 ($2/$10 per million tokens) is about 3 US cents for a
// full member context and answer, so 4 units; Claude Opus 5.5 ($4/$20) about
// 6 cents, so 8 units.
const MODEL_CREDITS = { "zai-org/glm-5.2-maas": 2, "claude-sonnet-5-5": 4, "claude-opus-5-5": 8 };
export function creditsForChatModel(model) {
  return MODEL_CREDITS[model] || 1;
}
// The stronger Claude models think before answering; in chat they think
// briefly, so a short member answer is not used up by thinking.
const CLAUDE_LOW_EFFORT_MODELS = new Set(["claude-sonnet-5-5", "claude-opus-5-5"]);
export const DEFAULT_VERTEX_OPEN_MODEL = "openai/gpt-oss-120b-maas";

async function requestVertexOpenResponse({
  input,
  model = DEFAULT_VERTEX_OPEN_MODEL,
  env = process.env,
  maxTokens = 2048,
  fetchImpl,
  authClient,
  signal,
  requireReportedModel = false,
} = {}) {
  await reservePublicAiCall(input, "vertex-open", model, creditsForChatModel(model));
  const result = await requestVertexOpenModel({
    env,
    model,
    location: "global",
    input,
    maxTokens: publicAiOutputLimit() || maxTokens,
    requireReportedModel,
    // The same two minutes as every other chat model: a long answer from
    // DeepSeek took over a minute and fell to the backup (live 14.12). The
    // chat's own deadline (signal) still stops it sooner when it must.
    timeoutMs: DEFAULT_AI_TIMEOUT_MS,
    signal,
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(authClient ? { authClient } : {}),
  });
  const { usage, ...rest } = result;
  return withUsage(rest, usage?.inputTokens, usage?.outputTokens);
}

export function normalizeAiProvider(value) {
  const provider = typeof value === "string" ? value.trim().toLowerCase() : "";
  return AI_PROVIDERS.has(provider) ? provider : null;
}

export function getConfiguredAiProvider(env = process.env) {
  const configuredProvider = env.AI_CORE_PROVIDER;
  if (configuredProvider === undefined || configuredProvider === "") {
    // On Cloud Run the site default is Gemini through Vertex AI with the
    // service account, not the Gemini API key (owner's decision 2026-12-14).
    return isVertexAiConfigured(env) && env.K_SERVICE ? "vertex-gemini" : DEFAULT_AI_PROVIDER;
  }
  return normalizeAiProvider(configuredProvider);
}

export function isAiProviderConfigured(provider, env = process.env) {
  switch (normalizeAiProvider(provider)) {
    case "openai":
      return Boolean(env.OPENAI_API_KEY);
    case "gemini":
      return Boolean(env.GEMINI_API_KEY);
    case "grok":
      return Boolean(env.GROK_API_KEY);
    case "groq":
      return Boolean(env.GROQ_API_KEY);
    case "claude":
      return hasClaudeAccess(env);
    case "vertex-gemini":
    case "vertex-open":
      return isVertexAiConfigured(env);
    default:
      return false;
  }
}

export function isNovariumConfigured(env = process.env) {
  const provider = getConfiguredAiProvider(env);
  return Boolean(provider && isAiProviderConfigured(provider, env));
}

export function hasConfiguredAiProvider(env = process.env) {
  return [...AI_PROVIDERS].some((provider) =>
    isAiProviderConfigured(provider, env),
  );
}

export function getAiProviderStatus(env = process.env) {
  const selectedProvider = getConfiguredAiProvider(env);
  const providers = [...AI_PROVIDERS].map((id) => ({
    id,
    configured: isAiProviderConfigured(id, env),
  }));
  return {
    selectedProvider,
    primaryProvider: selectedProvider,
    configured: Boolean(
      selectedProvider && isAiProviderConfigured(selectedProvider, env),
    ),
    providers,
  };
}

export function getAiProviderTimeoutMs(
  provider,
  env = process.env,
  fallback = DEFAULT_AI_TIMEOUT_MS,
) {
  const timeoutKey = {
    openai: "OPENAI_TIMEOUT_MS",
    gemini: "GEMINI_TIMEOUT_MS",
    grok: "GROK_TIMEOUT_MS",
    claude: "ANTHROPIC_TIMEOUT_MS",
  }[normalizeAiProvider(provider)];
  if (normalizeAiProvider(provider) === "vertex-gemini") {
    return resolveVertexAiTimeoutMs(env);
  }
  return parsePositiveInteger(
    timeoutKey ? env[timeoutKey] : undefined,
    fallback,
  );
}

export function getDefaultChatModel(provider, env = process.env) {
  return {
    openai: env.OPENAI_CHAT_MODEL || DEFAULT_OPENAI_CHAT_MODEL,
    gemini: env.GEMINI_MODEL || DEFAULT_GEMINI_CHAT_MODEL,
    grok: env.GROK_MODEL || DEFAULT_GROK_CHAT_MODEL,
    groq: DEFAULT_GROQ_CHAT_MODEL,
    claude: env.ANTHROPIC_MODEL || DEFAULT_CLAUDE_CHAT_MODEL,
    "vertex-gemini": resolveVertexAiModel(env),
    "vertex-open": DEFAULT_VERTEX_OPEN_MODEL,
  }[provider];
}

export async function requestAiResponse({ provider, ...options } = {}) {
  const selectedProvider =
    provider === undefined
      ? getConfiguredAiProvider(options.env || process.env)
      : normalizeAiProvider(provider);
  if (!selectedProvider) {
    throw new NovariumError(
      "AI доставчикът е невалидно конфигуриран.",
      "AI_PROVIDER_INVALID",
      503,
    );
  }

  if (publicAiOutputLimit()) options.input = fitPublicAiInput(options.input);

  switch (selectedProvider) {
    case "openai":
      return requestOpenAIResponse(options);
    case "gemini":
      return requestGeminiResponse(options);
    case "grok":
      return requestGrokResponse(options);
    case "groq":
      return requestGroqResponse(options);
    case "claude":
      return requestClaudeResponse(options);
    case "vertex-gemini": {
      const { usage, ...response } =
        await requestVertexAiGeminiResponse(options);
      reportAiUsage(
        response.provider,
        response.model,
        usage?.inputTokens,
        usage?.outputTokens,
      );
      return response;
    }
    case "vertex-open":
      return requestVertexOpenResponse(options);
    default:
      throw new NovariumError(
        "AI доставчикът не е разрешен.",
        "AI_PROVIDER_UNSUPPORTED",
        503,
      );
  }
}

export async function requestAiText(options) {
  const response = await requestAiResponse(options);
  return response.text;
}

export async function requestOpenAIText(options) {
  const response = await requestOpenAIResponse(options);
  return response.text;
}
