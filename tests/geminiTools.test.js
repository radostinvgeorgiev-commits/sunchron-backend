import { test } from "node:test";
import assert from "node:assert/strict";
import {
  askGoogleMaps,
  extractYoutubeUrl,
  formatGeminiToolResult,
  isPlacesRequest,
  isYoutubeRequest,
  summarizeYoutubeVideo,
} from "../src/services/geminiToolsService.js";
import { detectCapabilityRequests } from "../src/routes/chat.js";
import { filterCapabilityRequestsForIdentity } from "../src/services/memberCapabilityPolicy.js";
import { listAssistantPresets } from "../src/services/assistantPresets.js";
import { createPublicAiBudgetContext, reservePublicAiCall, PUBLIC_FILE_CREDITS } from "../src/services/publicAiBudget.js";
import { executeCapability } from "../src/tools/capabilityEngine.js";

const env = { GEMINI_API_KEY: "test-key", GEMINI_API_URL: "https://gemini.test/v1beta" };

function fakeFetch(reply, calls) {
  return async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return { ok: true, json: async () => reply };
  };
}

test("a YouTube link is found in the message, with or without extra words", () => {
  assert.equal(
    extractYoutubeUrl("Обобщи това видео: https://www.youtube.com/watch?v=dQw4w9WgXcQ."),
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  );
  assert.equal(extractYoutubeUrl("виж https://youtu.be/dQw4w9WgXcQ"), "https://youtu.be/dQw4w9WgXcQ");
  assert.equal(isYoutubeRequest("https://youtube.com/shorts/abcdef123"), true);
  assert.equal(isYoutubeRequest("гледах видео вчера"), false);
});

test("places questions go to the maps, other questions do not", () => {
  assert.equal(isPlacesRequest("Намери наблизо: аптека в Лозенец"), true);
  assert.equal(isPlacesRequest("Как да стигна до НДК от летището?"), true);
  assert.equal(isPlacesRequest("Препоръчай ресторант близо до Витошка"), true);
  assert.equal(isPlacesRequest("Find nearby: pharmacy"), true);
  assert.equal(isPlacesRequest("Напиши ми писмо до шефа"), false);
});

test("the video is read by Gemini from its link and the link is the source", async () => {
  const calls = [];
  const result = await summarizeYoutubeVideo("Обобщи това видео: https://youtu.be/dQw4w9WgXcQ", {
    env,
    fetchImpl: fakeFetch({ candidates: [{ content: { parts: [{ text: "Видеото е за..." }] } }] }, calls),
  });
  assert.equal(result.text, "Видеото е за...");
  assert.deepEqual(result.sources, [{ title: "Видеото в YouTube", url: "https://youtu.be/dQw4w9WgXcQ" }]);
  assert.equal(calls[0].body.contents[0].parts[0].fileData.fileUri, "https://youtu.be/dQw4w9WgXcQ");
  assert.match(calls[0].body.contents[0].parts[1].text, /Обобщи видеото/u);
});

test("places use Google Maps grounding and return the places as sources", async () => {
  const calls = [];
  const result = await askGoogleMaps("Намери наблизо: аптека в Лозенец", {
    env,
    fetchImpl: fakeFetch(
      {
        candidates: [
          {
            content: { parts: [{ text: "Аптека Х е на 300 м." }] },
            groundingMetadata: {
              groundingChunks: [
                { maps: { uri: "https://maps.google.com/?cid=1", title: "Аптека Х" } },
                { maps: { uri: "https://maps.google.com/?cid=1", title: "Аптека Х" } },
              ],
            },
          },
        ],
      },
      calls,
    ),
  });
  assert.deepEqual(calls[0].body.tools, [{ googleMaps: {} }]);
  assert.equal(result.text, "Аптека Х е на 300 м.");
  assert.deepEqual(result.sources, [{ title: "Аптека Х", url: "https://maps.google.com/?cid=1" }]);
});

