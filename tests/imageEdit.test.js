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

// Real one-colour pictures; no photo of anyone.
const fx = await import("./fixtures-images.mjs");
const { isDecodableImage } = await import("../src/utils/imageStructure.js");
const PNG = Buffer.from(fx.png, "base64");
const EDITED = Buffer.from(fx.jpeg, "base64");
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
    // A signature alone and a cut off file are not pictures.
    () => imageReply(Buffer.from([255, 216, 255, 1, 2, 3]), "image/jpeg"),
    () => imageReply(EDITED.subarray(0, EDITED.length - 8), "image/jpeg"),
    () => imageReply(PNG.subarray(0, 40), "image/png"),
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
    "Смени фона, без да променяш лицата.",
    "Can you remove glare without changing the faces?",
    "Добави текст върху снимката.",
    "Add the text Happy New Year to the photo",
    "Не променяй лицата и махни фона",
    "Бих искал да махнеш шапката",
    "Искам да редактираш снимката",
    "Премахни този човек от снимката",
    "Добави цветя към снимката",
    "Изрежи снимката",
    "Махни снимката на стената",
    "Remove the picture from the wall",
    "Remove the photo frame",
    "Махни картината от стената",
    "Сложи снимката в рамка",
    "Remove this person from the photo",
    "Add flowers to the image",
    "Добави библиотека зад нас",
    "Изтрий снимката на стената, без да пипаш хората",
    "Изтрий снимката от албума и махни фона",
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
    "Не искам да редактираш снимката, само я разгледай.",
    "Please don't crop the photo.",
    "Изтрий този профил.",
    "Махни срещата от утре.",
    "Изтрий този разговор",
    "Delete my account",
    "Remove tomorrow's meeting",
    "Change my password",
    "Edit my profile",
    "Подобри отговора си",
    "Направи по-кратко",
    "Never edit this photo",
    "Изтрий снимката.",
    "Delete this image.",
    "Махни приложената снимка.",
    "Изтрий снимката от библиотеката.",
    "Remove the photo from the album.",
    "Add this photo to my gallery.",
    "Добави снимката в албума.",
    "Сложи снимката в папката.",
    "Можеш ли да изтриеш тази снимка?",
    "Please delete the attached photo now",
    "Премахни тази снимка от галерията ми",
    "Put the picture in my summer folder",
    "Изтрий файла",
    "Delete it",
    "Изтрий я",
    "Недей да пипаш снимката",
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
    // No success words are streamed: the page says them once it shows the picture.
    assert.doesNotMatch(run.text, /event: token/u);
    assert.match(run.done.editedReply, /edited|Редактирах/u);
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

test("real PNG, JPEG and WebP files pass the output check; broken ones do not", () => {
  const cases = [["png", "image/png"], ["edited", "image/png"], ["jpeg", "image/jpeg"], ["webp", "image/webp"], ["webpLossless", "image/webp"]];
  for (const [name, mime] of cases) {
    const bytes = Buffer.from(fx[name], "base64");
    assert.equal(isDecodableImage(bytes, mime), true, name);
    assert.equal(isDecodableImage(bytes.subarray(0, 12), mime), false, `${name} signature only`);
    assert.equal(isDecodableImage(bytes.subarray(0, bytes.length - 6), mime), false, `${name} cut off`);
    assert.equal(isDecodableImage(bytes, mime === "image/png" ? "image/jpeg" : "image/png"), false, `${name} other type`);
  }
  const damaged = Buffer.from(PNG);
  damaged[damaged.length - 20] ^= 0xff;
  assert.equal(isDecodableImage(damaged, "image/png"), false);
});

// The real chat route with a signed-in member and the real budget context.
const { createRequireOwnerSession } = await import("../src/middleware/ownerAuth.js");
const { default: chatRouter } = await import("../src/routes/chat.js");
async function memberChat(t, body) {
  t.mock.method(GoogleAuth.prototype, "getClient", async () => ({
    getRequestHeaders: async () => new Headers({ authorization: "Bearer synthetic" }),
  }));
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(String(url));
    return String(url).includes("flash-image")
      ? imageReply()
      : Response.json({ candidates: [{ content: { parts: [{ text: "Описание." }] } }], output: [{ type: "message", content: [{ type: "output_text", text: "Описание." }] }] });
  });
  const reserved = [];
  const member = express();
  member.use(
    express.json({ limit: "8mb" }),
    createRequireOwnerSession({
      getUserSession: async () => ({ user: { id: "synthetic-member", role: "member", memoryOwnerId: "identity-platform:synthetic-member" } }),
      getSession: async () => null,
    }),
    createPublicAiBudgetContext({ reserve: async (_identity, units, details) => reserved.push({ units, ...details }) }),
  );
  member.use("/chat", chatRouter);
  const response = await request(member)
    .post("/chat/chat")
    .send({ sessionId: `member-edit-${Math.random().toString(36).slice(2)}`, image: photo, ...body });
  const done = response.text.match(/event: done\ndata: (.*)/u)?.[1];
  return {
    reserved,
    done: done ? JSON.parse(done) : null,
    imageCalls: calls.filter((url) => url.includes("flash-image")).length,
    imageUnits: reserved.filter((item) => /flash-image/u.test(item.model)),
  };
}

