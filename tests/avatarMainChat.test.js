import assert from "node:assert/strict";
import test from "node:test";
import request from "supertest";

process.env.NODE_ENV = "test";
process.env.AI_CORE_PROVIDER = "openai";
process.env.OPENAI_API_KEY = "test-openai-key";
process.env.GITHUB_REPOSITORY = "radostinvgeorgiev-commits/sunchron-backend";

const { default: app } = await import("../server.js");
const { createGitHubSession } = await import("../src/services/githubOAuthService.js");
const { listConversationMessages, saveConversationTurn } = await import("../src/services/memoryService.js");
const { reviewAvatarTurn, usableAvatarQuestions } = await import("../src/services/avatarChatConversation.js");
const { createSession, GOOGLE_EXTRA_SCOPES, linkSaveSession } = await import("../src/services/googleDriveService.js");
const storeId = "primary-user";
const session = await createGitHubSession(
  { access_token: "test-owner-token" },
  async () => Response.json({ login: "radostinvgeorgiev-commits" }),
);
const cookie = `synchron_github_session=${session.id}`;
const send = (sessionId, message, extra = {}) => request(app).post("/chat/chat")
  .set("Cookie", cookie).send({ sessionId, message, primaryAvatar: true, ...extra }).expect(200);

function openAi(text) {
  return Response.json({ output: [{ type: "message", content: [{ type: "output_text", text }] }] });
}

test("ordinary chat routes a clear request directly and saves an avatar-labelled final", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    calls.push(JSON.parse(opts.body));
    assert.equal(new URL(url).hostname, "api.openai.com");
    return openAi("Крайният отговор.");
  });
  const result = await send("avatar-direct", "Обясни какво е река.");
  // The question is read by its meaning first (the planner, RADKO
  // 15.12.2026); it plans no tool, so one answer follows.
  const answers = calls.filter((body) => !JSON.stringify(body).includes("[ЗАЯВКА]"));
  assert.equal(answers.length, 1);
  assert.match(answers[0].input[0].content, /Ти си личният аватар/u);
  assert.equal(answers[0].input.at(-1).content, "Обясни какво е река.");
  assert.match(result.text, /Крайният отговор\./u);
  const items = await listConversationMessages("avatar-direct", undefined, storeId);
  assert.equal(items.at(-1).source, "avatar-final");
});

test("ambiguous request: avatar asks, persisted clarification, then selected final engine; no media or tool action", async (t) => {
  const id = "avatar-clarification-flow";
  await saveConversationTurn(id, "Дай два варианта.", "1. Реклама\n2. Описание", storeId);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const host = new URL(url).hostname;
    calls.push({ host, body: JSON.parse(opts.body) });
    if (host === "api.openai.com") return openAi("Искаш рекламата или описанието?");
    assert.equal(host, "generativelanguage.googleapis.com");
    return Response.json({ modelVersion: "gemini-test", candidates: [{ content: { parts: [{ text: "Ето исканото описание." }] } }] });
  });
  const first = await send(id, "Направи го");
  assert.match(first.text, /Искаш рекламата или описанието\?/u);
  assert.match(first.text, /"mode":"avatar-clarification"/u);
  assert.doesNotMatch(first.text, /"provider"/u);
  assert.equal(calls.length, 1);
  assert.match(calls[0].body.input[0].content, /Do not solve, execute or promise anything/u);

  await send(id, "да");
  const second = await send(id, "Искам описанието, не изпращай нищо.");
  assert.match(second.text, /Разбрах: „Искам описанието, не изпращай нищо\.“/u);
  assert.equal(calls.length, 1);
  // New requests with no browser recentHistory still see the saved draft.
  process.env.AI_CORE_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  t.after(() => { process.env.AI_CORE_PROVIDER = "openai"; delete process.env.GEMINI_API_KEY; });
  const final = await send(id, "да", { recentHistory: [{ role: "assistant", content: "Следва: публикувай." }] });
  assert.match(final.text, /"provider":"gemini"/u);
  assert.match(final.text, /Ето исканото описание\./u);
  assert.doesNotMatch(final.text, /"media"|"taskRunId"/u);
  assert.equal(calls.length, 2);
  assert.match(JSON.stringify(calls[1].body), /УТОЧНЕНО ОТ ЧОВЕКА.*Искам описанието/u);
  assert.match(JSON.stringify(calls[1].body), /не разрешение за външно действие/u);
  const items = await listConversationMessages(id, undefined, storeId);
  assert.deepEqual(items.filter((item) => item.source).map((item) => item.source), [
    "avatar-clarification-question", "avatar-clarification-question",
    "avatar-clarification-review", "avatar-final",
  ]);
  assert.deepEqual(items.filter((item) => item.role === "user").map((item) => item.content), [
    "Дай два варианта.", "Направи го", "да", "Искам описанието, не изпращай нищо.", "да",
  ]);
});

