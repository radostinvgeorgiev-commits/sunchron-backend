import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

import {
  cancelTaskRun,
  createTaskRun,
  getTaskRun,
  listTaskRuns,
  pauseTaskRun,
  recordTaskRunCheckpoint,
  resumeTaskRun,
  setFirestoreTaskRunStoreForTests,
} from "../src/services/taskRunService.js";
import {
  listMemorySuggestions,
  setMemorySuggestionStoreForTests,
} from "../src/services/memorySuggestionService.js";

const env = {
  PERSISTENCE_BACKEND: "firestore",
  GOOGLE_CLOUD_PROJECT: "handy-boulevard-479120-q9",
  FIRESTORE_DATABASE_ID: "(default)",
};

function fakeStore() {
  const documents = new Map();
  return {
    documents,
    async get(id) {
      const data = documents.get(id);
      return data ? { id, data: structuredClone(data) } : null;
    },
    async set(id, data) {
      documents.set(id, structuredClone(data));
    },
    async listByOwner(ownerHash) {
      return [...documents.entries()]
        .filter(([, data]) => data.ownerHash === ownerHash)
        .map(([id, data]) => ({ id, data: structuredClone(data) }));
    },
  };
}

function fakeMemoryStore() {
  const rows = new Map();
  return {
    async queryEqual(collection, field, value) {
      return [...rows.entries()]
        .filter(
          ([key, data]) =>
            key.startsWith(`${collection}/`) && data[field] === value,
        )
        .map(([key, data]) => ({
          id: key.split("/").pop(),
          data: structuredClone(data),
        }));
    },
    async get(collection, id) {
      const data = rows.get(`${collection}/${id}`);
      return data ? { id, data: structuredClone(data) } : null;
    },
    async set(collection, id, data) {
      rows.set(`${collection}/${id}`, structuredClone(data));
    },
    async delete(collection, id) {
      rows.delete(`${collection}/${id}`);
    },
  };
}

afterEach(() => {
  setFirestoreTaskRunStoreForTests(null);
  setMemorySuggestionStoreForTests(null);
});

test("task runs persist checkpoints without exposing the owner", async () => {
  const store = fakeStore();
  setFirestoreTaskRunStoreForTests(store);
  const run = await createTaskRun(
    {
      ownerId: "owner-secret",
      sessionId: "session-1",
      title: "Провери production",
      steps: ["Планирай", "Провери", "Докладвай"],
    },
    { env, createId: () => "run-1", now: () => "2026-08-21T10:00:00.000Z" },
  );

  assert.equal(run.status, "queued");
  assert.equal(run.steps.length, 3);
  assert.equal(run.checkpoints.length, 1);
  const stored = store.documents.get(run.id);
  assert.equal(stored.ownerHash.length, 64);
  assert.equal(JSON.stringify(stored).includes("owner-secret"), false);
});

test("task runs support pause, resume and completion from the last checkpoint", async () => {
  const store = fakeStore();
  setFirestoreTaskRunStoreForTests(store);
  const options = { env, now: () => "2026-08-21T10:00:00.000Z" };
  const created = await createTaskRun(
    {
      ownerId: "owner-1",
      sessionId: "session-1",
      title: "Последователна задача",
      steps: ["Първа", "Втора"],
    },
    options,
  );
  const planning = await recordTaskRunCheckpoint(
    {
      ownerId: "owner-1",
      runId: created.id,
      status: "planning",
      message: "Избирам следващата стъпка.",
      stepIndex: 0,
    },
    options,
  );
  assert.equal(planning.status, "planning");

  const paused = await pauseTaskRun(
    {
      ownerId: "owner-1",
      runId: created.id,
      reason: "Потребителят зададе въпрос.",
    },
    options,
  );
  assert.equal(paused.status, "paused");
  assert.equal(paused.pausedReason, "Потребителят зададе въпрос.");

  const resumed = await resumeTaskRun(
    { ownerId: "owner-1", runId: created.id },
    options,
  );
  assert.equal(resumed.status, "running");
  assert.equal(resumed.currentStep, 0);

  const completed = await recordTaskRunCheckpoint(
    {
      ownerId: "owner-1",
      runId: created.id,
      status: "completed",
      stepIndex: 1,
      message: "Всички стъпки са проверени.",
    },
    options,
  );
  assert.equal(completed.status, "completed");
  assert.ok(completed.steps.every((step) => step.status === "completed"));
  assert.equal(completed.pausedReason, null);
});