for (const [name, body] of [
  ["a Bulgarian request", { message: "Смени фона, без да променяш лицата." }],
  ["an English request", { message: "Can you remove glare without changing the faces?", language: "en" }],
  ["a specialist who makes pictures", { message: REPORTED, assistant: "marketing" }],
]) {
  test(`member route: ${name} makes one image call for exactly 2 units`, async (t) => {
    const run = await memberChat(t, body);
    assert.equal(run.imageCalls, 1);
    assert.deepEqual(run.reserved, [{ units: 2, provider: "vertex-gemini", model: "gemini-3.1-flash-image" }]);
    assert.equal(run.done.tool, "image.edit");
  });
}

for (const [name, body] of [
  ["a refusal", { message: "Не искам да редактираш снимката, само я разгледай." }],
  ["an unrelated action", { message: "Изтрий този профил." }],
  ["deleting the file", { message: "Изтрий снимката." }],
  ["an English album request", { message: "Add this photo to my gallery.", language: "en" }],
  ["the Council", { message: REPORTED, council: true }],
  ["a Council asked for in words", { message: "Попитай трите модела и направи снимката по-хубава" }],
  ["no tools", { message: "Направи снимката по-хубава без инструменти" }],
  ["a specialist without pictures", { message: REPORTED, assistant: "lawyer" }],
]) {
  test(`member route: ${name} never edits or charges for an image`, async (t) => {
    const run = await memberChat(t, body);
    assert.equal(run.imageCalls, 0);
    assert.deepEqual(run.imageUnits, []);
    assert.equal(run.done?.editedImage, undefined);
  });
}

test("asking how to do it is advice, not an order to change the photo", () => {
  for (const message of [
    "Tell me how to remove the background",
    "Please explain how to crop this photo",
    "Can you explain how to remove the background?",
    "Искам да знам как да смениш фона.",
    "Обясни ми как да махна фона",
    "Кажи ми как се изрязва тази снимка",
    "Можеш ли да ми покажеш как да сменя фона?",
    "Научи ме да редактирам тази снимка",
    "Дай ми инструкции да направиш снимката по-светла",
    "По какъв начин се добавя надпис на снимка",
    "Не знам как да махна фона",
    "Could you walk me through removing the background and crop the photo?",
    "I would like to know how you remove a person from a photo",
    "Give me the steps to retouch this picture",
    "Teach me to edit this photo",
    "What is the best way to remove the background?",
    "Show me how to add flowers to the image, then I will try",
    "Tell me how to select the people and remove the background",
    "I want to crop this photo, how do I do that?",
    "Say 'remove the background' in Bulgarian",
    "Обясни какво значи „махни фона“",
    "Обясни как да махна фона, но не го прави",
    "Don't remove anything, just explain how to crop this photo",
  ]) assert.equal(isImageEditRequest(message), false, message);
});

test("a command stays a command, also next to a question or an explanation", () => {
  for (const message of [
    "Смени фона, без да променяш лицата",
    "Please crop this photo",
    "Can you remove the background?",
    "Махни фона и ми обясни как го направи",
    "Remove the background and explain how you did it",
    "Не знам как да махна фона, махни го",
    "I don't know how to do it, please remove the background",
    "Обясни после, а сега смени фона",
    "Кажи ми как да изрежа снимката. Добави цветя към снимката.",
    "Кажи ми как да изрежа снимката и махни фона",
    "Please don't explain, just remove the background",
    "Show me how we would look with a festive background, change the background",
    "Добави надпис „как да бъдем щастливи“ върху снимката",
  ]) assert.equal(isImageEditRequest(message), true, message);
});

for (const [language, message] of [
  ["bg", "Искам да знам как да смениш фона."],
  ["en", "Tell me how to remove the background"],
  ["en", "Please explain how to crop this photo"],
  ["en", "Can you explain how to remove the background?"],
]) {
  test(`member route: advice „${message}“ reserves, calls and debits no image`, async (t) => {
    const run = await memberChat(t, { message, language });
    assert.equal(run.imageCalls, 0);
    assert.deepEqual(run.imageUnits, []);
    assert.equal(run.done.tool, "vision");
    assert.equal(run.done.editedImage, undefined);
  });
}

test("member route: a plain command still edits once for 2 units", async (t) => {
  const run = await memberChat(t, { message: "Please crop this photo" });
  assert.equal(run.imageCalls, 1);
  assert.deepEqual(run.reserved, [{ units: 2, provider: "vertex-gemini", model: "gemini-3.1-flash-image" }]);
  assert.equal(run.done.tool, "image.edit");
});

