import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import express from "express";
import request from "supertest";
import { createTaskRunsRouter } from "../src/routes/taskRunsRouter.js";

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
import { createKnowledgeFilesService } from "../src/services/knowledgeFilesService.js";
import {
  listMemorySuggestions,
  dismissMemorySuggestion,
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
      verificationEvidence: [
        { source: "проверка.txt", facts: ["Отчетът е проверен."], verified: true },
      ],
    },
    options,
  );
  assert.equal(completed.status, "completed");
  assert.ok(completed.steps.every((step) => step.status === "completed"));
  assert.equal(completed.pausedReason, null);
});

test("Галакси: липсващ документ чака, а нов чат продължава от checkpoint без повторение", async () => {
  const taskStore = fakeStore();
  setFirestoreTaskRunStoreForTests(taskStore);
  const fileRows = new Map();
  const fileStore = {
    async get(collection, id) {
      const data = fileRows.get(`${collection}/${id}`);
      return data ? { id, data: structuredClone(data) } : null;
    },
    async commitOperations(operations) {
      for (const operation of operations) {
        const key = `${operation.collection}/${operation.id}`;
        if (operation.type === "delete") fileRows.delete(key);
        else fileRows.set(key, structuredClone(operation.data));
      }
    },
  };
  const files = createKnowledgeFilesService({
    store: fileStore,
    searchByEmbedding: async () => [],
    now: () => Date.parse("2026-08-21T10:00:00.000Z"),
  });
  const first = await files.add("galaxy-owner", {
    name: "galaxy-2026-06.txt",
    text: "Галакси юнски отчет: приходи 1000 лева, разходи 400 лева.",
  });
  const second = await files.add("galaxy-owner", {
    name: "galaxy-2026-07.txt",
    text: "Галакси юлски отчет: приходи 1200 лева, разходи 450 лева.",
  });
  const reports = await files.search("galaxy-owner", "Галакси отчети приходи разходи");
  assert.equal(first.name, "galaxy-2026-06.txt");
  assert.equal(second.name, "galaxy-2026-07.txt");
  assert.equal(reports.length, 2);
  const monthlyRevenue = new Map(
    reports.map(({ file, text }) => [
      file,
      Number(/приходи\s+(\d+)/iu.exec(text)?.[1]),
    ]),
  );
  assert.equal(
    monthlyRevenue.get("galaxy-2026-07.txt") -
      monthlyRevenue.get("galaxy-2026-06.txt"),
    200,
  );

  const options = { env, now: () => "2026-08-21T10:00:00.000Z" };
  const created = await createTaskRun(
    {
      ownerId: "galaxy-owner",
      sessionId: "galaxy-chat-1",
      title: "Сравни месечните отчети на Галакси",
      steps: ["Сравни двата отчета", "Провери документа и обясни разликата"],
    },
    options,
  );
  const running = await recordTaskRunCheckpoint(
    {
      ownerId: "galaxy-owner",
      runId: created.id,
      status: "running",
      stepIndex: 0,
      stepKey: "step-1",
      stepCompleted: true,
      message: "Сравних приходите и разходите от двата отчета.",
    },
    options,
  );
  assert.equal(running.currentStep, 1);
  const waiting = await recordTaskRunCheckpoint(
    {
      ownerId: "galaxy-owner",
      runId: created.id,
      status: "waiting_input",
      stepIndex: 1,
      missingInputs: ["Липсва обяснителният документ за разликата."],
      nextAction: "Добави обяснителния документ.",
      message: "Отчетите се различават; чакам обяснителен документ.",
    },
    options,
  );
  assert.equal(waiting.status, "waiting_input");
  assert.match(waiting.missingInputs[0], /обяснителн/u);

  setFirestoreTaskRunStoreForTests(null);
  setFirestoreTaskRunStoreForTests(taskStore);
  const recovered = await getTaskRun(
    { ownerId: "galaxy-owner", runId: created.id },
    options,
  );
  assert.equal(recovered.currentStep, 1);
  assert.equal(
    (await resumeTaskRun(
      { ownerId: "galaxy-owner", runId: created.id },
      options,
    )).status,
    "waiting_input",
  );
  await files.add("galaxy-owner", {
    name: "galaxy-explanation.txt",
    text: "Галакси обяснение: юлските приходи включват допълнителна поръчка за 200 лева.",
  });
  const explanation = await files.search(
    "galaxy-owner",
    "Галакси юлски приходи допълнителна поръчка",
  );
  assert.ok(explanation.some(({ file }) => file === "galaxy-explanation.txt"));
  const resumed = await resumeTaskRun(
    {
      ownerId: "galaxy-owner",
      runId: created.id,
      sessionId: "galaxy-chat-2",
      missingInputs: [],
      verificationEvidence: [
        {
          source: "galaxy-explanation.txt",
          facts: ["Допълнителната поръчка обяснява разликата от 200 лева."],
          verified: true,
        },
      ],
    },
    options,
  );
  assert.equal(resumed.status, "running");
  assert.equal(resumed.currentStep, 1);
  assert.equal(resumed.sessionId, "galaxy-chat-2");
  const finished = await recordTaskRunCheckpoint(
    {
      ownerId: "galaxy-owner",
      runId: created.id,
      status: "completed",
      stepIndex: 1,
      message: "Разликата е обяснена с допълнителната поръчка.",
    },
    options,
  );
  assert.equal(finished.status, "completed");
  assert.equal(finished.verificationEvidence[0].source, "galaxy-explanation.txt");
  assert.equal(finished.checkpoints.filter(({ stepKey }) => stepKey === "step-1").length, 1);

  const checkpointCount = finished.checkpoints.length;
  const duplicate = await recordTaskRunCheckpoint(
    {
      ownerId: "galaxy-owner",
      runId: created.id,
      status: "running",
      stepIndex: 0,
      stepKey: "step-1",
      message: "Тази вече завършена стъпка не трябва да се повтаря.",
    },
    options,
  );
  assert.equal(duplicate.checkpoints.length, checkpointCount);
  assert.equal(duplicate.currentStep, 1);
});

