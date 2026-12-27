import assert from "node:assert/strict";
import test from "node:test";

import {
  loadWorkspaceState,
  normalizeWorkspaceState,
  saveWorkspaceState,
  workspaceDocumentId,
} from "../src/services/workspaceStateService.js";

test("workspace state is bounded and strips untrusted values", () => {
  const state = normalizeWorkspaceState(
    {
      mode: "admin",
      petId: "dragon",
      activeProjectId: "unsafe",
      projects: Array.from({ length: 25 }, (_, index) => ({
        id: `project ${index}`,
        name: `\u0000Проект ${index}`,
        objective: "Цел",
        status: "deleted",
        decisions: ["Използваме потвърждение", { text: "Само HTTPS" }],
        resources: [
          { label: "Документ", url: "https://example.com/plan" },
          { label: "Опасен", url: "javascript:alert(1)" },
        ],
        toolIds: ["github-read", "../../unsafe"],
        conversationIds: ["thread-1", "invalid id"],
        run:
          index === 0
            ? {
                sequence: 2,
                status: "ready_for_next_step",
                summary: "Проверен резултат",
                evidence: ["src/index.js"],
                nextStep: "Добави тест",
                needsUserDecision: true,
                codeChanged: true,
              }
            : null,
      })),
      agents: [
        {
          id: "agent one",
          name: "Моят агент",
          role: "system-admin",
          model: "made-up-model",
          purpose: "Работи спокойно",
        },
      ],
      activities: Array.from({ length: 45 }, (_, index) => ({
        taskId: `task ${index}`,
        status: "completed",
        message: "Готово",
      })),
    },
    { now: "2026-08-01T10:00:00.000Z" },
  );

  assert.equal(state.version, 6);
  assert.equal(state.mode, "chat");
  assert.ok(!Object.hasOwn(state, "petId"));
  assert.equal(state.projects.length, 20);
  assert.equal(state.projects[0].id, "project-0");
  assert.equal(state.projects[0].status, "ready");
  assert.doesNotMatch(state.projects[0].name, /\u0000/u);
  assert.equal(state.projects[0].run.sequence, 2);
  assert.equal(state.projects[0].run.codeChanged, false);
  assert.equal(state.projects[0].run.needsUserDecision, true);
  assert.deepEqual(
    state.projects[0].decisions.map((item) => item.text),
    ["Използваме потвърждение", "Само HTTPS"],
  );
  assert.deepEqual(state.projects[0].resources, [
    {
      label: "Документ",
      url: "https://example.com/plan",
      type: "link",
    },
  ]);
  assert.deepEqual(state.projects[0].toolIds, ["github-read"]);
  assert.deepEqual(state.projects[0].conversationIds, ["thread-1"]);
  assert.equal(state.agents[0].role, "general");
  assert.equal(state.agents[0].model, "auto");
  assert.equal(state.agents[0].engine, "novarium");
  assert.ok(state.agents.some((agent) => agent.engine === "codex"));
  assert.ok(state.agents.some((agent) => agent.role === "researcher"));
  assert.ok(state.agents.some((agent) => agent.role === "organizer"));
  assert.ok(state.agents.some((agent) => agent.role === "documents"));
  assert.equal(state.activities.length, 40);
});

test("workspace document id is stable and does not expose the owner id", () => {
  const first = workspaceDocumentId("supabase:user-123");
  const second = workspaceDocumentId("supabase:user-123");
  const other = workspaceDocumentId("supabase:user-456");

  assert.equal(first, second);
  assert.notEqual(first, other);
  assert.equal(first.length, 64);
  assert.doesNotMatch(first, /user-123/u);
});

test("workspace ignores obsolete pet fields", () => {
  const state = normalizeWorkspaceState({ petId: "drop", petState: "running" });

  assert.ok(!Object.hasOwn(state, "petId"));
  assert.ok(!Object.hasOwn(state, "petState"));
});

test("workspace migrates non-Google model choices to Vertex Gemini", () => {
  const state = normalizeWorkspaceState({
    agents: [
      {
        id: "gemini",
        name: "Gemini",
        role: "researcher",
        model: "gemini-2.5-flash",
      },
      {
        id: "vertex",
        name: "Vertex Gemini",
        role: "researcher",
        model: "vertex-gemini-2.5-flash",
      },
      { id: "grok", name: "Grok", role: "researcher", model: "grok-3-mini" },
    ],
  });
  assert.equal(state.agents[0].model, "vertex-gemini-2.5-flash");
  assert.equal(state.agents[1].model, "vertex-gemini-2.5-flash");
  assert.equal(state.agents[2].model, "vertex-gemini-2.5-flash");
});

test("legacy workspaces receive specialized agents without pet settings", () => {
  const state = normalizeWorkspaceState({
    version: 4,
    activeAgentId: "synchron-builder",
    petId: "drop",
    agents: [
      {
        id: "synchron-builder",
        name: "NovariumAI",
        role: "builder",
        engine: "novarium",
      },
      {
        id: "codex-agent",
        name: "Codex",
        role: "coder",
        engine: "codex",
      },
    ],
  });

  assert.equal(state.version, 6);
  assert.deepEqual(
    state.agents.map(({ id }) => id).sort(),
    ["codex-agent", "documents-agent", "organizer-agent", "research-agent", "synchron-builder"],
  );
  assert.ok(state.agents.every((agent) => !Object.hasOwn(agent, "petId")));
});