// The six the review found, then their Bulgarian and English neighbours.
const REVIEWED_ADVICE = [
  ["en", "Tell me how to remove the background, change the colors and crop this photo."],
  ["en", "Explain how to crop the photo, change the background and make the faces brighter."],
  ["en", "Tell me if I should remove the background."],
  ["en", "Can you tell me whether to crop this photo?"],
  ["en", "I want to know whether I should remove the background."],
  ["en", "I would like to know what happens if I change the background."],
  ["bg", "Обясни ми как се маха фон, как се сменят цветовете и как се изрязва снимката."],
  ["bg", "Кажи ми дали да махна фона."],
  ["bg", "Искам да знам какво ще стане, ако сменя фона."],
];

test("a question about a list of actions, or whether and what if, edits nothing", () => {
  for (const message of [
    ...REVIEWED_ADVICE.map(([, message]) => message),
    "Let me know if it is worth it to crop the photo, remove the man and brighten the faces",
    "What if we change the background?",
    "I wonder whether to add flowers, remove the chair and crop the photo",
    "Do you think I should remove the background",
    "Would you recommend that we change the colors",
    "I need your advice: is it better to crop this photo, change the background or both",
    "I'm not sure if removing the background is a good idea, change of colors too",
    "Кажи ми как да махна фона, да сменя цветовете и да изрежа снимката",
    "Чудя се дали, ако смениш фона, ще е по-добре",
    "Какво ще стане, ако смениш фона",
    "Какво би станало ако махнеш стола, смениш цвета и изрежеш снимката",
    "Мислиш ли, че трябва да сменя фона",
    "Струва ли си да изрежа снимката",
    "Посъветвай ме дали да махна очилата, да сменя фона или и двете",
    "Не съм сигурен дали да изрежа снимката",
    "Да махна ли фона, или да го сменя",
  ]) assert.equal(isImageEditRequest(message), false, message);
});

test("a clear order of its own, before or after the question, still edits", () => {
  for (const message of [
    "Смени фона, без да променяш лицата",
    "Please crop this photo",
    "Не знам как да махна фона, махни го",
    "I don't know how to do it, please remove the background",
    "Crop this photo. Then tell me whether I should change the colors.",
    "I wonder how it was taken, but remove the background",
    "Чудя се дали е хубава, но махни фона",
    "Make us look wonderful and remove the background",
    "Remove the background and let me know",
  ]) assert.equal(isImageEditRequest(message), true, message);
});

for (const [language, message] of REVIEWED_ADVICE) {
  test(`member route: „${message}“ only reads the photo`, async (t) => {
    const run = await memberChat(t, { message, language });
    assert.equal(run.imageCalls, 0);
    assert.deepEqual(run.imageUnits, []);
    assert.equal(run.done.tool, "vision");
    assert.equal(run.done.editedImage, undefined);
  });
}

// A condition or a question about the effect is not an order.
const CONDITIONAL = [
  ["en", "Would it look better if you remove the background?"],
  ["en", "Would removing the background make this photo look better?"],
  ["bg", "Ако смениш фона, ще изглежда ли по-добре?"],
];

test("a condition or a question about the effect edits nothing", () => {
  for (const message of [
    ...CONDITIONAL.map(([, message]) => message),
    "Would removing the chair improve the photo",
    "If you crop this photo it looks better",
    "Removing the background makes it better?",
    "Wouldn't it be nicer to change the background?",
    "Might it help to brighten the faces",
    "Could the photo look better when you remove the background?",
    "Махни фона и ще бъде ли по-красиво?",
    "Ако махнеш стола, снимката става по-хубава",
    "Ако сменим фона и добавим цветя",
    "Щеше да е по-добре, ако изрежеш снимката",
    "А ако смениш фона?",
    "Смени фона?",
  ]) assert.equal(isImageEditRequest(message), false, message);
});

test("clear orders and polite requests still edit", () => {
  for (const message of [
    "Can you remove the background?",
    "Could you please make it brighter?",
    "Would you remove the background?",
    "Можеш ли да смениш фона?",
    "Махни фона, може ли?",
    "Смени фона и махни стола",
    "Remove the background, but keep the faces unchanged",
    "Remove the background, but would it look better?",
    "If you can, remove the background",
    "Can you crop this photo if possible?",
    "Ако може, смени фона",
    "Make it look as if it is snowing, add snow",
    "Махни стола. Ще изглежда ли по-добре?",
    "Махни фона, но дали ще стане хубаво?",
  ]) assert.equal(isImageEditRequest(message), true, message);
});

for (const [language, message] of CONDITIONAL) {
  test(`member route: conditional „${message}“ only reads the photo`, async (t) => {
    const run = await memberChat(t, { message, language });
    assert.equal(run.imageCalls, 0);
    assert.deepEqual(run.imageUnits, []);
    assert.equal(run.done.tool, "vision");
    assert.equal(run.done.editedImage, undefined);
  });
}