test("without the Gemini key the tools say so instead of failing silently", async () => {
  await assert.rejects(() => askGoogleMaps("аптека наблизо", { env: {} }), /Gemini не е конфигуриран/u);
});

test("chat turns a video link and a places question into the tools, and members may use both", () => {
  const video = detectCapabilityRequests("Обобщи това видео: https://youtu.be/dQw4w9WgXcQ");
  assert.equal(video[0]?.capability, "video.read");
  const places = detectCapabilityRequests("Намери наблизо: аптека в Лозенец");
  assert.equal(places[0]?.capability, "places.search");
  const member = { role: "member" };
  assert.equal(filterCapabilityRequestsForIdentity(video, member).length, 1);
  assert.equal(filterCapabilityRequestsForIdentity(places, member).length, 1);
});

test("the chef and the coach show YouTube and maps among their tools", () => {
  const presets = Object.fromEntries(listAssistantPresets().map((item) => [item.id, item.tools.map(({ id }) => id)]));
  assert.ok(presets.chef.includes("youtube") && presets.chef.includes("maps"));
  assert.ok(presets.coach.includes("youtube") && presets.coach.includes("maps"));
});

test("a recipe or a picture with a place word is not a maps question", () => {
  assert.equal(isPlacesRequest("Покажи ми как се прави ресторантска паста"), false);
  assert.equal(isPlacesRequest("Препоръчай ресторантска рецепта"), false);
  assert.equal(isPlacesRequest("Покажи снимка на хотелска стая"), false);
  assert.equal(isPlacesRequest("Има ли аптека наблизо до НДК?"), true);
});

test("“не използвай инструменти” keeps the video and maps tools out", () => {
  const requests = detectCapabilityRequests(
    "Не използвай инструменти. Само обсъди https://youtu.be/dQw4w9WgXcQ",
  );
  assert.equal(requests.some(({ capability }) => capability === "video.read"), false);
});

test("when the maps are out of quota, the place question is answered from a web search", async () => {
  const searched = [];
  const result = await askGoogleMaps("Намери наблизо: аптека в Пловдив", {
    env,
    fetchImpl: async () => ({ ok: false, status: 429, text: async () => "RESOURCE_EXHAUSTED" }),
    fallbackSearch: async (query) => {
      searched.push(query);
      return { text: "Аптека Y, ул. Главна 1", sources: [{ title: "Y", url: "https://y.test" }] };
    },
  });
  assert.equal(result.text, "Аптека Y, ул. Главна 1");
  assert.match(searched[0], /аптека в Пловдив/u);
});

test("a city, the usual word forms and plain statements are read right", () => {
  assert.equal(isPlacesRequest("Препоръчай ресторант във Варна"), true);
  assert.equal(isPlacesRequest("Намери хотел в Пловдив"), true);
  assert.equal(isPlacesRequest("Намери кафене наблизо"), true);
  assert.equal(isPlacesRequest("Къде е аптеката?"), true);
  assert.equal(isPlacesRequest("Ресторантът беше близо до дома ми"), false);
  assert.equal(isPlacesRequest("Не искам ресторант наблизо"), false);
});

test("YouTube video summary works via Vertex AI Service Account without GEMINI_API_KEY", async () => {
  const seen = [];
  const result = await summarizeYoutubeVideo("Обобщи https://youtu.be/dQw4w9WgXcQ", {
    env: {
      VERTEX_AI_ENABLED: "true",
      VERTEX_AI_PROJECT_ID: "novarium-test",
      VERTEX_AI_LOCATION: "us-central1",
      VERTEX_AI_MODEL: "gemini-2.5-flash",
    },
    accessTokenImpl: async () => "vertex-bearer-token",
    fetchImpl: async (url, init) => {
      seen.push({ url, auth: init.headers.Authorization });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: "Кратко обобщение от Vertex AI." }] } }],
        }),
      };
    },
  });
  assert.equal(result.text, "Кратко обобщение от Vertex AI.");
  assert.equal(seen.length, 1);
  assert.match(seen[0].url, /aiplatform\.googleapis\.com/u);
  assert.equal(seen[0].auth, "Bearer vertex-bearer-token");
});