test("workspace state is saved in an isolated hashed document", async () => {
  let indexed = null;
  const client = {
    async set(id, body) {
      indexed = { id, body };
    },
  };
  const result = await saveWorkspaceState(
    "primary-user",
    {
      mode: "work",
      activeProjectId: "p1",
      activeAgentId: "a1",
      projects: [
        {
          id: "p1",
          name: "Сайт",
          status: "running",
          run: {
            sequence: 1,
            status: "ready_for_next_step",
            summary: "Проверено",
            nextStep: "Продължи",
          },
        },
      ],
      agents: [
        {
          id: "a1",
          name: "Строител",
          role: "builder",
          model: "gpt-5.6-terra",
        },
      ],
    },
    { client, now: "2026-08-01T11:00:00.000Z" },
  );

  assert.equal(indexed.id, workspaceDocumentId("primary-user"));
  assert.equal(indexed.body.ownerHash, indexed.id);
  assert.equal(indexed.body.schemaVersion, 2);
  assert.doesNotMatch(JSON.stringify(indexed.body), /primary-user/u);
  assert.equal(result.state.mode, "work");
  assert.equal(result.state.agents[0].model, "vertex-gemini-2.5-flash");
  assert.ok(result.state.agents.some((agent) => agent.engine === "codex"));
  assert.equal(result.state.projects[0].run.nextStep, "Продължи");
  assert.equal(result.persisted, true);
});

test("missing workspace returns a safe starter state", async () => {
  const client = {
    async get() {
      return null;
    },
  };
  const result = await loadWorkspaceState("primary-user", { client });

  assert.equal(result.persisted, false);
  assert.equal(result.state.projects[0].id, "starter-project");
  assert.equal(result.state.agents[0].name, "Изпълни");
  assert.deepEqual(
    result.state.agents.map((agent) => agent.name),
    ["Изпълни", "Проучи", "Организирай", "Напиши", "Код"],
  );
});

test("legacy GPT and Claude model choices migrate to Vertex Gemini", () => {
  const state = normalizeWorkspaceState({
    version: 6,
    agents: [
      { id: "codex-agent", name: "Код", role: "coder", model: "gpt-5.6-terra", engine: "codex" },
      { id: "writer", name: "Пиши", role: "documents", model: "gpt-5.6-terra", engine: "novarium" },
    ],
  });
  assert.equal(
    state.agents.find(({ id }) => id === "codex-agent").model,
    "vertex-gemini-2.5-flash",
  );
  assert.equal(
    state.agents.find(({ id }) => id === "writer").model,
    "vertex-gemini-2.5-flash",
  );
});

test("current Grok, Claude, OpenAI and Vertex picker IDs survive workspace persistence", () => {
  const models = ["grok", "claude", "claude-opus", "claude-haiku", "openai", "vertex-gemini-3.8-flash", "vertex-deepseek-v4.1-flash"];
  const state = normalizeWorkspaceState({
    version: 6,
    agents: models.map((model, index) => ({ id: `test-model-${index}`, name: `Model ${index}`, model })),
  });
  assert.deepEqual(state.agents.slice(0, models.length).map(({ model }) => model), models);
});

test("memory preference CAS retries concurrent project save without erasing any project/agent/run", async () => {
  const { saveWorkspaceMemoryMode } = await import("../src/services/workspaceStateService.js");
  const { createFirestoreWorkspaceStore } = await import("../src/services/firestoreWorkspaceStore.js");
  const { createLocalDocumentStore } = await import("../src/services/localDocumentStore.js");
  const store = createFirestoreWorkspaceStore({ documentStore: createLocalDocumentStore() });
  const ownerId = "synthetic-race";
  const initial = { projects: [{ id: "original", name: "Initial project" }], preferences: { memoryMode: "confirm" } };
  await saveWorkspaceState(ownerId, initial, { client: store });
  let attempted = 0;
  const racing = { get: (...args) => store.get(...args), set: async (id, value, options) => {
    attempted++;
    if (attempted === 1) {
      const newer = await store.get(id);
      newer.data.state.projects[0].name = "Concurrent update";
      newer.data.state.projects[0].run = { summary: "Concurrent run" };
      newer.data.state.agents[0].name = "Concurrent agent";
      await store.set(id, newer.data);
    }
    return store.set(id, value, options);
  } };
  const result = await saveWorkspaceMemoryMode(ownerId, "disabled", { client: racing });
  assert.equal(attempted, 2);
  assert.deepEqual(result.state, { preferences: { memoryMode: "disabled" } });
  const current = await loadWorkspaceState(ownerId, { client: store });
  assert.equal(current.state.projects[0].name, "Concurrent update");
  assert.equal(current.state.projects[0].run.summary, "Concurrent run");
  assert.equal(current.state.agents[0].name, "Concurrent agent");
  const staleSave = await saveWorkspaceState(ownerId, initial, { client: store, preserveMemoryMode: true });
  assert.equal(staleSave.state.preferences.memoryMode, "disabled");
});
