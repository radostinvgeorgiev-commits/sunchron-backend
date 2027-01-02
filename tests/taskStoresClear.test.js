import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

import { createFirestoreTaskRunStore } from "../src/services/firestoreTaskRunStore.js";
import { createFirestoreTaskStore } from "../src/services/firestoreTaskStore.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import {
  clearTasks,
  createTaskDraft,
  exportTasks,
  listTasks,
  setFirestoreTaskStoreForTests,
} from "../src/services/taskManagementService.js";
import {
  clearTaskRuns,
  createTaskRun,
  exportTaskRuns,
  listTaskRuns,
  setFirestoreTaskRunStoreForTests,
} from "../src/services/taskRunService.js";

const TASKS = "synchron-tasks-v1";
const RUNS = "synchron-task-runs-v1";
const ME = "identity-platform:person-one";
const OTHER = "identity-platform:person-two";

// The real local store (it refuses a commit over 500 writes and returns at
// most 1000 documents a query), recording every query and commit, under the
// task and task-run stores the services use in production.
function recordingStores() {
  const store = createLocalDocumentStore();
  const queries = [];
  const commits = [];
  const documentStore = {
    ...store,
    query(collection, options) {
      queries.push({ collection, ...options });
      return store.query(collection, options);
    },
    commitOperations(operations) {
      commits.push([operations[0]?.collection, operations.length]);
      return store.commitOperations(operations);
    },
  };
  const tasks = createFirestoreTaskStore({ env: {}, documentStore });
  const runs = createFirestoreTaskRunStore({ env: {}, documentStore });
  setFirestoreTaskStoreForTests(tasks);
  setFirestoreTaskRunStoreForTests(runs);
  return { store, tasks, runs, queries, commits };
}

// Every document left in a collection, whoever owns it.
async function everything(store, collection) {
  return store.query(collection, {
    filters: [{ field: "title", op: "GREATER_THAN_OR_EQUAL", value: "" }],
    limit: 1000,
  });
}

async function addTasks(ownerId, count, label) {
  const ids = [];
  for (let index = 0; index < count; index += 1) {
    const task = await createTaskDraft({
      ownerId,
      title: `${label} ${index}`,
      note: `Бележка ${index}`,
    });
    ids.push(task.id);
  }
  return ids;
}

async function addRuns(ownerId, count, label) {
  const ids = [];
  for (let index = 0; index < count; index += 1) {
    const run = await createTaskRun({
      ownerId,
      sessionId: "session-1",
      title: `${label} ${index}`,
      steps: ["Прочети писмото", "Напиши отговор"],
    });
    ids.push(run.id);
  }
  return ids;
}

const titles = (count, label) =>
  Array.from({ length: count }, (_, index) => `${label} ${index}`).sort();

afterEach(() => {
  setFirestoreTaskStoreForTests(null);
  setFirestoreTaskRunStoreForTests(null);
});

