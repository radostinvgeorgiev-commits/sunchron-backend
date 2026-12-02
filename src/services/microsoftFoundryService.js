import { AIProjectClient } from "@azure/ai-projects";
import { DefaultAzureCredential } from "@azure/identity";
import {
  releasePublicAiSpend,
  reservePublicAiCall,
  settlePublicAiSpend,
} from "./publicAiBudget.js";
import { logSafeError } from "../utils/safeLogging.js";

const DEFAULT_FOUNDRY_MODEL_CATALOG_ID = "Phi-4";
const DEFAULT_FOUNDRY_MAX_OUTPUT_TOKENS = 16_384;
const DEFAULT_FOUNDRY_RESERVATION_USD = 0.1;

const MICROSOFT_MODEL_CATALOG_IDS = new Set([
  "phi-3.5-mini-instruct",
  "phi-3.5-vision-instruct",
  "phi-4",
  "phi-4-mini-instruct",
  "phi-4-mini-reasoning",
  "phi-4-multimodal-instruct",
  "phi-4-reasoning",
]);

export class MicrosoftFoundryError extends Error {
  constructor(
    message,
    code = "MICROSOFT_FOUNDRY_ERROR",
    status = 503,
  ) {
    super(message);
    this.name = "MicrosoftFoundryError";
    this.code = code;
    this.status = status;
  }
}

export function normalizeFoundryModelCatalogId(value) {
  const raw = String(value || "").trim();
  const decoded = raw.match(/\/models\/([^/]+)(?:\/|$)/iu)?.[1] || raw;
  return decodeURIComponent(decoded).toLowerCase();
}

export function isMicrosoftOwnedFoundryModel(value) {
  return MICROSOFT_MODEL_CATALOG_IDS.has(
    normalizeFoundryModelCatalogId(value),
  );
}

export function resolveMicrosoftFoundryConfig(env = process.env) {
  const endpoint = String(
    env.FOUNDRY_PROJECT_ENDPOINT || env.AZURE_AI_PROJECT_ENDPOINT || "",
  ).trim();
  const deployment = String(
    env.FOUNDRY_MODEL_DEPLOYMENT ||
      env.AZURE_AI_MODEL_DEPLOYMENT ||
      "",
  ).trim();
  const catalogId = String(
    env.FOUNDRY_MODEL_CATALOG_ID ||
      DEFAULT_FOUNDRY_MODEL_CATALOG_ID,
  ).trim();
  return { endpoint, deployment, catalogId };
}

export function isMicrosoftFoundryConfigured(env = process.env) {
  const config = resolveMicrosoftFoundryConfig(env);
  try {
    const url = new URL(config.endpoint);
    return (
      url.protocol === "https:" &&
      Boolean(url.hostname) &&
      Boolean(config.deployment) &&
      isMicrosoftOwnedFoundryModel(config.catalogId)
    );
  } catch {
    return false;
  }
}

function reservationUsd(env) {
  const configured = Number(env.FOUNDRY_RESERVATION_USD_PER_CALL);
  return Number.isFinite(configured) && configured > 0
    ? configured
    : DEFAULT_FOUNDRY_RESERVATION_USD;
}

export function extractMicrosoftFoundryOutputText(response) {
  if (
    typeof response?.output_text === "string" &&
    response.output_text.trim()
  ) {
    return response.output_text;
  }
  return (Array.isArray(response?.output) ? response.output : [])
    .filter((item) => item?.type === "message")
    .flatMap((item) => (Array.isArray(item?.content) ? item.content : []))
    .filter((item) => item?.type === "output_text")
    .map((item) => (typeof item?.text === "string" ? item.text : ""))
    .join("");
}

