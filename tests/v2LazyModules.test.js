import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("app-v2.js lazy-loads day, people and more", async () => {
  const src = await readFile("public/app-v2.js", "utf8");
  assert.match(src, /day:\s*\(\)\s*=>\s*import/);
  assert.match(src, /people:\s*\(\)\s*=>\s*import/);
  assert.match(src, /more:\s*\(\)\s*=>\s*import/);
  assert.doesNotMatch(src, /innerHTML/);
});

test("day.mjs combines tasks, reminders, routines and plan", async () => {
  const src = await readFile("public/v2/day.mjs", "utf8");
  assert.match(src, /\/api\/tasks/);
  assert.match(src, /\/api\/reminders/);
  assert.match(src, /\/api\/routines/);
  assert.match(src, /\/api\/daily-plan/);
  assert.doesNotMatch(src, /innerHTML/);
});

test("people.mjs imports messages and calls modules", async () => {
  const src = await readFile("public/v2/people.mjs", "utf8");
  assert.match(src, /\/modules\/messages\.js/);
  assert.match(src, /\/modules\/calls\.js/);
});

test("more.mjs references feed and channels", async () => {
  const src = await readFile("public/v2/more.mjs", "utf8");
  assert.match(src, /feed/);
  assert.match(src, /channels/);
});
