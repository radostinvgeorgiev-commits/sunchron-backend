import { assertPaidAiAllowed } from "./freeOnlyTurn.js";
import {
  DEFAULT_CLAUDE_CHAT_MODEL,
  DEFAULT_GEMINI_API_URL,
  DEFAULT_GEMINI_CHAT_MODEL,
  reportAiUsage,
  requestAiResponse,
} from "./novariumService.js";
import { isVertexAiConfigured, resolveVertexAiModel } from "./vertexAiGeminiService.js";
import { publicAiOutputLimit, reservePublicAiFile, runPublicAiMediaAdapter } from "./publicAiBudget.js";
import { ProductError } from "./productPlansService.js";
import { decodeCanonicalBase64, declaredMediaSignature } from "../utils/mediaPayload.js";
import { claudeAuthHeaders, claudeFederationConfig } from "./claudeAuth.js";

const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
]);
const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export class ImageServiceError extends Error {
  constructor(message, status = 502, code = "IMAGE_SERVICE_ERROR") {
    super(message);
    this.name = "ImageServiceError";
    this.status = status;
    this.code = code;
  }
}

export function validateImageInput(image) {
  if (!image || typeof image !== "object") {
    throw new ImageServiceError("Липсва валидна снимка.", 400, "INVALID_IMAGE");
  }

  const { dataUrl, mimeType } = image;
  if (
    typeof dataUrl !== "string" ||
    typeof mimeType !== "string" ||
    !ALLOWED_IMAGE_TYPES.has(mimeType)
  ) {
    throw new ImageServiceError(
      "Поддържат се само JPEG, PNG и WebP снимки и PDF документи.",
      415,
      "UNSUPPORTED_IMAGE",
    );
  }

  const prefix = `data:${mimeType};base64,`;
  if (!dataUrl.startsWith(prefix)) {
    throw new ImageServiceError(
      "Снимката е в невалиден формат.",
      400,
      "INVALID_IMAGE",
    );
  }

  const base64 = dataUrl.slice(prefix.length);
  if (base64.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 8)
    throw new ImageServiceError("Снимката трябва да бъде до 5 MB.", 413, "IMAGE_TOO_LARGE");
  const bytes = decodeCanonicalBase64(base64);
  if (!bytes || !declaredMediaSignature(bytes, mimeType)) {
    throw new ImageServiceError(
      "Снимката е в невалиден формат.",
      400,
      "INVALID_IMAGE",
    );
  }

  const byteLength = bytes.byteLength;
  if (!byteLength || byteLength > MAX_IMAGE_BYTES) {
    throw new ImageServiceError(
      "Снимката трябва да бъде до 5 MB.",
      413,
      "IMAGE_TOO_LARGE",
    );
  }

  return { dataUrl, mimeType, byteLength };
}