export function createMicrosoftFoundryService({
  env = process.env,
  credential,
  projectClient,
  projectFactory = (endpoint, identity) =>
    new AIProjectClient(endpoint, identity),
  reserve = reservePublicAiCall,
  settle = settlePublicAiSpend,
  release = releasePublicAiSpend,
} = {}) {
  let runtimeClient = projectClient;
  const client = () => {
    if (runtimeClient) return runtimeClient;
    const config = resolveMicrosoftFoundryConfig(env);
    if (!isMicrosoftFoundryConfigured(env)) {
      throw new MicrosoftFoundryError(
        "Microsoft Foundry не е настроен с одобрен Microsoft-owned модел.",
        "MICROSOFT_FOUNDRY_NOT_CONFIGURED",
        503,
      );
    }
    runtimeClient = projectFactory(
      config.endpoint,
      credential || new DefaultAzureCredential(),
    );
    return runtimeClient;
  };

  async function request({
    input,
    model,
    maxOutputTokens,
    outputSchema,
    outputSchemaName = "structured_response",
    signal,
  } = {}) {
    const config = resolveMicrosoftFoundryConfig(env);
    if (!isMicrosoftFoundryConfigured(env)) {
      throw new MicrosoftFoundryError(
        "Microsoft Foundry model deployment е липсващ или не е Microsoft-owned.",
        "MICROSOFT_FOUNDRY_NOT_CONFIGURED",
        503,
      );
    }
    const outputLimit =
      Number.isInteger(maxOutputTokens) && maxOutputTokens > 0
        ? Math.min(maxOutputTokens, DEFAULT_FOUNDRY_MAX_OUTPUT_TOKENS)
        : DEFAULT_FOUNDRY_MAX_OUTPUT_TOKENS;
    const reservation = await reserve(
      input,
      "foundry",
      config.catalogId,
      undefined,
      {
        maxOutputTokens: outputLimit,
        fixedCostUsd: reservationUsd(env),
      },
    );
    try {
      const response = await client().getOpenAIClient().responses.create(
        {
          model: config.deployment,
          input,
          store: false,
          max_output_tokens: outputLimit,
          ...(outputSchema && typeof outputSchema === "object"
            ? {
                text: {
                  format: {
                    type: "json_schema",
                    name: String(outputSchemaName || "structured_response")
                      .replace(/[^A-Za-z0-9_-]/gu, "_")
                      .slice(0, 64),
                    strict: true,
                    schema: outputSchema,
                  },
                },
              }
            : {}),
        },
        signal ? { signal } : undefined,
      );
      const text = extractMicrosoftFoundryOutputText(response);
      if (!text.trim()) {
        throw new MicrosoftFoundryError(
          "Microsoft Foundry не върна текстов отговор.",
          "MICROSOFT_FOUNDRY_EMPTY_RESPONSE",
          502,
        );
      }
      await settle(reservation, {
        provider: "foundry",
        model: config.catalogId,
        inputTokens: response?.usage?.input_tokens,
        outputTokens: response?.usage?.output_tokens,
      }).catch((error) => {
        logSafeError("[AI spend] Microsoft Foundry settlement failed", error);
      });
      return {
        text,
        provider: "foundry",
        model: config.catalogId,
        deployment: config.deployment,
        usage: {
          inputTokens: Number(response?.usage?.input_tokens) || 0,
          outputTokens: Number(response?.usage?.output_tokens) || 0,
        },
      };
    } catch (error) {
      await release(reservation).catch((releaseError) => {
        logSafeError(
          "[AI spend] Microsoft Foundry reservation release failed",
          releaseError,
        );
      });
      if (error instanceof MicrosoftFoundryError) throw error;
      logSafeError("[Microsoft Foundry]", error);
      throw new MicrosoftFoundryError(
        "Microsoft Foundry заявката не успя.",
        "MICROSOFT_FOUNDRY_UPSTREAM_ERROR",
        502,
      );
    }
  }

  return { request };
}

let defaultService;
export function getMicrosoftFoundryService() {
  return (defaultService ||= createMicrosoftFoundryService());
}
