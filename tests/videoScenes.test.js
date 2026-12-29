import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";

process.env.NODE_ENV = "test";
process.env.AI_CORE_PROVIDER = "claude";
process.env.ANTHROPIC_API_KEY = "test-anthropic-key";
process.env.GEMINI_API_KEY = "test-gemini-key";
delete process.env.OPENAI_API_KEY;
delete process.env.VERTEX_AI_ENABLED;
delete process.env.ANTHROPIC_MODEL;

const { default: chatRouter } = await import("../src/routes/chat.js");
const { createPublicAiBudgetContext } = await import("../src/services/publicAiBudget.js");
const { getProductPlansService } = await import("../src/services/productPlansService.js");
const { chatMediaEvent, copiedYes, isCopiedYesLine, isMediaYesReply, longClipReply, mediaAsked, mediaYesAnswer, stepAsksForYes } =
  await import("../src/services/chatMediaProposals.js");
const { clipShape, isLongClipOrder, parseScenes, plainScenes, planVideoScenes, requestedClipSeconds, sceneCount } =
  await import("../src/services/videoScenesService.js");
const { pickDurationSeconds } = await import("../src/services/videoGenerationService.js");

const ORDER = "Направи ми 39-секунден рекламен клип за кафене „Изгрев“, вертикално";
const sceneTexts = (count) =>
  Array.from({ length: count }, (_, at) => `Кафене „Изгрев“ с дървени маси и топла светлина, вертикално. Случка номер ${"абвгде"[at]} с баристка.`);

// ── How long and how many scenes ──────────────────────────────────────────

test("the length of a clip is read from the person's words, and only there", () => {
  for (const [text, seconds] of [
    [ORDER, 39],
    ["направи видео от 16 секунди за куче", 16],
    ["искам 48 секунди видео за морето", 48],
    ["Make a 30-second ad for my bakery", 30],
    ["a 24 seconds video of the sea", 24],
    ["едноминутен клип за магазина", 60],
    ["napravi mi 39 sekunden klip za kafene", 39],
    ["направи видео за куче", 0],
    ["Видео: котка скача", 0],
    ["направи видео за рецепта за 5 минути", 0],
    ["Таймер за 40 секунди", 0],
  ]) {
    assert.equal(requestedClipSeconds(text), seconds, text);
  }
});

test("a clip over 8 seconds is 8-second scenes, at most six", () => {
  assert.deepEqual([0, 5, 8, 9, 16, 17, 39, 40, 48, 60, 600].map(sceneCount), [1, 1, 1, 2, 2, 3, 5, 5, 6, 6, 6]);
});

test("only a direct order starts a long clip by its words alone", () => {
  assert.equal(isLongClipOrder(ORDER), true);
  assert.equal(isLongClipOrder("napravi mi 39 sekunden klip za kafene"), true);
  for (const text of [
    "Напиши сценарий за 39-секунден рекламен клип",
    "Колко струва 39-секунден рекламен клип?",
    "Не прави 39-секунден клип",
    "Направи видео от 8 секунди",
    "39-секунден рекламен клип",
  ]) {
    assert.equal(isLongClipOrder(text), false, text);
  }
});

test("the scenes are exactly as many as asked, different, and carry no length of the whole clip", async () => {
  const good = JSON.stringify({ scenes: sceneTexts(5) });
  assert.equal(parseScenes(good, 5).length, 5);
  assert.equal(parseScenes(good, 4), null);
  assert.equal(parseScenes("няма JSON", 5), null);
  assert.equal(parseScenes(JSON.stringify({ scenes: Array(2).fill(sceneTexts(1)[0]) }), 2), null);
  assert.deepEqual(parseScenes('{"scenes":[]}', 5), []);
  // The generator must not read „39 секунди“ as one scene's own length.
  const plain = plainScenes(ORDER, 5);
  assert.equal(new Set(plain).size, 5);
  for (const scene of plain) {
    assert.match(scene, /„Изгрев“/u);
    assert.equal(requestedClipSeconds(scene), 0);
    assert.equal(pickDurationSeconds(scene, 8), 8);
  }
  // The model's scenes, its silence, and no subject.
  let asked;
  const askJson = async (options) => {
    asked = options;
    return options.parse(good);
  };
  assert.deepEqual(await planVideoScenes({ description: ORDER, seconds: 39, askJson }), sceneTexts(5));
  assert.equal(asked.schemaName, "novarium_video_scenes");
  assert.match(asked.content, /exactly 5 consecutive scenes of 8 seconds/u);
  const silent = async () => null;
  assert.equal((await planVideoScenes({ description: ORDER, seconds: 39, askJson: silent })).length, 5);
  assert.equal(await planVideoScenes({ description: ORDER, seconds: 39, askJson: silent, fallback: false }), null);
  assert.equal(clipShape(ORDER), "9:16");
});

