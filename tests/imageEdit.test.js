import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { GoogleAuth } from "google-auth-library";

Object.assign(process.env, {
  NODE_ENV: "test",
  OPENAI_API_KEY: "synthetic-openai-key",
  AI_CORE_PROVIDER: "openai",
  VERTEX_AI_ENABLED: "true",
  VERTEX_AI_PROJECT_ID: "novarium-test",
  GITHUB_REPOSITORY: "radostinvgeorgiev-commits/sunchron-backend",
  GITHUB_SESSION_ENCRYPTION_KEY: "synthetic-image-edit-key",
});
delete process.env.GEMINI_API_KEY;
delete process.env.GEMINI_IMAGE_MODEL;

const { default: app } = await import("../server.js");
const { createGitHubSession } = await import("../src/services/githubOAuthService.js");
const { createImageGenerationService } = await import("../src/services/imageGenerationService.js");
const { createPublicAiBudgetContext } = await import("../src/services/publicAiBudget.js");
const { isImageEditRequest } = await import("../src/services/smartRoutingService.js");
const { evaluatePermission } = await import("../src/services/permissionService.js");

const REPORTED =
  "направи снимката по хубава да изглеждаме по млади и по слаби, интериора по празнично";

// Synthetic bytes with real container signatures; no photo of anyone.
const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from("synthetic-original")]);
const EDITED = Buffer.concat([Buffer.from([255, 216, 255]), Buffer.from("synthetic-edited")]);
const dataUrl = (mime, bytes) => `data:${mime};base64,${bytes.toString("base64")}`;
const photo = { dataUrl: dataUrl("image/png", PNG), mimeType: "image/png", name: "private-name.png" };
const pdf = { dataUrl: dataUrl("application/pdf", Buffer.from("%PDF-1.4\n")), mimeType: "application/pdf" };

const VERTEX_ENV = Object.freeze({
  VERTEX_AI_ENABLED: "true",
  VERTEX_AI_PROJECT_ID: "project-123",
  VERTEX_AI_LOCATION: "global",
  VERTEX_AI_MODEL: "gemini-2.5-flash",
});
const authClient = { getRequestHeaders: async () => ({ Authorization: "Bearer synthetic" }) };

const imageReply = (bytes = EDITED, mimeType = "image/jpeg", extra = {}) =>
  Response.json({
    candidates: [{ content: { parts: [{ text: "Ето." }, { inlineData: { data: bytes.toString("base64"), mimeType } }] }, ...extra }],
  });

function service(respond = () => imageReply(), env = VERTEX_ENV) {
  const calls = [];
  return {
    calls,
    ...createImageGenerationService({
      env,
      authClient,
      fetchImpl: async (url, options) => {
        calls.push({ url, body: JSON.parse(options.body) });
        return respond();
      },
    }),
  };
}

// Runs inside the same request context as a member's (or the owner's) request.
async function asAccount(role, run) {
  const reserved = [];
  const middleware = createPublicAiBudgetContext({
    reserve: async (identity, units, details) => reserved.push({ id: identity.id, units, ...details }),
  });
  const api = express();
  api.get("/", (req, _res, next) => { req.owner = { id: `synthetic-${role}`, role }; next(); }, middleware, async (_req, res) => {
    try {
      res.json({ value: await run() });
    } catch (error) {
      res.json({ code: error.code, message: error.message });
    }
  });
  return { reserved, ...(await request(api).get("/")).body };
}

test("an edit sends the person's exact photo bytes and returns the edited picture", async () => {
  const edit = service();
  const result = await edit.edit(REPORTED, photo);
  assert.equal(result.image, dataUrl("image/jpeg", EDITED));
  assert.equal(edit.calls.length, 1);
  assert.match(edit.calls[0].url, /gemini-3\.1-flash-image:generateContent/u);
  const { contents, generationConfig } = edit.calls[0].body;
  assert.equal(contents.length, 1);
  assert.match(contents[0].parts[0].text, /по млади и по слаби/u);
  assert.deepEqual(contents[0].parts[1], { inlineData: { mimeType: "image/png", data: PNG.toString("base64") } });
  assert.deepEqual(generationConfig.responseModalities, ["TEXT", "IMAGE"]);
});