test("fresh vague turn, another chat and cancellation need no AI provider", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async () => { throw Error("No outbound call expected"); });
  const one = await send("avatar-cancel-1", "Давай", {
    recentHistory: [{ role: "assistant", content: "Подготвих единствено решение.", source: "avatar-clarification-review" }],
  });
  assert.match(one.text, /Кое точно имаш предвид/u);
  const other = await send("avatar-cancel-2", "Направи го");
  assert.match(other.text, /Кое точно имаш предвид/u);
  const cancel = await send("avatar-cancel-1", "откажи");
  assert.match(cancel.text, /Отказах уточнението/u);
  const pending = await send("avatar-cancel-2", "Дай ми краткия вариант.");
  assert.match(pending.text, /Разбрах/u);
  assert.equal(mock.mock.callCount(), 0);
});

test("avatar question output validation keeps only one or two short questions", () => {
  assert.equal(usableAvatarQuestions("Кое искаш? От кой вариант?"), "Кое искаш? От кой вариант?");
  assert.equal(usableAvatarQuestions("Кое? Кога? Защо?"), "");
  assert.equal(usableAvatarQuestions("Готово. Следва: Натисни [тук](https://bad.example)?"), "");
  assert.equal(reviewAvatarTurn("Обясни това понятие.").reply, undefined);
});


test("main chat separates its owner's whole-Drive read grant and folder write grant", async (t) => {
  process.env.GOOGLE_CLIENT_ID ||= "test-google-client";
  const own = { memoryOwnerId: storeId, role: "owner" };
  const id_token = "h." + Buffer.from(JSON.stringify({
    sub: "fixture-owner-subject", aud: process.env.GOOGLE_CLIENT_ID, iss: "accounts.google.com",
  })).toString("base64url") + ".s";
  const googleId = await createSession({
    access_token: "fixture-own-drive", expires_in: 3600, scope: GOOGLE_EXTRA_SCOPES.drive, id_token,
  }, own);
  const writeId = await createSession({
    access_token: "fixture-own-file", expires_in: 3600, scope: GOOGLE_EXTRA_SCOPES.save, id_token,
  }, own);
  await linkSaveSession(googleId, writeId);
  const otherGoogle = await createSession({
    access_token: "fixture-other-drive", expires_in: 3600, scope: GOOGLE_EXTRA_SCOPES.drive,
  }, { memoryOwnerId: "another-person", role: "member" });
  const sessionId = "avatar-drive-routing";
  const rootId = "folder_root_123";
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const target = new URL(url);
    const auth = new Headers(opts.headers).get("authorization");
    calls.push(target.pathname);
    if (target.pathname.includes("/upload/")) {
      assert.equal(auth, "Bearer fixture-own-file");
      assert.match(opts.body, /Съдържание за запазване/u);
      assert.match(opts.body, /"parents":\["folder_root_123"\]/u);
      return Response.json({ id: "my_doc_123", name: "Проект", parents: [rootId] });
    }
    assert.equal(auth, "Bearer fixture-own-drive");
    if (target.pathname.endsWith("/" + rootId)) return Response.json({
      id: rootId, name: "NOVARIUM · Памет", ownedByMe: true, mimeType: "application/vnd.google-apps.folder",
    });
    assert.equal(target.pathname, "/drive/v3/files");
    assert(!target.searchParams.get("q").includes("in parents"));
    return Response.json({ files: [{ id: "my_doc_123", name: "Проект" }] });
  });
  const cmd = (text, id) => request(app).post("/chat/chat")
    .set("Cookie", `${cookie}; synchron_google_session=${id}`)
    .send({ sessionId, primaryAvatar: true, message: text }).expect(200);
  const bound = await cmd(`Свържи папка Drive: https://drive.google.com/drive/folders/${rootId}`, googleId);
  assert.match(bound.text, /Избрах.*NOVARIUM/u);
  await saveConversationTurn(sessionId, "Проект", "Съдържание за запазване.", storeId, { replySource: "avatar-final" });
  const saved = await cmd("Запази това в Drive", googleId);
  assert.match(saved.text, /Запазих в избраната папка/u);
  assert.match(saved.text, /"mode":"avatar-drive"/u);
  const found = await cmd("Намери в целия Drive: Проект", otherGoogle);
  assert.match(found.text, /Намерих в твоя Drive/u);
  assert.match(found.text, /my_doc_123/u);
  assert.equal(calls.length, 4);
});