test("the text of a long clip says how many scenes, how long and what it costs a member", () => {
  const member = longClipReply({ scenes: 5, seconds: 39, member: true });
  assert.match(member, /клип от 5 сцени по 8 секунди, общо около 40 секунди/u);
  assert.match(member, /Струва 500 единици \(по 100 на сцена/u);
  assert.match(member, /доказано неизпратена или изрично отхвърлена в началото заявка и потвърдено възстановяване/u);
  assert.match(member, /Не повтаряй приета или неясна заявка преди проверка/u);
  assert.doesNotMatch(member, /ако сцена не стане, единиците ѝ се връщат/u);
  const memberEnglish = longClipReply({ scenes: 5, seconds: 39, member: true, english: true });
  assert.match(memberEnglish, /500 units \(100 a scene\)/u);
  assert.match(memberEnglish, /not dispatched or was explicitly rejected at the start and the refund is confirmed/u);
  assert.match(memberEnglish, /Do not retry an accepted or uncertain attempt before checking/u);
  assert.doesNotMatch(memberEnglish, /units of a scene that fails come back/u);
  assert.doesNotMatch(longClipReply({ scenes: 5, seconds: 39 }), /единици/u);
  assert.match(longClipReply({ scenes: 6, seconds: 90 }), /^Най-дългият клип, който мога да направя, е 48 секунди\./u);
  // The next „да“ must not start the whole clip again.
  assert.equal(isMediaYesReply(member), false);
  // The offer of such a clip has the price of all its scenes.
  assert.equal(chatMediaEvent([{ kind: "video", prompt: "Клип от 39 секунди за кафене" }], { member: true }).items[0].units, 500);
});

// ── The copied Next line ──────────────────────────────────────────────────

const offerAnswer = "Видео: Пара над чаша кафе, сутрешна светлина\n\nСледва: напиши „да“ и правя видеото.";
const offerTurns = [
  { role: "user", content: "Реклама за кафене" },
  { role: "assistant", content: offerAnswer },
];

test("the Next line sent back word for word is the yes it asks for", () => {
  assert.equal(stepAsksForYes("напиши „да“ и правя картинките"), true);
  assert.equal(stepAsksForYes("Обади се на Ана"), false);
  for (const text of ["Следва: напиши „да“ и правя видеото.", "Следва: напиши „да“ и правя видеото", "напиши „да“ и правя видеото."]) {
    assert.equal(isCopiedYesLine(text), true, text);
    assert.equal(copiedYes(text, offerTurns), true, text);
    const reply = mediaYesAnswer(text, offerTurns, { mediaCard: { made: [] }, available: { video: true } });
    assert.equal(reply.media.start, true, text);
    assert.equal(reply.media.items.length, 1);
  }
  // Another answer's line starts nothing.
  assert.equal(copiedYes("Следва: напиши „да“ и правя картинките.", offerTurns), false);
  assert.equal(copiedYes("Следва: напиши „да“ и правя видеото.", [{ role: "user", content: "x" }, { role: "assistant", content: "Готово." }]), false);
});

test("what „Съвет“ was asked to make, and what is only advice", () => {
  assert.equal(mediaAsked("Направи ми видео за кафене"), "video");
  assert.equal(mediaAsked("искам картинка с котка"), "image");
  assert.equal(mediaAsked("нарисувай котка"), "image");
  assert.equal(mediaAsked("napravi mi video za kafene"), "video");
  for (const text of ["Как да направя видео за кафене?", "Искам съвет за видео", "Дали да направя клип?", "Кой телефон да купя?"]) {
    assert.equal(mediaAsked(text), "", text);
  }
});

// ── The chat route ────────────────────────────────────────────────────────

const owner = { id: "owner", login: "owner", displayName: "Радко", role: "owner", memoryOwnerId: "scenes-owner" };
const member = { id: "m", displayName: "Ана", role: "member", authProvider: "identity-platform", memoryOwnerId: "identity-platform:scenes-member" };

function chatApp(identity) {
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use(
    "/chat",
    (req, _res, next) => {
      req.owner = identity;
      next();
    },
    createPublicAiBudgetContext({ reserve: async () => "reservation", refund: async () => true }),
    chatRouter,
  );
  return app;
}

// The plain-words reader answers `plain`, the scene writer `scenes`, and the
// chat model `reply`; every kind of call is counted.
function stubModels(t, { plain = { action: "none" }, scenes = null, reply = "Отговор.", remaining = 10_000 } = {}) {
  const count = { plain: 0, scenes: 0, chat: 0 };
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const body = JSON.parse(options.body || "{}");
    if (new URL(String(url)).hostname === "generativelanguage.googleapis.com") {
      const prompt = JSON.stringify(body.contents || "");
      // Anything but a request for JSON is a Council adviser (gemini-api).
      let text = body.generationConfig?.responseMimeType ? '{"calls":[]}' : reply;
      if (prompt.includes("You read one message a person wrote")) {
        count.plain += 1;
        text = JSON.stringify(plain);
      } else if (prompt.includes("You split one video clip")) {
        count.scenes += 1;
        text = scenes ? JSON.stringify({ scenes }) : "не мога";
      }
      return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
    }
    assert.equal(String(url), "https://api.anthropic.com/v1/messages");
    count.chat += 1;
    return Response.json({ model: body.model, content: [{ type: "text", text: reply }], stop_reason: "end_turn", usage: {} });
  });
  const plans = getProductPlansService();
  t.mock.method(plans, "useFreeChat", async () => false);
  t.mock.method(plans, "usage", async () => ({ remaining }));
  return count;
}
const event = (text, name) => JSON.parse(text.match(new RegExp(`event: ${name}\\ndata: (.+)\\n\\n`, "u"))?.[1] || "null");
const say = async (identity, body) => {
  const { text } = await request(chatApp(identity)).post("/chat/chat").send(body).expect(200);
  return { text: event(text, "token")?.token || "", done: event(text, "done"), raw: text };
};
const makeVideo = (picture) => ({ action: "video.make", picture });

