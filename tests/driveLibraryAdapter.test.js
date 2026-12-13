import test from "node:test";
import assert from "node:assert/strict";
import {
  inferLibrarySection,
  adaptDriveFilesToLibrary,
} from "../src/services/driveLibraryAdapter.js";
import {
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
