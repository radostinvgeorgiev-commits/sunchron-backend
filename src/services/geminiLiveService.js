import { getAvatarProfileService } from "./avatarProfileService.js";
import { logSafeError } from "../utils/safeLogging.js";

// Gemini 3.8 Live real-time voice conversation:
// Issues a short-lived, single-use ephemeral token via AuthTokenService so the
// browser connects directly over WebSockets without ever seeing GEMINI_API_KEY.

export const DEFAULT_LIVE_MODEL = "models/gemini-3.8-live";
export const LIVE_AUTH_TOKEN_URL =
  "https://generativelanguage.googleapis.com/v1alpha/auth_tokens";
export const LIVE_WS_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained";

export class GeminiLiveError extends Error {
  constructor(message, status = 502, code = "GEMINI_LIVE_ERROR") {
    super(message);
    this.name = "GeminiLiveError";
    this.status = status;
    this.code = code;
  }
}

export function createGeminiLiveService({
  env = process.env,
  fetchImpl = fetch,
  profileContext = (ownerId) => getAvatarProfileService().contextFor(ownerId),
  now = () => Date.now(),
} = {}) {
  async function createEphemeralToken(ownerId, { displayName = "" } = {}) {
    const apiKey = env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new GeminiLiveError(
        "Гласовият разговор на живо не е конфигуриран.",
        503,
        "GEMINI_LIVE_NOT_CONFIGURED",
      );
    }

    const model = env.GEMINI_LIVE_MODEL || DEFAULT_LIVE_MODEL;
    const person = typeof displayName === "string" && displayName.trim() ? displayName.trim() : "човека";
    const profile = ownerId ? await profileContext(ownerId).catch(() => "") : "";
    const systemText = [
      `Ти си личният AI аватар на ${person} в NovariumAI. Говори естествено, кратко и топло на български (или на езика, на който ти проговорят), като в истински разговор по телефон.`,
      "Не измисляй факти и не обещавай действия извън разговора без потвърждение.",
      profile,
    ]
      .filter(Boolean)
      .join("\n\n");

    const currentMs = now();
    const expireTime = new Date(currentMs + 15 * 60_000).toISOString();
    const newSessionExpireTime = new Date(currentMs + 2 * 60_000).toISOString();

    const response = await fetchImpl(LIVE_AUTH_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        uses: 1,
        expireTime,
        newSessionExpireTime,
        bidiGenerateContentSetup: {
          model,
          generationConfig: {
            responseModalities: ["AUDIO"],
          },
          systemInstruction: {
            parts: [{ text: systemText }],
          },
          outputAudioTranscription: {},
        },
      }),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data?.name) {
      logSafeError(
        "[Gemini Live] Ephemeral token rejected",
        Object.assign(new Error("Gemini Live token request failed"), { status: response.status }),
      );
      throw new GeminiLiveError(
        "Гласовият разговор временно не е достъпен. Опитай пак.",
        502,
        "GEMINI_LIVE_TOKEN_FAILED",
      );
    }

    return {
      token: data.name,
      wsUrl: LIVE_WS_URL,
      model,
      expiresAt: expireTime,
    };
  }

  return { createEphemeralToken };
}

let defaultService;
export function getGeminiLiveService() {
  return (defaultService ||= createGeminiLiveService());
}