const vertexFixture = {
  VERTEX_AI_ENABLED: "true",
  VERTEX_AI_PROJECT_ID: "novarium-fixture",
  VERTEX_AI_LOCATION: "us-central1",
  VERTEX_AI_MODEL: "gemini-configured",
};
const cloudRunFixture = { K_SERVICE: "fixture-service", GOOGLE_CLOUD_PROJECT: "novarium-fixture" };
const fixtureIdentity = { role: "member", id: "fixture-member" };
const fakeAnswer = { candidates: [{ content: { parts: [{ text: "Synthetic answer" }] } }] };
const toolCases = [
  ["youtube", summarizeYoutubeVideo, "Обобщи https://youtu.be/fixture123", "GEMINI_VIDEO_MODEL"],
  ["maps", askGoogleMaps, "Намери наблизо: аптека в Пловдив", "GEMINI_MAPS_MODEL"],
];

test("Gemini tools use one exact endpoint model and matching reservation on each transport", async () => {
  for (const [route, call, prompt, variable] of toolCases) {
    for (const [fixtureEnv, option, provider, model, location] of [
      [vertexFixture, {}, "vertex-gemini", "gemini-configured", "us-central1"],
      [cloudRunFixture, {}, "vertex-gemini", "gemini-3.8-flash", "global"],
      [{ ...vertexFixture, [variable]: "gemini-tool" }, {}, "vertex-gemini", "gemini-tool", "us-central1"],
      [{ ...vertexFixture, [variable]: "gemini-tool" }, { model: "gemini-option" }, "vertex-gemini", "gemini-option", "us-central1"],
      [{ ...vertexFixture, ...env, [variable]: "gemini-tool" }, {}, "gemini", "gemini-tool", ""],
      [env, {}, "gemini", "gemini-3.8-flash", ""],
    ]) {
      const events = [];
      const budget = createPublicAiBudgetContext({
        reserve: async (identity, credits, details) => events.push(["reserve", identity, credits, details]),
      });
      const result = await budget({ owner: fixtureIdentity }, null, () => call(prompt, {
        env: fixtureEnv,
        ...option,
        accessTokenImpl: async () => { events.push(["token"]); return "fixture-token"; },
        fetchImpl: async (url, init) => {
          events.push(["request", url]);
          const host = location === "global" ? "aiplatform.googleapis.com" : `${location}-aiplatform.googleapis.com`;
          const expected = provider === "vertex-gemini"
            ? `https://${host}/v1/projects/novarium-fixture/locations/${location}/publishers/google/models/${model}:generateContent`
            : `https://gemini.test/v1beta/models/${model}:generateContent`;
          assert.equal(url, expected);
          if (provider === "vertex-gemini") {
            assert.equal(init.headers.Authorization, "Bearer fixture-token");
            assert.equal(init.headers["x-goog-api-key"], undefined);
          } else {
            assert.equal(init.headers["x-goog-api-key"], "test-key");
            assert.equal(init.headers.Authorization, undefined);
          }
          return Response.json(fakeAnswer);
        },
      }));
      assert.deepEqual(result.metadata, { provider, requestedModel: model, reportedModel: null, route });
      assert.deepEqual(events.filter(([type]) => type === "reserve"), [["reserve", fixtureIdentity, PUBLIC_FILE_CREDITS, { provider, model }]]);
      assert.equal(events.at(-2)[0], "reserve");
      assert.equal(events.at(-1)[0], "request");
      assert.equal(events.filter(([type]) => type === "token").length, provider === "vertex-gemini" ? 1 : 0);
    }
  }
});

