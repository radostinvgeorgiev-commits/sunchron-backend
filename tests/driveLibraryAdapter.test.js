import test from "node:test";
import assert from "node:assert/strict";
import {
  inferLibrarySection,
  adaptDriveFilesToLibrary,
} from "../src/services/driveLibraryAdapter.js";
import {
  adaptAvatarMemoriesToLibrary,
  selectRelevantBooks,
  buildLibraryContext,
} from "../src/services/libraryCatalogService.js";

const files = [
  {
    id: "drive-file-1",
    name: "Договор за наем на склад",
    mimeType: "application/vnd.google-apps.document",
    description: "Условия по наема на склада и срок на договора",
  },
  {
    id: "drive-file-2",
    name: "Рецепта за баничка",
    mimeType: "application/vnd.google-apps.document",
    description: "Домашна рецепта с сирене",
  },
];

test("inferLibrarySection връща текстов раздел", () => {
  assert.equal(typeof inferLibrarySection(files[0]), "string");
});

test("Drive файловете се адаптират със sourceType drive", () => {
  const books = adaptDriveFilesToLibrary(files);
  assert.ok(Array.isArray(books));
  assert.ok(books.length >= 1);
  for (const book of books) assert.equal(book.sourceType, "drive");
});

test("празен или невалиден вход връща []", () => {
  for (const input of [undefined, null, [], "невалиден", 42, {}]) {
    assert.deepEqual(adaptDriveFilesToLibrary(input), []);
  }
});

test("selectRelevantBooks намира правилния Drive документ", () => {
  const books = adaptDriveFilesToLibrary(files);
  const found = selectRelevantBooks(books, "Къде е договорът за наем?");
  assert.ok(found.length >= 1);
  assert.match(found[0].title, /наем/iu);
  assert.equal(found[0].sourceType, "drive");
});

test("buildLibraryContext съдържа (източник: drive)", () => {
  const context = buildLibraryContext(adaptDriveFilesToLibrary(files));
  assert.ok(context.includes("(източник: drive)"));
});

test("библиотеката обединява релевантни спомени и откъси от файлове", () => {
  const memories = [{ fact: "Договорът за наем се подновява през май." }];
  const passages = [
    { file: "Договор за наем.txt", text: "Наемът на склада е 500 лева месечно." },
    { file: "Готварска книга.txt", text: "Рецепта за домашна баница със сирене." },
  ];
  const books = [
    ...adaptAvatarMemoriesToLibrary(memories),
    ...adaptDriveFilesToLibrary(
      passages.map((p, i) => ({ id: `file-${i}`, name: p.file, text: p.text })),
      { sourceType: "files" },
    ),
  ];
  const context = buildLibraryContext(selectRelevantBooks(books, "договор за наем", { maxBooks: 4 }));

  assert.match(context, /^\[БИБЛИОТЕКА НА АВАТАРА\]/u);
  assert.match(context, /Лична памет \(източник: firestore\)/u);
  assert.match(context, /Договор за наем\.txt \(източник: files\)/u);
  assert.match(context, /Наемът на склада е 500 лева месечно/u);
  assert.doesNotMatch(context, /Готварска книга/u);
  assert.doesNotMatch(context, /file-0/u);
});