test("clear removes every task and run of one person, page after page, and keeps the others", async () => {
  const { store, queries, commits } = recordingStores();
  const [myTask] = await addTasks(ME, 1201, "Моя задача");
  const [myRun] = await addRuns(ME, 1000, "Мой разговор");
  await addTasks(OTHER, 3, "Чужда задача");
  await addRuns(OTHER, 2, "Чужд разговор");
  // An old task with no owner belongs to no one here and stays.
  await store.set(TASKS, "task-without-owner", { title: "Без собственик" });
  const myTaskKey = (await store.get(TASKS, myTask)).data.ownerHash;
  const myRunKey = (await store.get(RUNS, myRun)).data.ownerHash;

  // The download holds every task and run, past one query page and past
  // the 100 that the lists show, without the owner key or the profile id.
  const myTasks = await exportTasks(ME);
  const myRuns = await exportTaskRuns(ME);
  assert.deepEqual(
    myTasks.map(({ title }) => title).sort(),
    titles(1201, "Моя задача"),
  );
  assert.ok(myTasks.every(({ notes }) => notes[0].text.startsWith("Бележка ")));
  assert.deepEqual(
    myRuns.map(({ title }) => title).sort(),
    titles(1000, "Мой разговор"),
  );
  assert.deepEqual(
    myRuns[0].steps.map(({ title }) => title),
    ["Прочети писмото", "Напиши отговор"],
  );
  assert.equal((await listTasks({ ownerId: ME, limit: 1000 })).length, 100);
  const downloaded = JSON.stringify([myTasks, myRuns]);
  assert.doesNotMatch(downloaded, /ownerHash/u);
  assert.equal(downloaded.includes(myTaskKey), false);
  assert.equal(downloaded.includes(ME), false);
  const otherTasks = await exportTasks(OTHER);
  const otherRuns = await exportTaskRuns(OTHER);
  assert.deepEqual(
    otherTasks.map(({ title }) => title).sort(),
    titles(3, "Чужда задача"),
  );
  assert.deepEqual(
    otherRuns.map(({ title }) => title).sort(),
    titles(2, "Чужд разговор"),
  );

  queries.length = 0;
  assert.equal(await clearTasks(ME), 1201);
  assert.equal(await clearTaskRuns(ME), 1000);
  // One commit a page; an exact page ends on an empty query, not on an
  // empty commit.
  assert.deepEqual(commits, [
    [TASKS, 500],
    [TASKS, 500],
    [TASKS, 201],
    [RUNS, 500],
    [RUNS, 500],
  ]);
  // Every query asked only for this person's key, exactly as it is stored.
  assert.deepEqual(
    queries.map(({ collection, filters }) => [collection, filters]),
    [
      ...Array(3).fill([TASKS, [{ field: "ownerHash", value: myTaskKey }]]),
      ...Array(3).fill([RUNS, [{ field: "ownerHash", value: myRunKey }]]),
      // The server records kept beside the runs, under the same key.
      [RUNS, [{ field: "serviceOwnerHash", value: myRunKey }]],
    ],
  );

  assert.deepEqual(await exportTasks(ME), []);
  assert.deepEqual(await exportTaskRuns(ME), []);
  assert.deepEqual(await listTasks({ ownerId: ME }), []);
  assert.deepEqual(await listTaskRuns({ ownerId: ME }), []);
  // The other person's tasks and runs, and the task with no owner, stay.
  assert.deepEqual(await exportTasks(OTHER), otherTasks);
  assert.deepEqual(await exportTaskRuns(OTHER), otherRuns);
  assert.equal((await everything(store, TASKS)).length, 4);
  assert.equal((await everything(store, RUNS)).length, 2);
  assert.ok(await store.get(TASKS, "task-without-owner"));

  commits.length = 0;
  assert.equal(await clearTasks(ME), 0);
  assert.equal(await clearTaskRuns(ME), 0);
  assert.deepEqual(commits, []);
});

test("clear and download need a profile and a full owner key, so they never reach anyone's tasks", async () => {
  const { store, tasks, runs, queries, commits } = recordingStores();
  await addTasks(OTHER, 1, "Чужда задача");
  await addRuns(OTHER, 1, "Чужд разговор");
  await store.set(TASKS, "task-without-owner", { title: "Без собственик" });

  for (const ownerId of ["", "   ", undefined]) {
    await assert.rejects(() => clearTasks(ownerId), {
      code: "TASK_FIELD_MISSING",
      status: 400,
    });
    await assert.rejects(() => exportTasks(ownerId), {
      code: "TASK_FIELD_MISSING",
    });
    await assert.rejects(() => clearTaskRuns(ownerId), {
      code: "TASK_RUN_FIELD_MISSING",
      status: 400,
    });
    await assert.rejects(() => exportTaskRuns(ownerId), {
      code: "TASK_RUN_FIELD_MISSING",
    });
  }
  // A missing key would match documents that have no owner field, so the
  // stores take only a full owner hash.
  for (const key of [undefined, null, "", "not-a-hash"]) {
    for (const call of [
      () => tasks.deleteByOwner(key),
      () => tasks.listAllByOwner(key),
      () => runs.deleteByOwner(key),
      () => runs.listAllByOwner(key),
    ]) {
      await assert.rejects(call, { code: "TASK_OWNER_INVALID", status: 400 });
    }
  }
  assert.deepEqual(queries, []);
  assert.deepEqual(commits, []);
  assert.equal((await everything(store, TASKS)).length, 2);
  assert.equal((await everything(store, RUNS)).length, 1);
});

test("in local development the same calls work over the in-process store", async () => {
  const env = { PERSISTENCE_BACKEND: "local" };
  await createTaskDraft({ ownerId: ME, title: "Местна задача" }, { env });
  await createTaskDraft(
    { ownerId: OTHER, title: "Чужда местна задача" },
    { env },
  );
  assert.deepEqual(
    (await exportTasks(ME, { env })).map(({ title }) => title),
    ["Местна задача"],
  );
  assert.equal(await clearTasks(ME, { env }), 1);
  assert.deepEqual(await exportTasks(ME, { env }), []);
  assert.equal((await exportTasks(OTHER, { env })).length, 1);

  // Runs are kept only in Firestore, so there are none here, and account
  // deletion and the download still go through.
  await assert.rejects(
    () => createTaskRun({ ownerId: ME, title: "Местен разговор" }, { env }),
    { code: "TASK_RUN_STORAGE_UNAVAILABLE" },
  );
  assert.equal(await clearTaskRuns(ME, { env }), 0);
  assert.deepEqual(await exportTaskRuns(ME, { env }), []);
});