test("inconsistent or malformed Gemini tool override stops before token, reservation or request", async () => {
  for (const [, call, prompt, variable] of toolCases) {
    for (const fixtureEnv of [vertexFixture, env]) {
      for (const model of ["gemini-invalid/path", " gemini-trimmed ", "https://evil.test"]) {
        const unexpected = () => assert.fail("Invalid configuration must not invoke a paid path");
        const budget = createPublicAiBudgetContext({ reserve: unexpected });
        await assert.rejects(() => budget({ owner: fixtureIdentity }, null, () => call(prompt, {
          env: { ...fixtureEnv, [variable]: model },
          accessTokenImpl: unexpected,
          fetchImpl: unexpected,
          fallbackSearch: unexpected,
        })), error => error.code === "GEMINI_TOOL_CONFIG_INVALID");
      }
    }
  }
});

test("Maps only uses the separately budgeted web fallback for an explicit upstream 429", async () => {
  const events = [];
  const budget = createPublicAiBudgetContext({
    reserve: async (_identity, credits, details) => events.push(["reserve", credits, details]),
  });
  const signal = new AbortController().signal;
  const result = await budget({ owner: fixtureIdentity }, null, () => askGoogleMaps("Намери аптека", {
    env, signal,
    fetchImpl: async () => {
      events.push(["maps"]);
      return new Response("quota", { status: 429 });
    },
    fallbackSearch: async (_query, options) => {
      assert.equal(options.env, env);
      assert.equal(options.signal, signal);
      await reservePublicAiCall([{ role: "user", content: "fixture" }], "vertex-gemini", "gemini-fallback");
      events.push(["web"]);
      return { text: "Synthetic web answer", sources: [] };
    },
  }));
  assert.deepEqual(result.metadata, { route: "web-search-fallback" });
  assert.match(formatGeminiToolResult(result), /Резултатът е от интернет търсене/u);
  assert.deepEqual(events.map(([type]) => type), ["reserve", "maps", "reserve", "web"]);
  assert.deepEqual(events[0][2], { provider: "gemini", model: "gemini-3.8-flash" });
  assert.deepEqual(events[2][2], { provider: "vertex-gemini", model: "gemini-fallback" });
});

test("ambiguous Maps failure or reservation denial has no fallback or second paid request", async () => {
  for (const failure of [
    async () => { throw new Error("synthetic transport timeout"); },
    async () => new Response("unavailable", { status: 503 }),
    async () => new Response("invalid JSON", { status: 200 }),
    async () => Response.json({ candidates: [] }),
  ]) {
    let calls = 0, reserves = 0, fallbackCalls = 0;
    const budget = createPublicAiBudgetContext({ reserve: async () => { reserves++; } });
    await assert.rejects(() => budget({ owner: fixtureIdentity }, null, () => askGoogleMaps("Намери аптека", {
      env,
      fetchImpl: async () => { calls++; return failure(); },
      fallbackSearch: () => { fallbackCalls++; throw new Error("Unexpected fallback"); },
    })));
    assert.equal(calls, 1);
    assert.equal(reserves, 1);
    assert.equal(fallbackCalls, 0);
  }
  const denied = new Error("synthetic denied budget");
  const budget = createPublicAiBudgetContext({ reserve: async () => { throw denied; } });
  await assert.rejects(() => budget({ owner: fixtureIdentity }, null, () => askGoogleMaps("Намери аптека", {
    env,
    fetchImpl: () => assert.fail("Budget denial must prevent request"),
    fallbackSearch: () => assert.fail("Budget denial must prevent fallback"),
  })), error => error === denied);
});

