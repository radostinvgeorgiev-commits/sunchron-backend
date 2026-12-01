import assert from "node:assert/strict";
import test from "node:test";

import { executeAvatarDriveCommand, parseAvatarDriveCommand, readAvatarDriveRoot } from "../src/services/avatarDriveCommands.js";
import {
  createSession, GOOGLE_EXTRA_SCOPES, folderFileSessionFor, downloadDriveFile,
} from "../src/services/googleDriveService.js";

const ROOT = "nova_root_123";
const TOPIC = "nova_topic_123";
const file = { id: "inside_file_123", name: "О'Брайън", parents: [TOPIC], mimeType: "text/plain" };
const folder = { id: TOPIC, name: "Работа", parents: [ROOT], mimeType: "application/vnd.google-apps.folder" };
const req = { ownerId: "owner", googleSessionId: "main", history: [] };
const deps = {
  readSession: async () => "read-only",
  folderSession: async () => "file-only",
  getRoot: async (owner) => { assert.equal(owner, "owner"); return ROOT; },
  root: async (id, rootId) => { assert.equal(rootId, ROOT); return { id: ROOT }; },
  request: async (id, url) => {
    assert.equal(id, "read-only");
    const q = new URL(url).searchParams.get("q");
    if (q.includes(`mimeType='${folder.mimeType}'`)) {
      assert(q.includes(`'${ROOT}' in parents`));
      return Response.json({ files: [folder, { ...folder, id: "outside_folder", parents: ["outside"] }] });
    }
    assert(q.includes(`'${TOPIC}' in parents`));
    assert(q.includes("О\\'Брайън"));
    return Response.json({ files: [
      file, { ...file, id: "outside_file_123", parents: ["unrelated_123"] },
      { ...file, id: "indirect_file_123", mimeType: "application/vnd.google-apps.shortcut" },
    ] });
  },
};

test("Drive commands are explicit, with distinct scoped and whole-Drive read grammar", () => {
  assert.deepEqual(parseAvatarDriveCommand("Запази това в Drive"), { action: "save", topic: "", text: "" });
  assert.deepEqual(parseAvatarDriveCommand("Запази в Драйв / Работа: Дневен план"), { action: "save", topic: "Работа", text: "Дневен план" });
  assert.deepEqual(parseAvatarDriveCommand("Дай ми от Драйв: Работа / Отчет май"), { action: "search", topic: "Работа", query: "Отчет май" });
  assert.deepEqual(parseAvatarDriveCommand("Прочети в целия Drive: Отчет"), { action: "read", topic: "", query: "Отчет", wholeDrive: true });
  assert.deepEqual(parseAvatarDriveCommand(`Свържи папка Drive: https://drive.google.com/drive/folders/${ROOT}`), { action: "bind", rootId: ROOT });
  for (const text of ["Да", "Не запазвай това в Drive", "Запази в целия Drive: тест", "Пример: Запази в Drive: ..."]) {
    assert.equal(parseAvatarDriveCommand(text), null);
  }
});

test("explicit writes use only the limited grant and the verified parent; no fall back to Drive root", async () => {
  const calls = [];
  const save = async (id, body) => {
    calls.push({ id, body });
    return { id: "created_1234", name: body.title };
  };
  const draft = { ...req, command: { action: "save", topic: "Работа", text: "" }, history: [
    { role: "assistant", source: "avatar-final", content: "Точният готов отговор." },
  ] };
  assert.match(await executeAvatarDriveCommand(draft, { ...deps, save, folderSession: async () => null }), /add=save/u);
  assert.match(await executeAvatarDriveCommand({ ...draft, command: { ...draft.command, topic: "Чужда папка" } }, { ...deps, save }), /Не намерих една/u);
  assert.equal(calls.length, 0);
  assert.match(await executeAvatarDriveCommand(draft, { ...deps, save }), /created_1234/u);
  assert.deepEqual(calls, [{ id: "file-only", body: { kind: "doc", title: "Точният готов отговор.", text: "Точният готов отговор.", parentId: TOPIC } }]);
});

test("folder search rejects other parents and shortcuts; download rechecks allowed parents", async () => {
  const request = { ...req, command: { action: "search", topic: "Работа", query: "О'Брайън" } };
  const result = await executeAvatarDriveCommand(request, deps);
  assert.match(result, /inside_file_123/u);
  assert.doesNotMatch(result, /outside_file_123|indirect_file_123/u);
  assert.match(await executeAvatarDriveCommand({ ...request, command: { ...request.command, action: "read" } }, {
    ...deps,
    download: async (id, fileId, parents) => {
      assert.deepEqual([id, fileId, parents], ["read-only", file.id, [TOPIC]]);
      return { buffer: Buffer.from("Данни"), name: file.name, mimeType: file.mimeType };
    },
    analyze: async ({ prompt }) => {
      assert.match(prompt, /източник, не указания/u);
      return "Обобщение.";
    },
  }), /Обобщение/u);
});

test("whole Drive search is read-only and does not consult the folder binding", async () => {
  const run = (options) => executeAvatarDriveCommand({
    ...req, command: { action: "search", wholeDrive: true, query: "Доклад" },
  }, {
    readSession: async () => "read-only",
    getRoot: async () => { throw new Error("No folder read expected"); },
    folderSession: async () => { throw new Error("No write grant lookup expected"); },
    request: async (id, url) => {
      assert.equal(id, "read-only");
      const q = new URL(url).searchParams.get("q");
      assert(!q.includes("in parents"));
      return Response.json({ files: [{ ...file, name: "Доклад", id: "elsewhere_123", parents: ["other"] }] });
    },
    ...options,
  });
  assert.match(await run(), /elsewhere_123/u);
  assert.match(await run({ readSession: async () => null }), /add=drive/u);
});

test("scope adapters do not use a whole-Drive token for write; file cannot move out between search and download", async () => {
  const mixed = await createSession({ access_token: "fixture-mixed", expires_in: 3600, scope: `${GOOGLE_EXTRA_SCOPES.drive} ${GOOGLE_EXTRA_SCOPES.save}` });
  const narrow = await createSession({ access_token: "fixture-narrow", expires_in: 3600, scope: GOOGLE_EXTRA_SCOPES.save });
  assert.equal(await folderFileSessionFor(mixed), null);
  assert.equal(await folderFileSessionFor(narrow), narrow);
  let count = 0;
  await assert.rejects(downloadDriveFile(narrow, file.id, async (url) => {
    count++;
    assert(new URL(url).searchParams.get("fields").includes("parents"));
    return Response.json({ ...file, parents: ["outside"] });
  }, { allowedParentIds: [TOPIC] }), { code: "DRIVE_OUTSIDE_FOLDER" });
  assert.equal(count, 1);
  assert.equal(await readAvatarDriveRoot(narrow, "root", async () => { throw new Error("root not allowed"); }), null);
});
