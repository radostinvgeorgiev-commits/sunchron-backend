import { assertPaidAiAllowed } from "./freeOnlyTurn.js";
import { publicAiOutputLimit, reservePublicAiImage, runPublicAiMediaAdapter } from "./publicAiBudget.js";
import { ImageServiceError, validateImageInput } from "./imageService.js";
import { ProductError } from "./productPlansService.js";
import { requestAiResponse } from "./novariumService.js";
import { isVertexAiConfigured, resolveVertexAiModel } from "./vertexAiGeminiService.js";
import { logSafeError } from "../utils/safeLogging.js";
import { isDecodableImage } from "../utils/imageStructure.js";

export const DEFAULT_GEMINI_IMAGE_MODEL = "gemini-3.1-flash-image";

// The models known to draw at 512 (747 output tokens). A member's answer is
// capped at 1024 tokens and the normal 1K picture needs 1120, so a member's
// edit runs only on these.
const SMALL_SIZE_MODELS = new Set(["gemini-3.1-flash-image", "gemini-3.1-flash-image-preview"]);
// An edit of a photo takes longer than a text answer.
const EDIT_TIMEOUT_MS = 90_000;
const EDIT_INSTRUCTION =
  "Редактирай приложената снимка точно по молбата на човека. Запази хората разпознаваеми и всичко, което не е поискано да се променя. Върни редактираната снимка.";

export class ImageGenerationError extends Error {
  constructor(message, status = 502, code = "IMAGE_GENERATION_FAILED") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function cleanImagePrompt(value) {
  const prompt = String(value || "").replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim();
  if (prompt.length < 3) throw new ImageGenerationError("Опиши какво да нарисувам.", 400, "IMAGE_PROMPT_EMPTY");
  return prompt.slice(0, 1500);
}

export function createImageGenerationService({ env = process.env, fetchImpl = (...args) => globalThis.fetch(...args), reserve = reservePublicAiImage, authClient } = {}) {
  async function generate(value) {
    assertPaidAiAllowed();
    const prompt = cleanImagePrompt(value);
    if (!isVertexAiConfigured(env)) {
      throw new ImageGenerationError("Рисуването не е настроено.", 503, "IMAGE_NOT_CONFIGURED");
    }
    const model = env.GEMINI_IMAGE_MODEL || DEFAULT_GEMINI_IMAGE_MODEL;
    await reserve("vertex-gemini", model);
    try {
      const response = await requestAiResponse({
        provider: "vertex-gemini",
        env,
        model,
        input: [{ role: "user", content: `Създай изображение по това описание:\n${prompt}` }],
        fetchImpl,
        authClient,
        responseModalities: ["TEXT", "IMAGE"],
      });
      if (!response?.imageBase64) {
        throw new ImageGenerationError("Картинката не стана. Опитай пак.");
      }
      const mimeType = response.imageMimeType || "image/png";
      return { image: `data:${mimeType};base64,${response.imageBase64}`, prompt, model: response.model || model };
    } catch (error) {
      if (error instanceof ImageGenerationError) throw error;
      logSafeError("[Image generation]", error);
      throw new ImageGenerationError("Картинката не стана. Опитай пак.");
    }
  }
  // Changes the person's own photo: the exact bytes go to the model and only a
  // real picture comes back. One provider call, 2 site units for a member,
  // none for the owner; no retry and no fallback.
  async function edit(value, image) {
    assertPaidAiAllowed();
    const prompt = cleanImagePrompt(value);
    const source = validateImageInput(image);
    if (source.mimeType === "application/pdf") {
      throw new ImageGenerationError("Редактирам само JPEG, PNG и WebP снимки.", 415, "IMAGE_EDIT_UNSUPPORTED");
    }
    const model = env.GEMINI_IMAGE_MODEL || DEFAULT_GEMINI_IMAGE_MODEL;
    const capped = publicAiOutputLimit() !== null;
    if (!isVertexAiConfigured(env) || (capped && !SMALL_SIZE_MODELS.has(model))) {
      throw new ImageGenerationError("Редактирането на снимки не е настроено.", 503, "IMAGE_EDIT_NOT_CONFIGURED");
    }
    const original = source.dataUrl.slice(`data:${source.mimeType};base64,`.length);
    const input = [{ role: "user", content: `${EDIT_INSTRUCTION}\n\nМолба: ${prompt}` }];
    try {
      const response = await runPublicAiMediaAdapter("image", "vertex-gemini", model, input, () => requestAiResponse({
        provider: "vertex-gemini",
        env,
        model,
        input,
        fetchImpl,
        authClient,
        timeoutMs: EDIT_TIMEOUT_MS,
        requireReportedModel: true,
        responseModalities: ["TEXT", "IMAGE"],
        ...(capped ? { imageConfig: { imageSize: "512" } } : {}),
        mediaParts: [{ inlineData: { mimeType: source.mimeType, data: original } }],
      }));
      const mimeType = response?.imageMimeType;
      const data = response?.imageBase64;
      if (response?.truncated || !data || data === original) {
        throw new ImageGenerationError("Редакцията не стана. Опитай пак.");
      }
      // The same byte, size and signature check the upload passed.
      const result = validateImageInput({ dataUrl: `data:${mimeType};base64,${data}`, mimeType });
      // A matching signature is not yet a picture.
      if (!isDecodableImage(Buffer.from(data, "base64"), result.mimeType)) {
        throw new ImageGenerationError("Редакцията не стана. Опитай пак.");
      }
      return { image: result.dataUrl, mimeType, model: response.model || model };
    } catch (error) {
      if (error instanceof ImageGenerationError || error instanceof ProductError) throw error;
      // The provider's answer is never logged with the photo, only its kind.
      logSafeError("[Image edit]", error instanceof ImageServiceError ? { code: error.code, name: error.name } : error);
      throw new ImageGenerationError("Редакцията не стана. Опитай пак.");
    }
  }
  return { generate, edit };
}

let defaultService;
export function getImageGenerationService() {
  return (defaultService ||= createImageGenerationService());
}