test("canonical capability engine uses the same validated runtime env and returns route metadata", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(url);
    assert.ok(url === "https://gemini.test/v1beta/models/gemini-video:generateContent" || url === "https://gemini.test/v1beta/models/gemini-maps:generateContent");
    return Response.json(fakeAnswer);
  });
  const exactEnv = { ...env, GEMINI_VIDEO_MODEL: "gemini-video", GEMINI_MAPS_MODEL: "gemini-maps" };
  const reservations = [];
  const budget = createPublicAiBudgetContext({ reserve: async (_identity, credits, details) => reservations.push([credits, details]) });
  for (const [capability, route, model, message] of [
    ["video.read", "youtube", "gemini-video", "Обобщи https://youtu.be/fixture123"],
    ["places.search", "maps", "gemini-maps", "Намери аптека"],
  ]) {
    const result = await budget({ owner: fixtureIdentity }, null, () => executeCapability(capability, { message }, { env: exactEnv }));
    assert.equal(result.permission.decision, "allow");
    assert.match(result.output, /Synthetic answer/u);
    assert.deepEqual(result.metadata, { provider: "gemini", requestedModel: model, reportedModel: null, route });
  }
  assert.equal(calls.length, 2);
  assert.deepEqual(reservations, [
    [PUBLIC_FILE_CREDITS, { provider: "gemini", model: "gemini-video" }],
    [PUBLIC_FILE_CREDITS, { provider: "gemini", model: "gemini-maps" }],
  ]);
});

test("Gemini result separates requested alias from validated reported modelVersion", async () => {
  for (const [route, call, prompt] of toolCases) {
    for (const [reported, expected] of [["gemini-version-001", "gemini-version-001"], [undefined, null], ["private text with spaces", null], ["x".repeat(121), null]]) {
      const result = await call(prompt, {
        env, model: "gemini-requested",
        fetchImpl: async () => Response.json({ ...fakeAnswer, modelVersion: reported }),
      });
      assert.deepEqual(result.metadata, { provider: "gemini", requestedModel: "gemini-requested", reportedModel: expected, route });
    }
  }
});

test("cancelled Gemini tools stop before reservation after OAuth and before dispatch after reservation", async () => {
  for (const [, call, prompt] of toolCases) {
    for (const stage of ["initial", "oauth", "budget"]) {
      const controller = new AbortController();
      let tokens = 0, reserves = 0, requests = 0, fallbacks = 0;
      if (stage === "initial") controller.abort();
      const budget = createPublicAiBudgetContext({
        reserve: async () => {
          reserves++;
          if (stage === "budget") { await Promise.resolve(); controller.abort(); }
        },
      });
      await assert.rejects(() => budget({ owner: fixtureIdentity }, null, () => call(prompt, {
        env: vertexFixture,
        signal: controller.signal,
        accessTokenImpl: async () => {
          tokens++;
          if (stage === "oauth") { await Promise.resolve(); controller.abort(); }
          return "fixture-token";
        },
        fetchImpl: async () => { requests++; return Response.json(fakeAnswer); },
        fallbackSearch: async () => { fallbacks++; return { text: "Unexpected", sources: [] }; },
      })), error => error.code === "GEMINI_TOOL_CANCELLED");
      assert.equal(tokens, stage === "initial" ? 0 : 1);
      assert.equal(reserves, stage === "budget" ? 1 : 0);
      assert.equal(requests, 0);
      assert.equal(fallbacks, 0);
    }
  }
});

test("Maps 429 after cancellation never reads error body or triggers fallback", async () => {
  const controller = new AbortController();
  let bodyReads = 0, fallbacks = 0;
  await assert.rejects(() => askGoogleMaps("Намери аптека", {
    env, signal: controller.signal,
    fetchImpl: async () => ({
      get ok() { controller.abort(); return false; },
      status: 429,
      text: async () => { bodyReads++; return "private upstream payload"; },
    }),
    fallbackSearch: async () => { fallbacks++; return { text: "Unexpected", sources: [] }; },
  }), error => error.code === "GEMINI_TOOL_CANCELLED");
  assert.equal(bodyReads, 0);
  assert.equal(fallbacks, 0);
});
