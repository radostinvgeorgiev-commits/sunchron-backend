import { assertPaidAiAllowed } from "./freeOnlyTurn.js";
import { reservePublicAiVideo } from "./publicAiBudget.js";
import { logSafeError } from "../utils/safeLogging.js";
import { createGoogleAuthClient } from "./googleAdcAuth.js";
import { resolveVertexAiProjectId } from "./vertexAiGeminiService.js";
import { getVideoSoundService } from "./videoSoundService.js";

// "Направи видео": a short clip (ads and other) from a text description.
// Gemini Omni Flash through the Gemini API key that NovariumAI already uses.
// It makes up to about 10 seconds of 720p video with sound, about
// 0.10 US dollars a second, so a member pays a fixed 100 units.
export const DEFAULT_VIDEO_MODEL = "gemini-omni-1.1-flash";
const API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const POLL_INTERVAL_MS = 5_000;
// Cloud Run ends a request after 300 seconds; stop a little earlier.
const TOTAL_TIMEOUT_MS = 270_000;
const MAX_VIDEO_BYTES = 40 * 1024 * 1024;

export class VideoGenerationError extends Error {
  constructor(message, status = 502, code = "VIDEO_GENERATION_FAILED") {
    super(message);
    this.name = "VideoGenerationError";
    this.status = status;
    this.code = code;
  }
}

export function cleanVideoPrompt(value) {
  const prompt = String(value || "").replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim();
  if (prompt.length < 3) throw new VideoGenerationError("Опиши какво видео да направя.", 400, "VIDEO_PROMPT_EMPTY");
  return prompt.slice(0, 2000);
}

// Vertical (9:16) for phone formats such as Reels, TikTok, Shorts or Stories;
// horizontal (16:9) otherwise. An explicit choice from the page wins.
export function pickAspectRatio(prompt, requested) {
  if (requested === "9:16" || requested === "16:9") return requested;
  return /9\s*:\s*16|вертикал|телефон|сторис|stor(y|ies)|reels?|рийл|tik\s*tok|тикток|shorts|шортс|portrait|vertical/iu.test(prompt)
    ? "9:16"
    : "16:9";
}

// Parse an explicit requested clip duration (3..15s for Gemini Omni, 4..8s for Vertex Veo).
// Returns null when the person did not name a specific length so provider defaults apply.
export function pickDurationSeconds(prompt, requested) {
  if (Number.isFinite(Number(requested)) && Number(requested) > 0) {
    return Math.min(15, Math.max(3, Math.round(Number(requested))));
  }
  const match = String(prompt || "").match(
    /(?:^|[^\p{L}\d])(\d{1,2})\s*(?:секунд[иа]?|сек\.?|seconds?|secs?|s)(?=$|[^\p{L}\d])/iu,
  );
  if (!match) return null;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return Math.min(15, Math.max(3, Math.round(seconds)));
}

function snapVertexDuration(seconds) {
  if (!seconds) return 8;
  if (seconds <= 5) return 4;
  if (seconds <= 7) return 6;
  return 8;
}

// The reason is only an HTTP status and Google's status word (for example
// "404 NOT_FOUND"), never a key or the provider's free text.
const failed = (reason = "", provider = "Gemini", upstreamStatus = 0) =>
  Object.assign(
    new VideoGenerationError(`Видеото не стана${reason ? ` (${provider}: ${reason})` : ""}.`),
    { upstreamStatus },
  );
// Vertex AI Veo through the Cloud Run service identity (the same billing as
// the other Vertex models). Used when the Gemini API key has no video quota
// (429 on 2026-11-27) or the model is not open for it.
export const DEFAULT_VERTEX_VIDEO_MODELS = Object.freeze(["veo-3.1-fast-generate-001", "veo-3.1-lite-generate-001"]);
const VERTEX_VIDEO_LOCATION = "us-central1";
// Only an explicit rejection of the initial generation request establishes
// that another generation attempt is safe. A later polling/download error,
// an initial 5xx or a lost transport response may already have incurred cost.
const INITIAL_REJECTION_STATUSES = new Set([400, 401, 403, 404, 429]);
const FALL_BACK_STATUSES = new Set([401, 403, 404, 429]);
const refused = () =>
  new VideoGenerationError("Не мога да направя такова видео.", 400, "VIDEO_REFUSED");