export async function analyzeImage({
  image,
  prompt,
  context,
  fetchImpl = fetch,
  inferenceUrl = process.env.OPENAI_API_URL ||
    "https://api.openai.com/v1/chat/completions",
  modelAccessKey = process.env.OPENAI_API_KEY,
  model = process.env.OPENAI_VISION_MODEL || "gpt-4o-mini",
  geminiAccessKey = process.env.GEMINI_API_KEY,
  geminiModel = process.env.GEMINI_VISION_MODEL || process.env.GEMINI_MODEL || DEFAULT_GEMINI_CHAT_MODEL,
  geminiApiUrl = process.env.GEMINI_API_URL || DEFAULT_GEMINI_API_URL,
  claudeAccessKey = process.env.ANTHROPIC_API_KEY,
  claudeModel = process.env.ANTHROPIC_MODEL || DEFAULT_CLAUDE_CHAT_MODEL,
  env = process.env,
  authClient,
  requestVertex = requestAiResponse,
  signal,
}) {
  assertPaidAiAllowed();
  const validated = validateImageInput(image);
  // On Cloud Run Vertex reads pictures and PDF through the service account, the
  // same way as meeting records; the API keys below are only the fallback.
  if (isVertexAiConfigured(env)) {
    try {
      return await analyzeWithVertex({ validated, prompt, context, env, fetchImpl, authClient, requestVertex, signal });
    } catch (error) {
      if (signal?.aborted || error instanceof ProductError) throw error;
      // An unknown transport/outcome, empty response or upstream 5xx must
      // not become a second charged provider request. Members are quoted
      // one file-priced attempt and never silently reserve a second one.
      const definiteRejection = new Set([
        "VERTEX_GEMINI_API_DISABLED", "VERTEX_GEMINI_MODEL_NOT_FOUND",
        "VERTEX_GEMINI_UNAUTHORIZED", "VERTEX_GEMINI_FORBIDDEN",
        "VERTEX_GEMINI_RATE_LIMITED", "VERTEX_GEMINI_ADC_AUTH_FAILED",
      ]).has(error?.code);
      console.error(`[Vertex vision] ${error?.code || error?.name || "error"}`.slice(0, 200));
      if (publicAiOutputLimit() || !definiteRejection || (!geminiAccessKey && !(claudeAccessKey || claudeFederationConfig(env)) && !(modelAccessKey && validated.mimeType !== "application/pdf"))) {
        throw new ImageServiceError(
          `Разпознаването на ${validated.mimeType === "application/pdf" ? "документа" : "снимката"} не успя. Опитай пак.`,
          502,
          "VISION_UPSTREAM_ERROR",
        );
      }
    }
  }
  // Gemini is first for both pictures and PDF, then Claude (if connected),
  // then OpenAI for pictures.
  if (geminiAccessKey) {
    return analyzeWithGemini({
      validated,
      prompt,
      context,
      fetchImpl,
      apiKey: geminiAccessKey,
      model: geminiModel,
      apiUrl: geminiApiUrl,
      signal,
    });
  }
  if (claudeAccessKey || claudeFederationConfig(env)) {
    return analyzeWithClaude({
      env,
      validated,
      prompt,
      context,
      fetchImpl,
      apiKey: claudeAccessKey,
      model: claudeModel,
      signal,
    });
  }
  if (validated.mimeType === "application/pdf") {
    throw new ImageServiceError(
      "Четенето на PDF не е конфигурирано.",
      503,
      "DOCUMENT_READER_NOT_CONFIGURED",
    );
  }

  async function analyzeWithVertex({ validated, prompt, context, env, fetchImpl, authClient, requestVertex, signal }) {
    const base64 = validated.dataUrl.slice(`data:${validated.mimeType};base64,`.length);
    const model = String(env.GEMINI_VISION_MODEL || "").trim() || resolveVertexAiModel(env);
    const input = [{
      role: "user",
      content:
        [context, prompt].filter(Boolean).join("\n\n") ||
        (validated.mimeType === "application/pdf" ? "Обобщи този документ." : "Какво виждаш на тази снимка?"),
    }];
    const response = await runPublicAiMediaAdapter("file", "vertex-gemini", model, input, () => requestVertex({
      provider: "vertex-gemini",
      env,
      model,
      input,
      fetchImpl,
      authClient,
      signal,
      mediaParts: [{ inlineData: { mimeType: validated.mimeType, data: base64 } }],
    }));
    const text = String(response?.text || "").trim();
    if (!text) {
      throw new ImageServiceError(
        validated.mimeType === "application/pdf" ? "Не получих отговор за документа." : "Не получих описание на снимката.",
        502,
        "EMPTY_VISION_RESPONSE",
      );
    }
    return text;
  }

  async function analyzeWithGemini({
    validated,
    prompt,
    context,
    fetchImpl,
    apiKey,
    model,
    apiUrl,
    signal,
  }) {
    const base64 = validated.dataUrl.slice(`data:${validated.mimeType};base64,`.length);
    await reservePublicAiFile("gemini", model);
    const response = await fetchImpl(
      `${String(apiUrl).replace(/\/+$/u, "")}/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [
                {
                  inline_data: {
                    mime_type: validated.mimeType,
                    data: base64,
                  },
                },
                {
                  text:
                    [context, prompt]
                      .filter(Boolean)
                      .join("\n\n") ||
                    (validated.mimeType === "application/pdf"
                      ? "Обобщи този документ."
                      : "Какво виждаш на тази снимка?"),
                },
              ],
            },
          ],
          ...(publicAiOutputLimit() ? { generationConfig: { maxOutputTokens: publicAiOutputLimit() } } : {}),
        }),
        signal,
      },
    );
    if (!response.ok) {
      console.error(`[Gemini vision] Upstream request failed: ${response.status}`);
      throw new ImageServiceError(
        `Разпознаването на ${validated.mimeType === "application/pdf" ? "документа" : "снимката"} върна грешка ${response.status}.`,
        502,
        "VISION_UPSTREAM_ERROR",
      );
    }
    const data = await response.json();
    const text = (data?.candidates?.[0]?.content?.parts || [])
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("")
      .trim();
    if (!text) {
      throw new ImageServiceError(
        validated.mimeType === "application/pdf"
          ? "Не получих отговор за документа."
          : "Не получих описание на снимката.",
        502,
        "EMPTY_VISION_RESPONSE",
      );
    }
    reportAiUsage(
      "gemini",
      model,
      data?.usageMetadata?.promptTokenCount || 0,
      (Number(data?.usageMetadata?.candidatesTokenCount) || 0) +
        (Number(data?.usageMetadata?.thoughtsTokenCount) || 0),
    );
    return text;
  }
  if (!modelAccessKey) {
    throw new ImageServiceError(
      "Разпознаването на снимки не е конфигурирано.",
      503,
      "VISION_NOT_CONFIGURED",
    );
  }

  await reservePublicAiFile("openai", model);
  const response = await fetchImpl(inferenceUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${modelAccessKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: [context, prompt].filter(Boolean).join("\n\n"),
            },
            {
              type: "image_url",
              image_url: {
                url: validated.dataUrl,
                detail: "auto",
              },
            },
          ],
        },
      ],
      stream: false,
    }),
    signal,
  });

  if (!response.ok) {
    console.error(`[Vision] Upstream request failed: ${response.status}`);
    throw new ImageServiceError(
      `Разпознаването на снимката върна грешка ${response.status}.`,
      502,
      "VISION_UPSTREAM_ERROR",
    );
  }

  const result = await response.json();
  const content = result.choices?.[0]?.message?.content;
  const text = Array.isArray(content)
    ? content
        .filter((item) => item?.type === "text")
        .map((item) => item.text || "")
        .join("")
        .trim()
    : typeof content === "string"
      ? content.trim()
      : "";

  if (!text) {
    throw new ImageServiceError(
      "Не получих описание на снимката.",
      502,
      "EMPTY_VISION_RESPONSE",
    );
  }

  return text;
}

async function analyzeWithClaude({ validated, prompt, context, env, fetchImpl, apiKey, model, signal }) {
  const base64 = validated.dataUrl.slice(`data:${validated.mimeType};base64,`.length);
  const isPdf = validated.mimeType === "application/pdf";
  await reservePublicAiFile("claude", model);
  const response = await fetchImpl(ANTHROPIC_MESSAGES_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(await claudeAuthHeaders({ apiKey, env, fetchImpl })),
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      max_tokens: publicAiOutputLimit() || 2048,
      ...(context ? { system: context } : {}),
      messages: [
        {
          role: "user",
          content: [
            {
              type: isPdf ? "document" : "image",
              source: { type: "base64", media_type: validated.mimeType, data: base64 },
            },
            {
              type: "text",
              text: prompt || (isPdf ? "Обобщи този документ." : "Какво виждаш на тази снимка?"),
            },
          ],
        },
      ],
    }),
    signal,
  });
  if (!response.ok) {
    console.error(`[Claude vision] Upstream request failed: ${response.status}`);
    throw new ImageServiceError(
      `Четенето на ${isPdf ? "документа" : "снимката"} върна грешка ${response.status}.`,
      502,
      "VISION_UPSTREAM_ERROR",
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
  if (!text) {
    throw new ImageServiceError(
      isPdf ? "Не получих отговор за документа." : "Не получих описание на снимката.",
      502,
      "EMPTY_VISION_RESPONSE",
    );
  }
  reportAiUsage("claude", data?.model || model, data?.usage?.input_tokens, data?.usage?.output_tokens);
  return text;
}
