import assert from "node:assert/strict";
import test from "node:test";

import {
  createDailyQuizService,
  DAILY_QUIZ_COLLECTION,
  questionsForDay,
  sofiaDayKey,
} from "../src/services/dailyQuizService.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import {
  createRoutinesService,
  ROUTINES_COLLECTION,
} from "../src/services/routinesService.js";
import {
  createUserLibraryService,
  USER_LIBRARY_COLLECTION,
} from "../src/services/userLibraryService.js";

const NOW = Date.parse("2026-11-29T12:00:00Z");
const ME = "identity-platform:person-one";
const OTHER = "identity-platform:person-two";

// Every document left in a collection, whoever owns it. Each of these stores
// stamps `updatedAt` on every write.
async function everything(store, collection) {
  return store.query(collection, {
    filters: [{ field: "updatedAt", op: "GREATER_THAN_OR_EQUAL", value: 0 }],
    limit: 1000,
  });
}

test("library: read gives the whole library for the download, clear removes only this person's", async () => {
  const store = createLocalDocumentStore();
  const service = createUserLibraryService({ store, now: () => NOW });
  const mine = await service.save(ME, {
    assistants: [{ name: "Счетоводител", instruction: "Отговаряй точно." }],
    prompts: [{ name: "Оферта", template: "Напиши оферта за клиента." }],
  });
  const theirs = await service.save(OTHER, {
    assistants: [{ name: "Юрист", instruction: "Кратко и ясно." }],
  });

  // The download: every assistant and prompt the person saved.
  assert.deepEqual(await service.read(ME), mine);
  assert.equal(mine.assistants.length + mine.prompts.length, 2);

  assert.equal(await service.clear(ME), true);
  assert.deepEqual(await service.read(ME), { assistants: [], prompts: [] });
  assert.equal(await service.resolveAssistant(ME, `custom:${mine.assistants[0].id}`), null);
  // The other person's library is untouched.
  assert.deepEqual(await service.read(OTHER), theirs);
  const left = await everything(store, USER_LIBRARY_COLLECTION);
  assert.equal(left.length, 1);
  assert.deepEqual(left[0].data.assistants, theirs.assistants);

  // Clearing again (nothing left) is fine and touches nothing.
  assert.equal(await service.clear(ME), true);
  assert.equal((await everything(store, USER_LIBRARY_COLLECTION)).length, 1);
});

test("routines: list gives every routine for the download, clear removes only this person's", async () => {
  const store = createLocalDocumentStore();
  const service = createRoutinesService({ store, now: () => NOW });
  await service.create(ME, { title: "Сутрешен план", prompt: "Подготви 3 приоритета за днес" });
  const both = await service.create(ME, {
    title: "Преглед на задачите",
    prompt: "Прегледай работните ми приоритети",
    schedule: "weekdays",
    specialist: "business",
  });
  await service.toggle(ME, both[0].id, false);
  await service.run(ME, both[1].id);
  const theirs = await service.create(OTHER, { title: "Вечерно обобщение", prompt: "Обобщи деня ми" });

  // The download: every routine with all its fields, a switched-off one too.
  assert.deepEqual(await service.list(ME), [
    {
      id: both[0].id,
      title: "Сутрешен план",
      prompt: "Подготви 3 приоритета за днес",
      schedule: "daily",
      specialist: "",
      enabled: false,
      createdAt: NOW,
      lastRunAt: null,
    },
    {
      id: both[1].id,
      title: "Преглед на задачите",
      prompt: "Прегледай работните ми приоритети",
      schedule: "weekdays",
      specialist: "business",
      enabled: true,
      createdAt: NOW,
      lastRunAt: NOW,
    },
  ]);

  assert.equal(await service.clear(ME), true);
  assert.deepEqual(await service.list(ME), []);
  // The other person's routines are untouched.
  assert.deepEqual(await service.list(OTHER), theirs);
  const left = await everything(store, ROUTINES_COLLECTION);
  assert.equal(left.length, 1);
  assert.deepEqual(left[0].data.items, theirs);
});

test("daily quiz: exportAll gives the stars, streak and last day, clear removes only this person's", async () => {
  const store = createLocalDocumentStore();
  const service = createDailyQuizService({ store, now: () => NOW });
  const day = sofiaDayKey(NOW);
  const questions = questionsForDay(day);
  await service.submitToday(ME, Object.fromEntries(questions.map((q) => [q.id, q.correct])));
  await service.submitToday(OTHER, { [questions[0].id]: questions[0].correct });

  // A person who never played has nothing stored here.
  assert.equal(await service.exportAll("identity-platform:never-played"), null);
  // The download: the stored state, with the day last played.
  assert.deepEqual(await service.exportAll(ME), {
    totalQuizStars: 40,
    streakDays: 1,
    lastPlayedDay: day,
    updatedAt: NOW,
  });

  assert.equal(await service.clear(ME), true);
  assert.equal(await service.exportAll(ME), null);
  const today = await service.getToday(ME);
  assert.equal(today.totalQuizStars, 0);
  assert.equal(today.playedToday, false);
  // The other person's stars are untouched.
  const theirs = { totalQuizStars: 10, streakDays: 1, lastPlayedDay: day, updatedAt: NOW };
  assert.deepEqual(await service.exportAll(OTHER), theirs);
  const left = await everything(store, DAILY_QUIZ_COLLECTION);
  assert.equal(left.length, 1);
  assert.deepEqual(left[0].data, theirs);
});

test("clear needs a person and leaves the person's other stores alone", async () => {
  const store = createLocalDocumentStore();
  const library = createUserLibraryService({ store, now: () => NOW });
  const routines = createRoutinesService({ store, now: () => NOW });
  const quiz = createDailyQuizService({ store, now: () => NOW });
  await library.save(ME, { prompts: [{ name: "Писмо", template: "Напиши писмо." }] });
  await routines.create(ME, { title: "Сутрешен план", prompt: "Подготви 3 приоритета за днес" });
  await quiz.submitToday(ME, {});
  const collections = [USER_LIBRARY_COLLECTION, ROUTINES_COLLECTION, DAILY_QUIZ_COLLECTION];
  const counts = async () =>
    Promise.all(collections.map(async (collection) => (await everything(store, collection)).length));

  // No person, no delete: the same refusal as every other call.
  await assert.rejects(library.clear(""), { code: "LIBRARY_OWNER_REQUIRED", status: 401 });
  await assert.rejects(routines.clear(undefined), { code: "ROUTINES_AUTH_REQUIRED", status: 401 });
  await assert.rejects(quiz.clear("   "), { code: "QUIZ_AUTH_REQUIRED", status: 401 });
  await assert.rejects(quiz.exportAll(""), { code: "QUIZ_AUTH_REQUIRED", status: 401 });
  assert.deepEqual(await counts(), [1, 1, 1]);

  // The same person's id is a different document in each store, and each
  // clear removes only its own.
  await library.clear(ME);
  assert.deepEqual(await counts(), [0, 1, 1]);
  await routines.clear(ME);
  assert.deepEqual(await counts(), [0, 0, 1]);
  await quiz.clear(ME);
  assert.deepEqual(await counts(), [0, 0, 0]);
});
