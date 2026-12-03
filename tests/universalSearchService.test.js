import { test } from "node:test";
import assert from "node:assert/strict";
import { searchUserWorkspace } from "../src/services/universalSearchService.js";

const base = (overrides) => ({
  id: "1",
  ownerId: "user1",
  title: "",
  content: "",
  updatedAt: "2026-01-01T00:00:00Z",
  ...overrides,
});

test("търси на български и английски (вкл. memory fact поле)", () => {
  const sources = {
    memories: [
      base({ id: "m1", title: "Среща с екипа", content: "Обсъдихме проекта Novarium" }),
      base({ id: "m2", title: "Meeting notes", content: "Discussed the Novarium project" }),
      base({ id: "m3", fact: "Обичам български глас за Novarium" }),
    ],
    conversations: [],
    files: [],
    tasks: [],
  };

  const bg = searchUserWorkspace({ ownerId: "user1", query: "проект", sources });
  assert.ok(bg.some((r) => r.id === "m1"));

  const en = searchUserWorkspace({ ownerId: "user1", query: "Novarium", sources });
  assert.equal(en.length, 3);
});

test("ранжира заглавие пред текст", () => {
  const sources = {
    memories: [
      base({ id: "title-hit", title: "Важна задача", content: "обикновен текст" }),
      base({ id: "text-hit", title: "Бележка", content: "тук има важна задача за свършване" }),
    ],
  };

  const results = searchUserWorkspace({
    ownerId: "user1",
    query: "важна задача",
    sources,
  });

  assert.equal(results[0].id, "title-hit");
  assert.ok(results[0].score > results[1].score);
});

test("строга изолация по ownerId", () => {
  const sources = {
    memories: [
      base({ id: "mine", ownerId: "user1", title: "Моят спомен", content: "личен" }),
      base({ id: "other", ownerId: "user2", title: "Чужд спомен", content: "личен" }),
    ],
    tasks: [base({ id: "task-other", ownerId: "user2", title: "Чужда задача" })],
  };

  const results = searchUserWorkspace({
    ownerId: "user1",
    query: "спомен",
    sources,
  });

  assert.equal(results.length, 1);
  assert.equal(results[0].id, "mine");
});

test("празна заявка връща празен списък", () => {
  const sources = { memories: [base({ title: "Нещо" })] };
  assert.deepEqual(searchUserWorkspace({ ownerId: "user1", query: "   ", sources }), []);
  assert.deepEqual(searchUserWorkspace({ ownerId: "user1", query: "", sources }), []);
});

test("спазва лимита и максимума 50", () => {
  const memories = Array.from({ length: 60 }, (_, i) =>
    base({ id: `m${i}`, title: `Елемент ${i}`, content: "общ текст" }),
  );
  const sources = { memories };

  const limited = searchUserWorkspace({
    ownerId: "user1",
    query: "елемент",
    sources,
    limit: 10,
  });
  assert.equal(limited.length, 10);

  const maxed = searchUserWorkspace({
    ownerId: "user1",
    query: "елемент",
    sources,
    limit: 100,
  });
  assert.equal(maxed.length, 50);
});

test("връща правилни полета и snippet <= 160 символа", () => {
  const sources = {
    files: [
      base({
        id: "f1",
        title: "Договор.pdf",
        content:
          "Дълъг уводен текст преди ключовата дума, ".repeat(5) +
          "Този договор съдържа важни клаузи за NovariumAI проекта и трябва да се прегледа внимателно от екипа. " +
          "Още текст след това. ".repeat(5),
        updatedAt: "2026-03-01T00:00:00Z",
      }),
    ],
  };

  const [hit] = searchUserWorkspace({
    ownerId: "user1",
    query: "договор",
    sources,
  });

  assert.equal(hit.sourceType, "file");
  assert.equal(hit.id, "f1");
  assert.equal(hit.title, "Договор.pdf");
  assert.ok(hit.snippet.length <= 160);
  assert.ok(hit.score > 0);
  assert.equal(hit.updatedAt, "2026-03-01T00:00:00Z");
});
