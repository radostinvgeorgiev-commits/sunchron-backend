import test from "node:test";
import assert from "node:assert/strict";
import { selectRelevantBooks } from "../src/services/libraryCatalogService.js";
import { adaptDriveFilesToLibrary } from "../src/services/driveLibraryAdapter.js";
import { latinToCyrillic } from "../src/services/plainIntentService.js";

const books = [
  { id: "car", title: "Колата", keywords: ["кола", "сервиз"], facts: ["Колата е на сервиз до петък."] },
  { id: "rent", title: "Договор за наем", keywords: ["договор", "наем"], facts: ["Наемът е 600 лева."] },
];

test("въпрос на латиница намира книга на кирилица", () => {
  assert.deepEqual(selectRelevantBooks(books, "kyde e kolata").map((b) => b.id), ["car"]);
  assert.deepEqual(selectRelevantBooks(books, "KAKWO PISHE W DOGOWORA ZA NAEMA").map((b) => b.id), ["rent"]);
});

test("кирилицата работи както преди", () => {
  assert.deepEqual(selectRelevantBooks(books, "Колко е наемът?").map((b) => b.id), ["rent"]);
  assert.deepEqual(selectRelevantBooks(books, "времето утре"), []);
});

test("файл, намерен по смисъл, не отпада без общи думи", () => {
  const files = adaptDriveFilesToLibrary(
    [{ id: "file-0", name: "бележки.txt", text: "Срещата с лекаря е в сряда сутринта.", relevance: 0.71 }],
    { sourceType: "files" },
  );
  assert.equal(files[0].relevance, 0.71);
  const found = selectRelevantBooks([...books, ...files], "кога ми е часът при доктора", { maxBooks: 4 });
  assert.deepEqual(found.map((b) => b.id), ["files:file-0"]);
});

test("книга с общи думи стои пред файл само по смисъл", () => {
  const files = adaptDriveFilesToLibrary([{ id: "x", name: "a.txt", text: "Нещо друго напълно.", relevance: 0.9 }], {
    sourceType: "files",
  });
  const found = selectRelevantBooks([...files, ...books], "договор за наем", { maxBooks: 4 });
  assert.equal(found[0].id, "rent");
});

test("лоша оценка не дава предимство", () => {
  const files = adaptDriveFilesToLibrary(
    [
      { id: "a", name: "a.txt", text: "Нещо.", relevance: -1 },
      { id: "b", name: "b.txt", text: "Нещо.", relevance: "много" },
    ],
    { sourceType: "files" },
  );
  assert.equal("relevance" in files[0], false);
  assert.equal("relevance" in files[1], false);
  assert.deepEqual(selectRelevantBooks(files, "времето утре"), []);
});

test("преводът от латиница е същият като преди", () => {
  assert.equal(latinToCyrillic("poshtata"), "пощата");
  assert.equal(latinToCyrillic("meyl"), "мейл");
});