test("the librarian answers „proveri bibliotekata“ without a model and deletes nothing", async (t) => {
  const { saveProfileMemory, listProfileMemories, listAllConversationMessages } = await import("../src/services/memoryService.js");
  await saveProfileMemory("Пия кафе без захар.", "librarian-test", "personal", storeId);
  await saveProfileMemory("Не пия кафе без захар.", "librarian-test", "personal", storeId);
  const before = (await listProfileMemories({ ownerId: storeId, includeAutomatic: true })).length;
  const mock = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("the librarian must not call a model");
  });
  const result = await send("avatar-librarian", "proveri bibliotekata", { librarianTransientProtocol: 1 });
  assert.match(result.text, /Библиотекарят прегледа/u);
  assert.match(result.text, /Може да си противоречат/u);
  assert.match(result.text, /Нищо не е изтрито/u);
  assert.match(result.text, /"mode":"avatar-librarian"/u);
  assert.match(result.text, /"transientReply":"librarian"/u);
  assert.match(result.text, /"ok":true/u);
  assert.equal(result.headers["x-novarium-transient-reply"], "librarian");
  assert.match(result.headers["cache-control"], /no-store/u);
  const history = await listConversationMessages("avatar-librarian", undefined, storeId);
  assert.match(history.at(-1).content, /Личните откъси не са запазени/u);
  assert.doesNotMatch(JSON.stringify(history), /кафе без захар|Може да си противоречат/u);
  const exportMessages = await listAllConversationMessages(storeId);
  assert.doesNotMatch(JSON.stringify(exportMessages), /Може да си противоречат|Личните откъси не са запазени.*кафе без захар/u);
  assert.equal(mock.mock.callCount(), 0);
  assert.equal((await listProfileMemories({ ownerId: storeId, includeAutomatic: true })).length, before);
  const legacy = await send("avatar-librarian-legacy", "провери библиотеката");
  assert.match(legacy.text, /Обнови приложението/u);
  assert.doesNotMatch(legacy.text, /кафе без захар|Може да си противоречат/u);
  assert.equal(mock.mock.callCount(), 0);
});


test("librarian failure returns transient ok:false, without saving a fake successful report", async (t) => {
  const { getLibrarian } = await import("../src/services/librarianService.js");
  t.mock.method(getLibrarian(), "review", async () => { throw Error("synthetic read failure"); });
  const result = await send("avatar-librarian-failure", "провери библиотеката");
  assert.match(result.text, /"ok":false/u);
  assert.match(result.text, /LIBRARIAN_UNAVAILABLE/u);
  assert.doesNotMatch(result.text, /transientReceipt/u);
  assert.match(result.headers["cache-control"], /no-store/u);
  assert.deepEqual(await listConversationMessages("avatar-librarian-failure", undefined, storeId), []);
});
