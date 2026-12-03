import test from "node:test";
import assert from "node:assert/strict";

import {
  AzureSpeechError,
  BULGARIAN_AZURE_VOICES,
  buildBulgarianSsml,
  createAzureSpeechTtsService,
  escapeSsmlXml,
  getAzureSpeechConfig,
  resolveBulgarianVoice,
} from "../src/services/azureSpeechTtsService.js";

test("escapeSsmlXml escapes XML entities and strips control characters", () => {
  assert.equal(
    escapeSsmlXml(`Здравей <Радко> & "AI" 'тест'\u0000`),
    "Здравей &lt;Радко&gt; &amp; &quot;AI&quot; &apos;тест&apos;",
  );
});

test("resolveBulgarianVoice picks Kalina by default and Borislav when requested", () => {
  assert.equal(resolveBulgarianVoice(), BULGARIAN_AZURE_VOICES.kalina);
  assert.equal(resolveBulgarianVoice("borislav"), BULGARIAN_AZURE_VOICES.borislav);
  assert.equal(resolveBulgarianVoice("bg-BG-BorislavNeural"), BULGARIAN_AZURE_VOICES.borislav);
  assert.equal(resolveBulgarianVoice("unknown"), BULGARIAN_AZURE_VOICES.kalina);
});

test("buildBulgarianSsml validates text and normalizes rate", () => {
  const ssml = buildBulgarianSsml("Добър ден!", { voice: "borislav", rate: "+10%" });
  assert.match(ssml, /name="bg-BG-BorislavNeural"/);
  assert.match(ssml, /rate="\+10%">Добър ден!<\/prosody>/);

  const fallbackRate = buildBulgarianSsml("Тест", { rate: "fast;drop" });
  assert.match(fallbackRate, /rate="0%">Тест<\/prosody>/);

  assert.throws(
    () => buildBulgarianSsml("   "),
    (err) => err instanceof AzureSpeechError && err.code === "AZURE_SPEECH_TEXT_REQUIRED",
  );
});

test("createAzureSpeechTtsService fails closed when unconfigured and synthesizes via mocked fetch", async () => {
  assert.equal(getAzureSpeechConfig({}).configured, false);

  const unconfigured = createAzureSpeechTtsService({ env: {} });
  await assert.rejects(
    () => unconfigured.synthesizeBulgarianSpeech("Здравей"),
    (err) => err instanceof AzureSpeechError && err.code === "AZURE_SPEECH_NOT_CONFIGURED",
  );

  let capturedUrl = "";
  let capturedHeaders = null;
  let capturedBody = "";
  const service = createAzureSpeechTtsService({
    env: { AZURE_SPEECH_KEY: "test-key", AZURE_SPEECH_REGION: "westeurope" },
    fetchImpl: async (url, options) => {
      capturedUrl = url;
      capturedHeaders = options.headers;
      capturedBody = options.body;
      return {
        ok: true,
        status: 200,
        async arrayBuffer() {
          return Uint8Array.from([0x49, 0x44, 0x33]).buffer;
        },
      };
    },
  });

  const out = await service.synthesizeBulgarianSpeech("Привет, Радко!", { voice: "kalina" });
  assert.equal(
    capturedUrl,
    "https://westeurope.tts.speech.microsoft.com/cognitiveservices/v1",
  );
  assert.equal(capturedHeaders["Ocp-Apim-Subscription-Key"], "test-key");
  assert.match(capturedBody, /Привет, Радко!/);
  assert.equal(out.provider, "azure-speech");
  assert.equal(out.voice, "bg-BG-KalinaNeural");
  assert.equal(out.mimeType, "audio/mpeg");
  assert.equal(out.bytes, 3);
  assert.equal(out.audioBase64, "SUQz");
});
