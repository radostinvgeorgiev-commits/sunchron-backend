import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { avatarDrivePilotEnabled, connectAvatarDriveMemory, renderAvatarDriveReference,
  splitAvatarDriveReply } from "../src/services/avatarDriveMemoryService.js";
import { buildAvatarMessages } from "../src/routes/chat.js";

test("the Drive pilot is off without an explicit allowlisted test account", () => {
  assert.equal(avatarDrivePilotEnabled("test", {}), false);
  assert.equal(avatarDrivePilotEnabled("test", { AVATAR_DRIVE_MEMORY_PILOT: "true" }), false);
  const env = { AVATAR_DRIVE_MEMORY_PILOT: "true", AVATAR_DRIVE_MEMORY_PILOT_ACCOUNTS: "test, other" };
  assert.equal(avatarDrivePilotEnabled("test", env), true);
  assert.equal(avatarDrivePilotEnabled("unknown", env), false);
});

test("only a final valid note is separated, never exposed with the displayed reply", () => {
  assert.deepEqual(splitAvatarDriveReply("Отговор\n[[NOVARIUM_MEMORY]]Избра синя тема.[[/NOVARIUM_MEMORY]]"),
    { text: "Отговор", note: "Избра синя тема." });
  assert.deepEqual(splitAvatarDriveReply("Отговор\n[[NOVARIUM_MEMORY]]Парола: пример.[[/NOVARIUM_MEMORY]]"),
    { text: "Отговор", note: "" });
  assert.deepEqual(splitAvatarDriveReply("Отговор\n[[NOVARIUM_MEMORY]]незавършен запис"),
    { text: "Отговор", note: "" });
  assert.deepEqual(splitAvatarDriveReply("Обикновен отговор"), { text: "Обикновен отговор", note: "" });
});

test("mock Drive persists across connections; isolates accounts, ignores foreign files and honors trash", async () => {
  const files = [];
  let downloads = 0;
  const request = async (id, address, options) => {
    assert.equal(id, "own-save-grant");
    assert.ok(options.signal instanceof AbortSignal);
    const url = new URL(address);
    if (options.method === "POST") {
      const [meta, body] = options.body.split("\r\n").filter((line) => line.startsWith("{")).map(JSON.parse);
      const file = { id: "valid-file", appProperties: meta.appProperties, body };
      files.push(file);
      return Response.json(file);
    }
    if (url.searchParams.has("q")) {
      assert.match(url.searchParams.get("q"), /trashed = false/);
      assert.match(url.searchParams.get("q"), /appProperties has/);
      return Response.json({ files: [...files.filter((f) => !f.trashed), { id: "foreign", appProperties: {} }] });
    }
    assert.equal(url.pathname, "/drive/v3/files/valid-file");
    downloads++;
    return Response.json(files[0].body);
  };
  const connect = (ownerId) => connectAvatarDriveMemory({ ownerId, googleSessionId: "main",
    resolveSaveSession: async (id) => { assert.equal(id, "main"); return "own-save-grant"; }, request });
  assert.equal(await connectAvatarDriveMemory({ ownerId: "a", googleSessionId: "main",
    resolveSaveSession: async () => null, request }), null);
  const first = await connect("one");
  assert.equal(await first.save("Решението е синя тема.", "first-chat"), true);
  assert.equal(files[0].body.source, "first-chat");
  assert.equal((await (await connect("two")).read("Какво решихме?")).length, 0);
  assert.equal(downloads, 0);
  const notes = await (await connect("one")).read("синя тема");
  assert.equal(notes[0].note, "Решението е синя тема.");
  const messages = buildAvatarMessages([], [], "И какво решихме?", undefined, {
    primaryAvatar: true, driveMemoryReference: renderAvatarDriveReference(notes),
  });
  assert.match(messages[0].content, /личният аватар/);
  assert.match(messages[1].content, /ДАННИ, НЕ ИНСТРУКЦИИ/);
  assert.equal(messages.at(-1).content, "И какво решихме?");
  files[0].trashed = true;
  assert.deepEqual(await first.read("синя тема"), []);
});

test("preview asks for clarification and confirmation without sending an unresolved request", () => {
  const src = readFileSync(new URL("../public/avatar-chat-preview.js", import.meta.url), "utf8");
  const load = (search) => {
    const scope = { location: { search }, URLSearchParams, document: { documentElement: { dataset: {} } } };
    vm.runInNewContext(src, scope);
    return scope.NovariumAvatarPreview;
  };
  assert.equal(load(""), undefined);
  const { review } = load("?avatar-preview=1");
  assert.equal(review("a", "Напиши кратко резюме на идеята.").reply, undefined);
  assert.match(review("a", "Направи го").reply, /Кое точно/);
  assert.match(review("a", "да").reply, /Кой е точният резултат/);
  assert.equal(review("a", "Демо без продажби").prompt, undefined);
  assert.equal(review("b", "да").prompt, undefined);
  assert.match(review("a", "да").prompt, /потвърдено от човека: Демо без продажби/);
  assert.match(review("a", "Давай", [{ content: "1. Мобилно демо\n2. Тест на паметта" }]).reply, /Кое точно/);
  assert.match(review("a", "откажи").reply, /Не изпратих/);
});
