import test from "node:test";
import assert from "node:assert/strict";
import {
  selectRelevantBooks,
  buildLibraryContext,
} from "../src/services/libraryCatalogService.js";

const books = [
  {
    id: "fin-1",
    title: "Основи на счетоводството",
    section: "finance",
    keywords: ["счетоводство", "баланс"],
  },
  {
    id: "fin-2",
    title: "Корпоративни финанси",
    section: "finance",
    keywords: ["финанси", "бюджет"],
  },
  {
    id: "tech-1",
    title: "Софтуерна архитектура",
    section: "engineering",
    keywords: ["софтуер", "архитектура"],
  },
  {
    id: "tech-2",
    title: "Облачни системи",
    section: "engineering",
    keywords: ["софтуер", "инфраструктура"],
  },
];

test("единичен въпрос връща правилната книга", () => {
  const result = selectRelevantBooks("Как се чете баланс в счетоводство?", books);
  assert.ok(Array.isArray(result));
  assert.ok(result.length >= 1);
  assert.equal(result[0].id, "fin-1");
});

test("комплексен въпрос от два раздела връща най-много 3 книги", () => {
  const result = selectRelevantBooks(
    "Как да планирам бюджет и финанси за софтуер и архитектура на инфраструктура?",
    books,
  );
  assert.ok(Array.isArray(result));
  assert.ok(result.length >= 1);
  assert.ok(result.length <= 3, `получени ${result.length} книги`);
});

test("празен списък връща празен масив", () => {
  assert.deepEqual(selectRelevantBooks("Въпрос за финанси", []), []);
});

test("buildLibraryContext започва с [БИБЛИОТЕКА НА АВАТАРА]", () => {
  const context = buildLibraryContext([books[0]]);
  assert.equal(typeof context, "string");
  assert.ok(context.startsWith("[БИБЛИОТЕКА НА АВАТАРА]"));
});