test("partial task runs remain resumable after a mixed execution", async () => {
  const store = fakeStore();
  setFirestoreTaskRunStoreForTests(store);
  const options = { env, now: () => "2026-08-21T10:00:00.000Z" };
  const created = await createTaskRun(
    {
      ownerId: "owner-partial",
      title: "Смесена задача",
      steps: ["Първа", "Втора"],
    },
    options,
  );
  await recordTaskRunCheckpoint(
    {
      ownerId: "owner-partial",
      runId: created.id,
      status: "planning",
      stepIndex: 0,
      message: "Планът е готов.",
    },
    options,
  );
  await recordTaskRunCheckpoint(
    {
      ownerId: "owner-partial",
      runId: created.id,
      status: "running",
      stepIndex: 0,
      message: "Започвам изпълнението.",
    },
    options,
  );
  await recordTaskRunCheckpoint(
    {
      ownerId: "owner-partial",
      runId: created.id,
      status: "partial",
      stepIndex: 1,
      message: "Първата стъпка е готова, втората изисква повторение.",
    },
    options,
  );
  const resumed = await resumeTaskRun(
    { ownerId: "owner-partial", runId: created.id },
    options,
  );
  assert.equal(resumed.status, "running");
  assert.equal(resumed.currentStep, 1);
});

test("waiting confirmations keep only bounded display metadata", async () => {
  const store = fakeStore();
  setFirestoreTaskRunStoreForTests(store);
  const options = { env, now: () => "2026-08-21T10:00:00.000Z" };
  const created = await createTaskRun(
    { ownerId: "owner-confirm", title: "Потвърждение", steps: ["Провери"] },
    options,
  );
  await recordTaskRunCheckpoint(
    {
      ownerId: "owner-confirm",
      runId: created.id,
      status: "planning",
      message: "Планът е готов.",
    },
    options,
  );
  await recordTaskRunCheckpoint(
    {
      ownerId: "owner-confirm",
      runId: created.id,
      status: "running",
      message: "Проверявам.",
    },
    options,
  );
  const waiting = await recordTaskRunCheckpoint(
    {
      ownerId: "owner-confirm",
      runId: created.id,
      status: "waiting_confirmation",
      message: "Нужно е потвърждение.",
      waitingConfirmation: {
        action: "github.write",
        resource: "repo",
        summary: "Създай PR",
        confirmationId: "не се пази",
      },
    },
    options,
  );
  assert.deepEqual(waiting.waitingConfirmation, {
    action: "github.write",
    resource: "repo",
    summary: "Създай PR",
  });
  assert.equal(JSON.stringify(store.documents).includes("не се пази"), false);
});

test("task runs enforce owner isolation and valid transitions", async () => {
  const store = fakeStore();
  setFirestoreTaskRunStoreForTests(store);
  const created = await createTaskRun(
    { ownerId: "owner-1", title: "Защитена задача" },
    { env, createId: () => "run-owner" },
  );

  await assert.rejects(
    () => getTaskRun({ ownerId: "owner-2", runId: created.id }, { env }),
    (error) => error.code === "TASK_RUN_NOT_FOUND" && error.status === 404,
  );
  await assert.rejects(
    () =>
      recordTaskRunCheckpoint(
        {
          ownerId: "owner-1",
          runId: created.id,
          status: "completed",
          message: "Не може да приключи преди планиране.",
        },
        { env },
      ),
    (error) =>
      error.code === "TASK_RUN_INVALID_TRANSITION" && error.status === 409,
  );
});

test("task run list is owner-scoped and can filter status", async () => {
  const store = fakeStore();
  setFirestoreTaskRunStoreForTests(store);
  await createTaskRun(
    { ownerId: "owner-1", title: "Чакаща" },
    { env, createId: () => "a", now: () => "2026-08-21T10:00:00.000Z" },
  );
  const second = await createTaskRun(
    { ownerId: "owner-1", title: "За спиране" },
    { env, createId: () => "b", now: () => "2026-08-21T11:00:00.000Z" },
  );
  await cancelTaskRun({ ownerId: "owner-1", runId: second.id }, { env });
  await createTaskRun(
    { ownerId: "owner-2", title: "Друг профил" },
    { env, createId: () => "c" },
  );

  const items = await listTaskRuns({ ownerId: "owner-1" }, { env });
  assert.deepEqual(
    items.map((item) => item.id),
    ["run-b", "run-a"],
  );
  const cancelled = await listTaskRuns(
    { ownerId: "owner-1", status: "cancelled" },
    { env },
  );
  assert.deepEqual(
    cancelled.map((item) => item.id),
    ["run-b"],
  );
});

test("task runs persist and filter the owning project boundary", async () => {
  const store = fakeStore();
  setFirestoreTaskRunStoreForTests(store);
  await createTaskRun(
    { ownerId: "owner-1", title: "Project A", projectId: "project-a" },
    { env, createId: () => "project-a" },
  );
  await createTaskRun(
    { ownerId: "owner-1", title: "Project B", projectId: "project-b" },
    { env, createId: () => "project-b" },
  );
  await createTaskRun(
    { ownerId: "owner-1", title: "Unscoped" },
    { env, createId: () => "unscoped" },
  );

  const projectA = await listTaskRuns(
    { ownerId: "owner-1", projectId: "project-a" },
    { env },
  );
  assert.deepEqual(projectA.map(({ id }) => id), ["run-project-a"]);
  assert.equal(projectA[0].projectId, "project-a");
  const unscoped = await listTaskRuns(
    { ownerId: "owner-1", projectId: "" },
    { env },
  );
  assert.deepEqual(unscoped.map(({ id }) => id), ["run-unscoped"]);
});