test("an order for a 39-second ad starts five scenes at once, with their price for a member", async (t) => {
  const count = stubModels(t, { plain: makeVideo("Клип от 39 секунди за кафене „Изгрев“, вертикално"), scenes: sceneTexts(5) });
  const { text, done, raw } = await say(member, { sessionId: "scenes-39", message: ORDER });
  assert.equal(done?.mode, "plain-words-media", raw);
  assert.equal(done.media.start, true);
  assert.deepEqual(done.media.items.map(({ prompt }) => prompt), sceneTexts(5));
  assert.deepEqual(done.media.items.map(({ units }) => units), [100, 100, 100, 100, 100]);
  const places = done.media.items.map(({ scene }) => scene);
  assert.deepEqual(places.map(({ index }) => index), [1, 2, 3, 4, 5]);
  assert.equal(new Set(places.map(({ clip }) => clip)).size, 1);
  assert.ok(places.every(({ count: total, seconds, aspectRatio }) => total === 5 && seconds === 8 && aspectRatio === "9:16"));
  assert.match(text, /5 сцени по 8 секунди/u);
  assert.match(text, /Струва 500 единици/u);
  assert.equal(count.chat, 0);
});

test("the order starts even when the reader saw only a script in it; without scenes the model answers", async (t) => {
  stubModels(t, { scenes: sceneTexts(5) });
  const made = await say(owner, { sessionId: "scenes-reader-none", message: ORDER });
  assert.equal(made.done.mode, "plain-words-media");
  assert.equal(made.done.media.items.length, 5);
  assert.doesNotMatch(made.text, /единици/u);
  t.mock.restoreAll();
  const count = stubModels(t, { reply: "Ето идея." });
  const answered = await say(owner, { sessionId: "scenes-no-writer", message: ORDER });
  assert.equal(answered.done.media, undefined);
  assert.equal(count.chat, 1);
});