test("a member pays exactly 2 units once and asks for a size that fits the 1024 token cap", async () => {
  const edit = service();
  const run = await asAccount("member", () => edit.edit(REPORTED, photo));
  assert.equal(run.value.image, dataUrl("image/jpeg", EDITED));
  assert.deepEqual(run.reserved, [{ id: "synthetic-member", units: 2, provider: "vertex-gemini", model: "gemini-3.1-flash-image" }]);
  assert.equal(edit.calls[0].body.generationConfig.maxOutputTokens, 1024);
  assert.deepEqual(edit.calls[0].body.generationConfig.imageConfig, { imageSize: "512" });
});

test("the owner pays no site units and keeps the model's own size", async () => {
  const edit = service();
  const run = await asAccount("owner", () => edit.edit(REPORTED, photo));
  assert.ok(run.value.image);
  assert.deepEqual(run.reserved, []);
  assert.equal(edit.calls[0].body.generationConfig.imageConfig, undefined);
});

test("a member is never charged for a model whose small size is unknown", async () => {
  const edit = service(undefined, { ...VERTEX_ENV, GEMINI_IMAGE_MODEL: "gemini-2.5-flash-image" });
  const run = await asAccount("member", () => edit.edit(REPORTED, photo));
  assert.equal(run.code, "IMAGE_EDIT_NOT_CONFIGURED");
  assert.deepEqual(run.reserved, []);
  assert.equal(edit.calls.length, 0);
});

test("a PDF, a broken or an oversized attachment is refused before any charge or call", async () => {
  const big = Buffer.alloc(5 * 1024 * 1024 + 1);
  PNG.copy(big);
  for (const bad of [
    pdf,
    { dataUrl: "data:image/png;base64,AAAA", mimeType: "image/png" },
    { dataUrl: dataUrl("image/png", big), mimeType: "image/png" },
    null,
  ]) {
    const edit = service();
    const run = await asAccount("member", () => edit.edit(REPORTED, bad));
    assert.ok(run.code, "refused");
    assert.deepEqual(run.reserved, []);
    assert.equal(edit.calls.length, 0);
  }
});

test("no picture, a broken picture, the original back or a cut off answer is an error, with one call", async () => {
  for (const respond of [
    () => Response.json({ candidates: [{ content: { parts: [{ text: "Ето редактираната снимка!" }] } }] }),
    () => imageReply(Buffer.from("not a picture"), "image/png"),
    () => imageReply(EDITED, "image/png"),
    () => imageReply(EDITED, "image/gif"),
    () => imageReply(PNG, "image/png"),
    () => imageReply(EDITED, "image/jpeg", { finishReason: "MAX_TOKENS" }),
    () => new Response("", { status: 500 }),
  ]) {
    const edit = service(respond);
    const run = await asAccount("member", () => edit.edit(REPORTED, photo));
    assert.equal(run.code, "IMAGE_GENERATION_FAILED");
    assert.equal(run.value, undefined);
    assert.equal(edit.calls.length, 1);
    assert.equal(run.reserved.length, 1);
  }
});

test("an explicit request to change the attached photo is recognised in Bulgarian and English", () => {
  for (const message of [
    REPORTED,
    "Направи снимката по-хубава",
    "Моля, редактирай тази снимка",
    "Можеш ли да редактираш снимката?",
    "Махни фона",
    "Добави коледна украса зад нас",
    "Смени фона с плаж",
    "Подмлади ни малко",
    "Направи я черно-бяла",
    "Edit this photo",
    "Can you make us look younger and slimmer?",
    "Please remove the background",
    "Make the interior more festive",
    "Направи по-хубава снимката",
    "Направи ни по-млади",
    "Направи фона по празничен",
    "Turn this into a painting",
    "Retouch it",
  ]) assert.equal(isImageEditRequest(message), true, message);
});

