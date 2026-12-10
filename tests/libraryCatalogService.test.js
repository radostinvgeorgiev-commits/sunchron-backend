import assert from "node:assert/strict";
import test from "node:test";

import {
  adaptBookMemoryToLibrary,
  buildLibraryContext,
  selectRelevantBooks,
} from "../src/services/libraryCatalogService.js";

test("library catalog retrieves relevant Book Memory records", () => {
  const books = adaptBookMemoryToLibrary([
    {
      title: "Novarium проект",
      domain: "project",
      sourceRef: "/secret/internal/path",
      facts: [
        { kind: "rule", name: "Цел", text: "Аватарът е работен диригент." },
        { kind: "rule", name: "Проверка", text: "Всеки PR се проверява на живо." },
      ],
    },
    {
      title: "Личен стил",
      domain: "identity",
      facts: [
        { kind: "rule", name: "Стил", text: "Кратко и без преждевременни твърдения." },
      ],
    },
  ]);

  const relevant = selectRelevantBooks(books, "Каква е целта на проекта?", {
    maxBooks: 1,
  });
  assert.equal(relevant.length, 1);
  assert.equal(relevant[0].title, "Novarium проект");

  const context = buildLibraryContext(relevant);
  assert.match(context, /\[БИБЛИОТЕКА НА АВАТАРА\]/u);
  assert.match(context, /Аватарът е работен диригент/u);
  assert.doesNotMatch(context, /secret\/internal\/path/u);
});

test("library catalog ignores malformed Book Memory records", () => {
  assert.deepEqual(adaptBookMemoryToLibrary(null), []);
  assert.deepEqual(selectRelevantBooks(null, "проект"), []);
  assert.equal(buildLibraryContext(adaptBookMemoryToLibrary([{ facts: null }])), "");
});