test("a clip the member has no units for starts nothing, and one of 8 seconds stays one video", async (t) => {
  const count = stubModels(t, { plain: makeVideo("Клип от 39 секунди за кафене"), scenes: sceneTexts(5), remaining: 300 });
  const poor = await say(member, { sessionId: "scenes-poor", message: ORDER });
  assert.equal(poor.done.media, undefined);
  assert.match(poor.text, /5 сцени и струва 500 единици, а имаш 300\. Не съм започнал нищо/u);
  assert.equal(count.scenes, 0);
  t.mock.restoreAll();
  stubModels(t, { plain: makeVideo("Видео от 8 секунди за куче в парка") });
  const short = await say(member, { sessionId: "scenes-short", message: "Направи видео от 8 секунди за куче в парка" });
  assert.equal(short.done.media.items.length, 1);
  assert.equal(short.done.media.items[0].scene, undefined);
});

test("a yes, or the copied Next line, to an offered long clip starts its scenes, also with „Съвет“ on", async (t) => {
  const offer = "Видео: Клип от 24 секунди за кафене „Изгрев“ с баристка и чаша кафе, вертикално\n\nСледва: напиши „да“ и правя видеото.";
  stubModels(t, { reply: offer, scenes: sceneTexts(3) });
  for (const [at, message] of ["да", "Следва: напиши „да“ и правя видеото."].entries()) {
    const sessionId = `scenes-yes-${at}`;
    await say(member, { sessionId, message: "Реклама за кафене с видео" });
    const yes = await say(member, {
      sessionId,
      message,
      council: true,
      recentHistory: [
        { role: "user", content: "Реклама за кафене с видео" },
        { role: "assistant", content: offer },
      ],
    });
    assert.equal(yes.done.mode, "media-yes", message);
    assert.equal(yes.done.media.items.length, 3, message);
    assert.match(yes.text, /3 сцени по 8 секунди.*Струва 300 единици/u);
  }
});

test("„Съвет“ makes a video it is ordered, and offers the button when it only discusses", async (t) => {
  // The Council runs only with Vertex set up; its own calls are stubbed.
  Object.assign(process.env, { VERTEX_AI_ENABLED: "true", VERTEX_AI_PROJECT_ID: "novarium-test" });
  t.after(() => {
    delete process.env.VERTEX_AI_ENABLED;
    delete process.env.VERTEX_AI_PROJECT_ID;
  });
  const direct = stubModels(t, { plain: makeVideo("Куче тича в парка, слънчево") });
  const council = { council: true, councilProviders: ["gemini-api"] };
  const message = "Направи ми видео с куче в парка";
  const made = await say(owner, { sessionId: "council-video", message, ...council });
  assert.equal(made.done.mode, "plain-words-media");
  assert.equal(made.done.media.items[0].kind, "video");
  assert.match(made.text, /^Изключих „Съвет“ за това съобщение/u);
  assert.equal(direct.chat, 0);
  t.mock.restoreAll();

  // Not read as an order: the discussion, one clear line and the button.
  stubModels(t, { reply: "Като съветник не мога да генерирам видео." });
  const discussed = await say(owner, { sessionId: "council-discuss", message, ...council });
  assert.equal(discussed.done.mode, "council", discussed.raw);
  assert.equal(discussed.done.councilMedia, "video");
  assert.match(discussed.text, /„Съвет“ само обсъжда и не прави видео\. Натисни бутона отдолу/u);
  t.mock.restoreAll();

  // The button's request leaves the Council out.
  const off = stubModels(t, { plain: makeVideo("Куче тича в парка, слънчево") });
  const pressed = await say(owner, { sessionId: "council-off", message, withoutCouncil: true });
  assert.equal(pressed.done.mode, "plain-words-media");
  assert.doesNotMatch(pressed.text, /Съвет/u);
  assert.equal(off.chat, 0);
  t.mock.restoreAll();

  // Real advice stays with the Council, without the line, and unread.
  const advice = stubModels(t, { reply: "Снимай сутрин." });
  const asked = await say(owner, { sessionId: "council-advice", message: "Как да направя видео за кафене?", ...council });
  assert.equal(asked.done.mode, "council", asked.raw);
  assert.equal(asked.done.councilMedia, undefined);
  assert.equal(advice.plain, 0);
});