function beginAttempt(attempt, provider, model) {
  Object.assign(attempt, { phase: "not-started", provider, model, operationReference: null });
}
function receivedInitialResponse(attempt, response) {
  if (response?.ok === true) attempt.phase = "accepted";
  else if (response?.ok === false && INITIAL_REJECTION_STATUSES.has(response.status)) attempt.phase = "rejected";
}
function rememberOperation(attempt, value) {
  // Only an opaque final identifier, never the project path, credential,
  // provider error body or arbitrary text, is exposed in the error receipt.
  const reference = typeof value === "string" ? value.split("/").at(-1) : "";
  if (/^[A-Za-z0-9._-]{1,128}$/u.test(reference)) attempt.operationReference = reference;
}
function uncertainVideoOutcome(attempt) {
  return Object.assign(new VideoGenerationError(
    `Крайният резултат от видеото не е потвърден. Не повтаряй опита, преди да бъде проверен.${attempt.operationReference ? ` Референция: ${attempt.operationReference}.` : ""} При платен опит единиците не се връщат автоматично при неясен резултат.`,
    502, "VIDEO_OUTCOME_UNCERTAIN"), {
    outcome: "unknown", provider: attempt.provider,
    ...(attempt.operationReference ? { operationReference: attempt.operationReference } : {}),
  });
}

function findVideo(interaction) {
  for (const step of interaction?.steps || []) {
    for (const part of step?.content || []) {
      if (part?.type === "video" && (part.data || part.uri)) return part;
    }
  }
  return null;
}

