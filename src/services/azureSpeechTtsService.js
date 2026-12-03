export const BULGARIAN_AZURE_VOICES = Object.freeze({
  kalina: "bg-BG-KalinaNeural",
  borislav: "bg-BG-BorislavNeural",
});

export class AzureSpeechError extends Error {
  constructor(message, status = 400, code = "AZURE_SPEECH_ERROR") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function escapeSsmlXml(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .trim();
}

export function resolveBulgarianVoice(voice = "kalina") {
  const key = typeof voice === "string" ? voice.trim().toLowerCase() : "kalina";
  if (key === "borislav" || key === "bg-bg-borislavneural") {
    return BULGARIAN_AZURE_VOICES.borislav;
  }
  return BULGARIAN_AZURE_VOICES.kalina;
}

export function buildBulgarianSsml(text, { voice = "kalina", rate = "0%" } = {}) {
  const cleanText = escapeSsmlXml(text).slice(0, 1200);
  if (!cleanText) {
    throw new AzureSpeechError(
      "Липсва текст за озвучаване.",
      400,
      "AZURE_SPEECH_TEXT_REQUIRED",
    );
  }
  const safeVoice = resolveBulgarianVoice(voice);
  const safeRate = /^[+-]?\d{1,2}%$/.test(String(rate || "")) ? String(rate) : "0%";
  return [
    `<speak version="1.0" xml:lang="bg-BG">`,
    `  <voice name="${safeVoice}">`,
    `    <prosody rate="${safeRate}">${cleanText}</prosody>`,
    `  </voice>`,
    `</speak>`,
  ].join("\n");
}

export function getAzureSpeechConfig(env = process.env) {
  const key = typeof env?.AZURE_SPEECH_KEY === "string" ? env.AZURE_SPEECH_KEY.trim() : "";
  const region =
    typeof env?.AZURE_SPEECH_REGION === "string"
      ? env.AZURE_SPEECH_REGION.trim().toLowerCase()
      : "";
  const validRegion = /^[a-z0-9-]{2,32}$/.test(region) ? region : "";
  return Object.freeze({
    configured: Boolean(key && validRegion),
    region: validRegion,
    endpoint: validRegion
      ? `https://${validRegion}.tts.speech.microsoft.com/cognitiveservices/v1`
      : "",
    voices: BULGARIAN_AZURE_VOICES,
  });
}

export function createAzureSpeechTtsService({
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  function status() {
    return getAzureSpeechConfig(env);
  }

  async function synthesizeBulgarianSpeech(
    text,
    { voice = "kalina", rate = "0%" } = {},
  ) {
    const config = getAzureSpeechConfig(env);
    const key = typeof env?.AZURE_SPEECH_KEY === "string" ? env.AZURE_SPEECH_KEY.trim() : "";
    if (!config.configured || !key) {
      throw new AzureSpeechError(
        "Azure Speech не е конфигуриран (липсват AZURE_SPEECH_KEY и AZURE_SPEECH_REGION).",
        503,
        "AZURE_SPEECH_NOT_CONFIGURED",
      );
    }
    if (typeof fetchImpl !== "function") {
      throw new AzureSpeechError(
        "Липсва HTTP клиент за Azure Speech.",
        503,
        "AZURE_SPEECH_FETCH_MISSING",
      );
    }

    const resolvedVoice = resolveBulgarianVoice(voice);
    const ssml = buildBulgarianSsml(text, { voice: resolvedVoice, rate });
    const response = await fetchImpl(config.endpoint, {
      method: "POST",
      headers: {
        "Ocp-Apim-Subscription-Key": key,
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3",
        "User-Agent": "NovariumAI-TTS/1.0",
      },
      body: ssml,
    });

    if (!response.ok) {
      throw new AzureSpeechError(
        `Azure Speech върна HTTP ${response.status}.`,
        response.status >= 500 ? 502 : 400,
        "AZURE_SPEECH_UPSTREAM_FAILED",
      );
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    return Object.freeze({
      provider: "azure-speech",
      voice: resolvedVoice,
      region: config.region,
      mimeType: "audio/mpeg",
      bytes: buffer.length,
      audioBase64: buffer.toString("base64"),
    });
  }

  return Object.freeze({ status, synthesizeBulgarianSpeech });
}
