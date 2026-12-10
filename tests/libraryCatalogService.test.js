import assert from "node:assert/strict";
import test from "node:test";

import {
  adaptAvatarMemoriesToLibrary,
  buildLibraryContext,
  selectRelevantBooks,
} from "../src/services/libraryCatalogService.js";

test("library catalog retrieves the relevant book without exposing its source reference", () => {
  assert.deepEqual(selectRelevantBooks(null, "проект"), []);
  const relevant = selectRelevantBooks(
    [
      {
        title: "Novarium проект",
        section: "project",
        sourceType: "firestore",
        keywords: ["цел"],
        summary: "",
        facts: ["Аватарът е работен диригент."],
        sourceRef: "/secret/internal/path",
      },
      {
        title: "Личен стил",
        section: "identity",
        sourceType: "firestore",
        keywords: ["стил"],
        summary: "",
        facts: ["Кратко и без преждевременни твърдения."],
      },
    ],
    "Каква е целта на проекта?",
    { maxBooks: 1 },
  );
  assert.equal(relevant.length, 1);
  assert.equal(relevant[0].title, "Novarium проект");
  const context = buildLibraryContext(relevant);
  assert.match(context, /\[БИБЛИОТЕКА НА АВАТАРА\]/u);
  assert.match(context, /Аватарът е работен диригент/u);
  assert.doesNotMatch(context, /secret\/internal\/path/u);
});

test("avatar library uses only the supplied visible profile memories", () => {
  const books = adaptAvatarMemoriesToLibrary([
    {
      fact: "Решихме целта на проекта да е работещият Аватар.",
      category: "project",
      scope: "project",
      status: "active",
      sourceRefs: [{ type: "conversation", id: "private-session-id" }],
    },
    {
      fact: "Старо решение, което вече е заменено.",
      category: "project",
      scope: "project",
      status: "superseded",
    },
  ]);
  const relevant = selectRelevantBooks(books, "целта на проекта", {
    maxBooks: 3,
  });
  assert.equal(relevant.length, 1);
  assert.equal(relevant[0].section, "project");
  const context = buildLibraryContext(relevant);
  assert.match(context, /работещият Аватар/u);
  assert.doesNotMatch(context, /private-session-id|Старо решение/u);
});