test("verified successful task creates an episodic outcome and approved-only lesson", async () => {
  const store = fakeStore();
  setFirestoreTaskRunStoreForTests(store);
  setMemorySuggestionStoreForTests(fakeMemoryStore());
  const created = await createTaskRun(
    {
      ownerId: "owner-lesson",
      projectId: "project-a",
      title: "Провери разгръщането",
    },
    { env, createId: () => "lesson-success" },
  );
  await recordTaskRunCheckpoint(
    {
      ownerId: "owner-lesson",
      runId: created.id,
      status: "planning",
      message: "Планът е готов.",
    },
    { env },
  );
  await recordTaskRunCheckpoint(
    {
      ownerId: "owner-lesson",
      runId: created.id,
      status: "running",
      message: "Изпълнявам проверката.",
    },
    { env },
  );
  await recordTaskRunCheckpoint(
    {
      ownerId: "owner-lesson",
      runId: created.id,
      status: "completed",
      message: "Статусът върна HTTP 200.",
      verified: true,
      verification: [
        { capability: "http.check", status: "completed", tool: "health" },
      ],
    },
    { env },
  );

  const restored = await getTaskRun(
    { ownerId: "owner-lesson", runId: created.id },
    { env },
  );
  assert.equal(restored.latestVerifiedOutcome.resultStatus, "completed");
  assert.equal(restored.latestVerifiedOutcome.verified, true);
  assert.deepEqual(
    restored.latestVerifiedOutcome.sourceRefs.map(({ type }) => type),
    ["task-run", "task-outcome"],
  );
  const suggestions = await listMemorySuggestions("owner-lesson", {
    projectId: "project-a",
  });
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].layer, "procedural");
  assert.equal(suggestions[0].memoryKind, "lesson");
  assert.equal(suggestions[0].status, "proposed");
  assert.equal(suggestions[0].projectId, "project-a");
  assert.equal(suggestions[0].sourceRefs.length, 2);
});

test("verified failure creates a recoverable outcome and excludes sensitive lesson text", async () => {
  const store = fakeStore();
  setFirestoreTaskRunStoreForTests(store);
  const inbox = fakeMemoryStore();
  setMemorySuggestionStoreForTests(inbox);
  const created = await createTaskRun(
    { ownerId: "owner-failure", title: "Deploy with API key abc123" },
    { env, createId: () => "lesson-failure" },
  );
  await recordTaskRunCheckpoint(
    {
      ownerId: "owner-failure",
      runId: created.id,
      status: "planning",
      message: "Планът е готов.",
    },
    { env },
  );
  const failed = await recordTaskRunCheckpoint(
    {
      ownerId: "owner-failure",
      runId: created.id,
      status: "failed",
      message: "Стъпката върна код TASK_EXECUTION_FAILED.",
      verified: true,
      verification: [
        {
          capability: "task.run",
          status: "failed",
          error: "TASK_EXECUTION_FAILED",
        },
      ],
    },
    { env },
  );

  assert.equal(failed.latestVerifiedOutcome.resultStatus, "failed");
  assert.equal(failed.latestVerifiedOutcome.lesson.inboxStatus, "excluded-sensitive");
  assert.equal((await listMemorySuggestions("owner-failure")).length, 0);
  const resumed = await resumeTaskRun(
    { ownerId: "owner-failure", runId: created.id },
    { env },
  );
  assert.equal(resumed.resumeOutcome.resultStatus, "failed");
  assert.match(resumed.checkpoints.at(-1).message, /последния проверен резултат/u);
});

test("task lessons remain isolated by owner and exact project", async () => {
  const store = fakeStore();
  setFirestoreTaskRunStoreForTests(store);
  setMemorySuggestionStoreForTests(fakeMemoryStore());
  const run = await createTaskRun(
    {
      ownerId: "owner-project",
      projectId: "project-one",
      title: "Провери проекта",
    },
    { env, createId: () => "lesson-project" },
  );
  await recordTaskRunCheckpoint(
    {
      ownerId: "owner-project",
      runId: run.id,
      status: "planning",
      message: "Готово за проверка.",
    },
    { env },
  );
  await recordTaskRunCheckpoint(
    {
      ownerId: "owner-project",
      runId: run.id,
      status: "running",
      message: "Проверявам.",
    },
    { env },
  );
  await recordTaskRunCheckpoint(
    {
      ownerId: "owner-project",
      runId: run.id,
      status: "completed",
      message: "Проверка премина успешно.",
      verified: true,
      verification: [{ capability: "test.run", status: "completed" }],
    },
    { env },
  );
  assert.equal((await listMemorySuggestions("owner-other")).length, 0);
  assert.equal(
    (await listMemorySuggestions("owner-project", { projectId: "project-two" }))
      .length,
    0,
  );
});