test("questions, reading, other work and refusals are not edit requests", () => {
  for (const message of [
    "Какво виждаш на тази снимка?",
    "Опиши снимката",
    "Прочети текста от снимката",
    "Преведи надписа",
    "Направи ми описание на снимката",
    "Направи таблица от тази снимка",
    "Добави събитието от снимката в календара",
    "Обработи тази фактура",
    "Как да редактирам тази снимка?",
    "Не редактирай снимката, само кажи какво има",
    "Без да променяш снимката, прецени я",
    "Какво би променил на снимката?",
    "Запиши „редактирай снимката“ като текст",
    "Направи рецепта по тази снимка",
    "Направи оценка по снимката",
    "Подобри ли се обривът?",
    "Дали да сменя боята на стената?",
    "Can I change this tyre myself?",
    "Is this a better angle?",
    "Make me a recipe like the one in this photo",
    "Add up the numbers on this receipt",
    "Събери и добави сумите от касовата бележка",
    "What is in this photo?",
    "Describe the picture",
    "How do I edit this photo?",
    "Do not edit it, just tell me who made it",
    "Make a list of the items in this photo",
    "Add this receipt to my expenses",
    "",
  ]) assert.equal(isImageEditRequest(message), false, message);
});

test("image editing has its own permission", () => {
  assert.equal(evaluatePermission("image.edit").decision, "allow");
});

const owner = await createGitHubSession(
  { access_token: "synthetic-token" },
  async () => Response.json({ login: "radostinvgeorgiev-commits" }),
);

async function chat(t, message, image, respond = () => imageReply()) {
  t.mock.method(GoogleAuth.prototype, "getClient", async () => ({
    getRequestHeaders: async () => new Headers({ authorization: "Bearer synthetic" }),
  }));
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url: String(url), body: JSON.parse(options.body) });
    return respond();
  });
  const response = await request(app)
    .post("/chat/chat")
    .set("Cookie", `synchron_github_session=${owner.id}`)
    .send({ sessionId: `image-edit-${Math.random().toString(36).slice(2)}`, message, image });
  const done = response.text.match(/event: done\ndata: (.*)/u)?.[1];
  return { text: response.text, calls, done: done ? JSON.parse(done) : null };
}

for (const [language, message] of [["Bulgarian", REPORTED], ["English", "Make us look younger in this photo"]]) {
  test(`the chat edits the attached photo (${language}) with one image call and no vision call`, async (t) => {
    const run = await chat(t, message, photo);
    assert.equal(run.calls.length, 1);
    assert.match(run.calls[0].url, /gemini-3\.1-flash-image:generateContent/u);
    assert.equal(run.calls[0].body.contents[0].parts[1].inlineData.data, PNG.toString("base64"));
    assert.equal(run.done.tool, "image.edit");
    assert.equal(run.done.editedImage, dataUrl("image/jpeg", EDITED));
    assert.match(run.text, /event: token/u);
  });
}

test("a failed edit is told as a failure, with no invented result", async (t) => {
  const run = await chat(t, REPORTED, photo, () =>
    Response.json({ candidates: [{ content: { parts: [{ text: "Готово!" }] } }] }));
  assert.match(run.text, /event: error/u);
  assert.doesNotMatch(run.text, /editedImage|Готово!|Редактирах/u);
  assert.equal(run.calls.length, 1);
});

for (const [name, message, image] of [
  ["a question about the photo", "Какво виждаш на тази снимка?", photo],
  ["a negated request", "Не редактирай снимката, само я опиши", photo],
  ["a request without tools", "Направи снимката по-хубава без инструменти", photo],
  ["a PDF", "Редактирай документа и махни фона", pdf],
]) {
  test(`${name} keeps the reading path`, async (t) => {
    const run = await chat(t, message, image, () =>
      Response.json({ candidates: [{ content: { parts: [{ text: "Описание." }] } }] }));
    assert.equal(run.done.tool, "vision");
    assert.equal(run.done.editedImage, undefined);
    assert.equal(run.calls.length, 1);
    assert.doesNotMatch(run.calls[0].url, /flash-image/u);
  });
}

test("the free-only model never reaches the paid image model", async (t) => {
  t.mock.method(globalThis, "fetch", async () => assert.fail("no provider call"));
  await request(app)
    .post("/chat/chat")
    .set("Cookie", `synchron_github_session=${owner.id}`)
    .send({ sessionId: "image-edit-free", message: REPORTED, image: photo, model: "groq-gpt-oss-20b" })
    .expect(400);
});
