import assert from "node:assert/strict";
import test from "node:test";

import {
  mergeOrchestratorRequests,
  orchestrateTask,
} from "../src/services/taskOrchestratorService.js";

test("orchestrator keeps deterministic requests and adds distinct planned steps", () => {
  const fallback = [{ capability: "code.write", message: "task" }];
  const merged = mergeOrchestratorRequests(fallback, [
    { capability: "code.write", message: "weaker duplicate" },
    { capability: "code.read", message: "inspect" },
  ]);
  assert.deepEqual(merged, [
    ...fallback,
    { capability: "code.read", message: "inspect" },
  ]);
});

test("orchestrator plans, routes and executes a real multi-step task", async () => {
  const events = [];
  const execution = await orchestrateTask({
    message: "Подобри интерфейса.",
    fallbackRequests: [{ capability: "code.write", action: "github.write" }],
    planningAllowed: true,
    shouldPlanFn: () => true,
    planFn: async () => [{ capability: "code.read", action: "github.read" }],
    routeRequests: (requests) => requests,
    executeFn: async (capability) => ({
      tool: { id: capability },
      permission: { decision: "allow" },
      requiresConfirmation: capability === "code.write",
      output: capability,
    }),
    executionContext: { sessionId: "session-1", prepareConfirmation: true },
    notify: (event) => events.push(event),
  });

  assert.equal(execution.plannerUsed, true);
  assert.equal(execution.task.status, "waiting_confirmation");
  assert.deepEqual(
    execution.requests.map(({ capability }) => capability),
    ["code.write", "code.read"],
  );
  assert.ok(events.some(({ status }) => status === "planning"));
});

test("orchestrator exposes the durable run context after planning", async () => {
  const events = [];
  const execution = await orchestrateTask({
    message: "Провери статуса.",
    fallbackRequests: [{ capability: "code.read" }],
    routeRequests: (requests) => requests,
    executeFn: async (capability) => ({
      tool: { id: capability },
      permission: { decision: "allow" },
      requiresConfirmation: false,
      output: "ok",
    }),
    onPlan: async ({ requests }) => {
      events.push({ phase: "planned", count: requests.length });
      return { taskRunId: "run-123" };
    },
    notify: (event) => events.push(event),
  });

  assert.equal(execution.taskRunId, "run-123");
  assert.deepEqual(events[1], { phase: "planned", count: 1 });
});

test("single GitHub read receipt distinguishes overlap, planner selection and routed clones", async () => {
  const request = { capability: "code.read", action: "github.read", message: "fixture" };
  const model = { provider: "openai", reportedModel: "gpt-fixture", adapterAttempts: 1 };
  const planFn = async ({ onPlannerReceipt }) => { onPlannerReceipt(model); return [{ ...request }]; };
  const executeFn = async () => ({ tool: { id: "github-read" }, permission: { decision: "allow" }, requiresConfirmation: false, output: "synthetic private output" });
  const common = { message: "fixture private query", planningAllowed: true, shouldPlanFn: () => true, planFn, executeFn };
  const planned = await orchestrateTask(common);
  assert.equal(planned.executionReceipt.origin, "capability_planner");
  assert.equal(planned.executionReceipt.planner.reportedModel, "gpt-fixture");
  assert.equal(planned.executionReceipt.planner.modelReported, true);
  assert.equal(planned.executionReceipt.tool, "github-read");
  assert.equal(planned.executionReceipt.outcome, "completed");
  assert.doesNotMatch(JSON.stringify(planned.executionReceipt), /private output|private query|github\.read/);
  const overlap = await orchestrateTask({ ...common, fallbackRequests: [{ ...request, origin: "capability_planner" }] });
  assert.equal(overlap.executionReceipt.origin, "preplanner_fallback");
  assert.equal(overlap.executionReceipt.planner.status, "completed");
  const cloned = await orchestrateTask({ ...common, routeRequests: (requests) => requests.map((r) => ({ ...r, origin: "capability_planner" })) });
  assert.equal(cloned.executionReceipt.origin, "routing_or_unknown");
  const failed = await orchestrateTask({ ...common, executeFn: async () => { throw new Error("fixture"); } });
  assert.equal(failed.executionReceipt.outcome, "failed");
  assert.equal(failed.executionReceipt.tool, null);
  const denied = await orchestrateTask({ ...common, normalizeRequests: () => [] });
  assert.equal(denied.executionReceipt, undefined);
  const missing = await orchestrateTask({ ...common, planFn: async () => [request] });
  assert.equal(missing.executionReceipt.origin, "capability_planner");
  assert.equal(missing.executionReceipt.planner.modelReported, false);
  assert.equal(missing.executionReceipt.planner.reportedModel, null);
  const noPlan = await orchestrateTask({ ...common, planningAllowed: false, fallbackRequests: [request] });
  assert.equal(noPlan.executionReceipt.origin, "preplanner_fallback");
  assert.equal(noPlan.executionReceipt.planner.status, "not_used");
});

test("shared receipts distinguish selected native planner from GitHub execution and failed plan fallback", async () => {
  const request = { capability: "code.read", action: "github.read", message: "private fixture" };
  const common = {
    message: "fixture", planningAllowed: true, shouldPlanFn: () => true,
    executeFn: async () => ({ tool: { id: "github-read" }, permission: { decision: "allow" }, output: "private-result" }),
  };
  for (const [provider, reportedModel] of [["grok", "grok-4.5"], ["vertex-open", "deepseek-ai/deepseek-v4.1-flash-maas"]]) {
    const result = await orchestrateTask({ ...common, planFn: async ({ onPlannerReceipt }) => {
      onPlannerReceipt({ provider, reportedModel, adapterAttempts: 1 });
      return [request];
    } });
    assert.equal(result.executionReceipt.origin, "capability_planner");
    assert.deepEqual(result.executionReceipt.planner, { status: "completed", provider, reportedModel, modelReported: true, adapterAttempts: 1 });
    assert.equal(result.executionReceipt.tool, "github-read");
    assert.equal(result.executionReceipt.outcome, "completed");
    assert.doesNotMatch(JSON.stringify(result.executionReceipt), /private-result|private fixture/u);
  }
  const planFn = async () => { throw Object.assign(new Error("unverified"), { code: "AGENT_PLANNER_SELECTED_MODEL_UNVERIFIED" }); };
  const failed = await orchestrateTask({ ...common, planFn, executeFn: async () => assert.fail("no selected tool") });
  assert.equal(failed.executionReceipt, undefined);
  assert.equal(failed.plannerUsed, false);
  assert.equal(failed.plannerErrorCode, "AGENT_PLANNER_SELECTED_MODEL_UNVERIFIED");
  const fallback = await orchestrateTask({ ...common, planFn, fallbackRequests: [request] });
  assert.equal(fallback.executionReceipt.origin, "preplanner_fallback");
  assert.equal(fallback.executionReceipt.planner.status, "failed");
  assert.equal(fallback.executionReceipt.planner.modelReported, false);
  assert.equal(fallback.executionReceipt.tool, "github-read");
});