export function createVideoGenerationService({
  env = process.env,
  fetchImpl = fetch,
  reserve = reservePublicAiVideo,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(),
  // Voice and music on top of the clip; null leaves the clip as it is.
  addSound = null,
  vertexAuthorization = async (url) => {
    const client = await createGoogleAuthClient();
    const headers = await client.getRequestHeaders(url);
    const value = typeof headers?.get === "function" ? headers.get("authorization") : headers?.Authorization || headers?.authorization;
    if (!value) throw new VideoGenerationError("Vertex AI няма достъп.", 503, "VIDEO_NOT_CONFIGURED");
    return value;
  },
} = {}) {
  const headers = () => ({ "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY });

  async function readJson(response) {
    const data = await response.json().catch(() => ({}));
    if (response.ok) return data;
    const text = JSON.stringify(data?.error || data || "");
    const upstream = String(data?.error?.status || "").match(/^[A-Z][A-Z0-9_]{1,63}$/u)?.[0] || "";
    const reason = `${response.status}${upstream ? ` ${upstream}` : ""}`;
    logSafeError(
      "[Video generation] Gemini refused",
      Object.assign(new Error("Gemini video request failed"), { status: response.status, upstreamErrorStatus: upstream || undefined }),
    );
    if (response.status === 400 && /safety|policy|block|prohibit|harm/iu.test(text)) throw refused();
    throw failed(reason, "Gemini", response.status);
  }

  async function download(part) {
    if (part.data) {
      const bytes = Buffer.from(part.data, "base64");
      if (!bytes.length) throw failed();
      return bytes;
    }
    const url = new URL(part.uri);
    if (url.protocol !== "https:" || url.hostname !== "generativelanguage.googleapis.com") throw failed();
    if (!/[:?&]alt=media/u.test(url.href)) {
      if (!url.pathname.endsWith(":download")) url.pathname += ":download";
      url.searchParams.set("alt", "media");
    }
    const response = await fetchImpl(url.href, { headers: { "x-goog-api-key": env.GEMINI_API_KEY } });
    if (!response.ok) throw failed(`download ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_VIDEO_BYTES) throw failed();
    return bytes;
  }

  async function generateWithGemini(prompt, aspectRatio, durationSeconds, attempt) {
    assertPaidAiAllowed();
    const model = env.GEMINI_OMNI_VIDEO_MODEL || DEFAULT_VIDEO_MODEL;
    beginAttempt(attempt, "gemini", model);
    const started = now();
    const responseFormat = {
      type: "video",
      aspect_ratio: aspectRatio,
      resolution: "720p",
      ...(durationSeconds ? { duration: `${durationSeconds}s` } : {}),
    };
    attempt.phase = "unknown"; // a transport failure cannot prove non-acceptance
    const response = await fetchImpl(`${API_BASE}/interactions`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        model,
        input: prompt,
        response_format: responseFormat,
      }),
    });
    receivedInitialResponse(attempt, response);
    let interaction = await readJson(response);
    rememberOperation(attempt, interaction?.id);
    // The answer is usually complete; if not, wait for it.
    while (!findVideo(interaction) && !["failed", "cancelled", "error"].includes(interaction?.status)) {
      if (interaction?.status === "completed" || !interaction?.id) break;
      if (now() - started > TOTAL_TIMEOUT_MS) throw failed("timeout");
      await sleep(POLL_INTERVAL_MS);
      interaction = await readJson(
        await fetchImpl(`${API_BASE}/interactions/${encodeURIComponent(interaction.id)}`, { headers: headers() }),
      );
    }
    const part = findVideo(interaction);
    if (!part) {
      const text = JSON.stringify(interaction?.error || interaction?.steps || "");
      throw /safety|policy|block|prohibit|harm/iu.test(text)
        ? refused()
        : failed(`no video, status ${String(interaction?.status || "none").replace(/[^a-z_]/giu, "").slice(0, 30)}`);
    }
    return { video: await download(part), model, durationSeconds: durationSeconds || 10 };
  }

  async function vertexJson(url, body, initialAttempt = null) {
    assertPaidAiAllowed();
    const authorization = await vertexAuthorization(url);
    if (initialAttempt) initialAttempt.phase = "unknown";
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: authorization },
      body: JSON.stringify(body),
    });
    if (initialAttempt) receivedInitialResponse(initialAttempt, response);
    const data = await response.json().catch(() => ({}));
    if (response.ok) return data;
    const upstream = String(data?.error?.status || "").match(/^[A-Z][A-Z0-9_]{1,63}$/u)?.[0] || "";
    logSafeError(
      "[Video generation] Vertex refused",
      Object.assign(new Error("Vertex video request failed"), { status: response.status, upstreamErrorStatus: upstream || undefined }),
    );
    if (response.status === 400 && /safety|policy|block|prohibit|harm|responsible/iu.test(JSON.stringify(data?.error || ""))) throw refused();
    throw failed(`${response.status}${upstream ? ` ${upstream}` : ""}`, "Vertex", response.status);
  }

  async function generateWithVertex(prompt, aspectRatio, projectId, durationSeconds, attempt) {
    const vertexDuration = snapVertexDuration(durationSeconds);
    const models = String(env.VERTEX_VIDEO_MODELS || "").split(",").map((item) => item.trim()).filter((item) => /^[a-z][a-z0-9.-]{0,127}$/u.test(item));
    let lastError;
    for (const model of models.length ? models : DEFAULT_VERTEX_VIDEO_MODELS) {
      beginAttempt(attempt, "vertex", model);
      const base = `https://${VERTEX_VIDEO_LOCATION}-aiplatform.googleapis.com/v1/projects/${projectId}/locations/${VERTEX_VIDEO_LOCATION}/publishers/google/models/${model}`;
      let operation;
      try {
        operation = await vertexJson(`${base}:predictLongRunning`, {
          instances: [{ prompt }],
          parameters: { aspectRatio, durationSeconds: vertexDuration, resolution: "720p", generateAudio: true, sampleCount: 1 },
        }, attempt);
      } catch (error) {
        // A model that is not open for the project: try the next one.
        if (attempt.phase === "rejected" && error?.upstreamStatus === 404) {
          lastError = error;
          continue;
        }
        throw error;
      }
      rememberOperation(attempt, operation?.name);
      if (!operation?.name) throw failed("no operation", "Vertex");
      const started = now();
      let result = operation;
      while (!result?.done) {
        if (now() - started > TOTAL_TIMEOUT_MS) throw failed("timeout", "Vertex");
        await sleep(POLL_INTERVAL_MS);
        result = await vertexJson(`${base}:fetchPredictOperation`, { operationName: operation.name });
      }
      if (result.error) {
        const text = JSON.stringify(result.error);
        throw /safety|policy|block|prohibit|harm|responsible/iu.test(text) ? refused() : failed(`code ${Number(result.error.code) || 0}`, "Vertex");
      }
      const clip = result.response?.videos?.[0];
      if (!clip?.bytesBase64Encoded) {
        throw Number(result.response?.raiMediaFilteredCount) > 0 ? refused() : failed("no video", "Vertex");
      }
      const video = Buffer.from(clip.bytesBase64Encoded, "base64");
      if (!video.length || video.length > MAX_VIDEO_BYTES) throw failed("empty video", "Vertex");
      return { video, model, durationSeconds: vertexDuration };
    }
    throw lastError || failed("no model", "Vertex");
  }

  async function generate(value, options = {}) {
    const prompt = cleanVideoPrompt(value);
    const vertexProject = resolveVertexAiProjectId(env);
    if (!env.GEMINI_API_KEY && !vertexProject) {
      throw new VideoGenerationError("Видеата не са настроени.", 503, "VIDEO_NOT_CONFIGURED");
    }
    const aspectRatio = pickAspectRatio(prompt, options.aspectRatio);
    const requestedDuration = pickDurationSeconds(prompt, options.durationSeconds);
    const giveBack = await reserve(env.GEMINI_API_KEY ? "gemini" : "vertex", env.GEMINI_OMNI_VIDEO_MODEL || DEFAULT_VIDEO_MODEL);
    const attempt = { phase: "not-started" };
    try {
      let made;
      if (env.GEMINI_API_KEY) {
        try {
          made = await generateWithGemini(prompt, aspectRatio, requestedDuration, attempt);
        } catch (error) {
          // No video quota or access on the key: Vertex AI, when it is set up.
          if (!vertexProject || attempt.phase !== "rejected" || !FALL_BACK_STATUSES.has(error?.upstreamStatus)) throw error;
        }
      }
      made ||= await generateWithVertex(prompt, aspectRatio, vertexProject, requestedDuration, attempt);
      const sound = addSound
        ? await addSound(made.video, prompt, options).catch(() => null)
        : null;
      return {
        video: sound?.video || made.video,
        mimeType: "video/mp4",
        prompt,
        model: made.model,
        aspectRatio,
        durationSeconds: made.durationSeconds || 8,
        narration: sound?.narration || "",
        music: Boolean(sound?.music),
      };
    } catch (error) {
      if (!(error instanceof VideoGenerationError)) logSafeError("[Video generation]", error);
      if (attempt.phase === "accepted" || attempt.phase === "unknown") {
        // Even a later safety/content refusal confirms the submitted work
        // may have incurred cost. Keep the reservation pending reconciliation.
        if (error?.code === "VIDEO_REFUSED") {
          throw Object.assign(new VideoGenerationError(
            "Доставчикът отказа видеото след приемане на заявката. Не повтаряй опита, преди да бъде проверен. При платен опит връщането на единиците изисква проверка.",
            400, "VIDEO_REFUSED"), { outcome: "refused", provider: attempt.provider,
            ...(attempt.operationReference ? { operationReference: attempt.operationReference } : {}) });
        }
        throw uncertainVideoOutcome(attempt);
      }
      const refunded = await giveBack().catch(() => false);
      const safeError = error instanceof VideoGenerationError
        ? error
        : failed(String(error?.name || "Error").replace(/[^A-Za-z]/gu, "").slice(0, 40));
      if (refunded === true) safeError.message += " Единиците са върнати.";
      safeError.outcome = "not-accepted";
      safeError.refundConfirmed = refunded === true;
      throw safeError;
    }
  }
  return { generate };
}

let defaultService;
export function getVideoGenerationService() {
  return (defaultService ||= createVideoGenerationService({
    addSound: (video, prompt, options) => getVideoSoundService().addSound(video, prompt, options),
  }));
}