test("completion fails closed for missing inputs or source-backed verification", async () => {
  const store = fakeStore();
  setFirestoreTaskRunStoreForTests(store);
  const options = { env, now: () => "2026-08-21T10:00:00.000Z" };
  const created = await createTaskRun(
    { ownerId: "owner-fail-closed", title: "Провери документ" },
    options,
  );
  await recordTaskRunCheckpoint(
    {
      ownerId: "owner-fail-closed",
      runId: created.id,
      status: "running",
      message: "Започнах проверката.",
    },
    options,
  );
  const noEvidence = await recordTaskRunCheckpoint(
    {
      ownerId: "owner-fail-closed",
      runId: created.id,
      status: "completed",
      message: "Изглежда готово.",
    },
    options,
  );
  assert.equal(noEvidence.status, "waiting_input");
  assert.match(noEvidence.missingInputs[0], /източник/u);
  const missingDocument = await recordTaskRunCheckpoint(
    {
      ownerId: "owner-fail-closed",
      runId: created.id,
      status: "completed",
      message: "Нямам документа.",
      missingInputs: ["Липсва документът за сверка."],
      verificationEvidence: [
        { source: "отчет.pdf", facts: ["Сумата е 10."], verified: true },
      ],
    },
    options,
  );
  assert.equal(missingDocument.status, "waiting_input");
  assert.match(missingDocument.missingInputs[0], /документът/u);
  await assert.rejects(
    recordTaskRunCheckpoint(
      {
        ownerId: "owner-fail-closed",
        runId: created.id,
        status: "completed",
        message: "Липсващият вход е подаден в невалиден формат.",
        missingInputs: "Липсва документът.",
      },
      options,
    ),
    (error) => error.code === "TASK_RUN_MISSING_INPUT_INVALID",
  );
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
  const incomplete = await recordTaskRunCheckpoint(
    {
      ownerId: "owner-1",
      runId: created.id,
      status: "completed",
      message: "Не може да приключи преди планиране.",
    },
    { env },
  );
  assert.equal(incomplete.status, "waiting_input");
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
      learningLane: "personal",
      verification: [
        { capability: "http.check", status: "completed", tool: "health" },
      ],
      verificationEvidence: [
        { source: "health-check", facts: ["HTTP 200"], verified: true },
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
  assert.equal(restored.latestVerifiedOutcome.verificationAuthority, "runtime-finalizer");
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
      learningLane: "personal",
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
      learningLane: "personal",
      verification: [{ capability: "test.run", status: "completed" }],
      verificationEvidence: [
        { source: "test-report", facts: ["Тестовете преминаха."], verified: true },
      ],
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

test("runtime-only repeated read results draft one scoped improvement; public checkpoints cannot count", async () => {
  setFirestoreTaskRunStoreForTests(fakeStore());
  setMemorySuggestionStoreForTests(fakeMemoryStore());
  let tick = Date.now() - 60000;
  const opts = { env, now: () => new Date(tick += 1000).toISOString() };
  async function run(id, ownerId, projectId, learningLane, capability = "calendar.read", status = "completed") {
    const created = await createTaskRun({ ownerId, projectId, title: "Тестова задача " + id }, { ...opts, createId: () => id });
    for (const phase of ["planning", "running"]) {
      await recordTaskRunCheckpoint({ ownerId, runId: created.id, status: phase, message: "Тестов етап." }, opts);
    }
    return recordTaskRunCheckpoint({
      ownerId, runId: created.id, status, message: "Синтетичен резултат " + id,
      verified: true, learningLane,
      verification: [{ capability, status, ...(status === "completed" ? { tool: "synthetic" } : { error: "GITHUB_TIMEOUT" }) }],
      verificationEvidence: [{ source: "synthetic", facts: ["Fixture"], verified: true }],
    }, opts);
  }
  const improvements = async (ownerId, projectId) => (await listMemorySuggestions(ownerId, {
    env, projectId, now: () => tick,
  })).filter((item) => item.fact.startsWith("Предложение за "));
  for (const [id, lane] of [["fake1", undefined], ["fake2", "client"]]) {
    const fake = await run(id, "learn-owner", "a", lane);
    assert.equal(fake.latestVerifiedOutcome, null);
    assert.deepEqual(fake.outcomes, []);
  }
  assert.equal((await listMemorySuggestions("learn-owner", { env, projectId: "a" })).length, 0);
  await run("one", "learn-owner", "a", "personal");
  await run("two", "learn-owner", "a", "personal");
  await run("other-owner", "another-owner", "a", "personal");
  await run("other-project", "learn-owner", "b", "personal");
  assert.equal((await improvements("learn-owner", "a")).length, 0);
  const third = await run("three", "learn-owner", "a", "personal");
  assert.equal(third.latestVerifiedOutcome.learningProposal.status, "proposed");
  assert.equal(third.latestVerifiedOutcome.learningProposal.actionAuthority, "none");
  const proposed = await improvements("learn-owner", "a");
  assert.equal(proposed.length, 1);
  assert.equal(proposed[0].sourceRefs.length, 6);
  assert.equal(proposed[0].confidence, "inferred");
  assert.equal(proposed[0].status, "proposed");
  assert.doesNotMatch(JSON.stringify(proposed[0]), /Синтетичен резултат|Fixture/);
  const fourth = await run("four", "learn-owner", "a", "personal");
  assert.equal(fourth.latestVerifiedOutcome.learningProposal, undefined);
  assert.deepEqual(await improvements("learn-owner", "a"), proposed);
  await dismissMemorySuggestion({ ownerId: "learn-owner", id: proposed[0].id }, { env });
  await run("five", "learn-owner", "a", "personal");
  assert.equal((await improvements("learn-owner", "a")).length, 0);
  assert.equal((await improvements("another-owner", "a")).length, 0);
  assert.equal((await improvements("learn-owner", "b")).length, 0);

  for (const id of ["member1", "member2", "member3"]) await run(id, "member", "p", "personal", "code.read", "failed");
  assert.equal((await improvements("member", "p")).length, 0);
  for (const id of ["owner1", "owner2", "owner3"]) await run(id, "runtime-owner", "p", "owner-review", "code.read", "failed");
  const technical = await improvements("runtime-owner", "p");
  assert.equal(technical.length, 1);
  assert.match(technical[0].fact, /само чернова/);
  assert.match(technical[0].fact, /Не променяй код/);
});

test("mounted public checkpoints and resume cannot attest a tool result, in either account lane", async () => {
  const store = fakeStore();
  setFirestoreTaskRunStoreForTests(store);
  setMemorySuggestionStoreForTests(fakeMemoryStore());
  const route = createTaskRunsRouter({
    create: (input) => createTaskRun(input, { env }),
    get: (input) => getTaskRun(input, { env }),
    checkpoint: (input) => recordTaskRunCheckpoint(input, { env }),
    resume: (input) => resumeTaskRun(input, { env }),
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const lane = req.get("X-Fixture-Lane");
    req.owner = { memoryOwnerId: `fixture-${lane}`, role: lane };
    next();
  });
  app.use("/api/task-runs", route);
  for (const lane of ["owner", "member"]) {
    const post = (path, body) => request(app).post(`/api/task-runs${path}`)
      .set("X-Fixture-Lane", lane).send(body);
    const created = (await post("", { title: "Synthetic fixture", projectId: "fixture-project" }).expect(201)).body.item;
    for (const status of ["planning", "running"]) {
      await post(`/${created.id}/checkpoints`, { status, message: "Manual checkpoint" }).expect(200);
    }
    const fake = {
      ownerId: "another-account", source: "orchestrator", verified: true,
      learningLane: "owner-review", verificationAuthority: "runtime-finalizer",
      verification: [{ capability: "code.read", status: "completed", tool: "invented" }],
      verificationEvidence: [{ source: "synthetic claim", facts: ["No tool called"], verified: true, verificationAuthority: "runtime-finalizer" }],
    };
    const completed = (await post(`/${created.id}/checkpoints`, {
      ...fake, status: "completed", message: "False verification claim",
    }).expect(200)).body.item;
    assert.equal(completed.status, "waiting_input");
    assert.equal(completed.checkpoints.at(-1).source, "user");
    assert.equal(completed.latestVerifiedOutcome, null);
    assert.deepEqual(completed.outcomes, []);
    assert.deepEqual(completed.verificationEvidence, [{ source: "synthetic claim", facts: ["No tool called"], verified: false }]);
    const resumed = (await post(`/${created.id}/resume`, { ...fake, missingInputs: [] }).expect(200)).body.item;
    assert.equal(resumed.status, "running");
    assert.equal(resumed.verificationEvidence[0].verified, false);
    assert.equal(resumed.resumeOutcome, null);
    assert.equal((await listMemorySuggestions(`fixture-${lane}`, { env, projectId: "fixture-project" })).length, 0);
    assert.equal(store.documents.get(created.id).learningObservations, undefined);
    const foreign = lane === "owner" ? "member" : "owner";
    await request(app).get(`/api/task-runs/${created.id}`).set("X-Fixture-Lane", foreign).expect(404);
  }
});

test("legacy verification claim is kept as history but is not a trusted resume receipt", async () => {
  const store = fakeStore();
  setFirestoreTaskRunStoreForTests(store);
  setMemorySuggestionStoreForTests(fakeMemoryStore());
  const ownerId = "legacy-fixture";
  const run = await createTaskRun({ ownerId, title: "Synthetic old task" }, { env });
  await recordTaskRunCheckpoint({ ownerId, runId: run.id, status: "planning", message: "Plan" }, { env });
  await recordTaskRunCheckpoint({ ownerId, runId: run.id, status: "failed", message: "Reported failure" }, { env });
  const raw = store.documents.get(run.id);
  const historical = { id: "old-outcome", verified: true, resultStatus: "failed", evidence: { message: "Legacy assertion" } };
  raw.outcomes = [historical];
  raw.resumeOutcome = historical;
  const read = await getTaskRun({ ownerId, runId: run.id }, { env });
  assert.equal(read.latestVerifiedOutcome, null);
  assert.equal(read.resumeOutcome, null);
  assert.equal(read.outcomes[0].id, "old-outcome");
  assert.deepEqual(store.documents.get(run.id).outcomes, [historical]);
  const resumed = await resumeTaskRun({ ownerId, runId: run.id }, { env });
  assert.equal(resumed.resumeOutcome, null);
  assert.doesNotMatch(resumed.checkpoints.at(-1).message, /Legacy assertion/);
  assert.deepEqual(store.documents.get(run.id).outcomes, [historical]);
  assert.equal((await listMemorySuggestions(ownerId, { env })).length, 0);
});
