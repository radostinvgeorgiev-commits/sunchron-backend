import test from "node:test";
import assert from "node:assert/strict";
import { learningSignal, proposeRepeatedOutcome } from "../src/services/outcomeLearningService.js";

test("unsupported, sensitive, partial, permission and non-runtime evidence cannot produce a learning signal", () => {
  const valid = {
    verified: true, resultStatus: "failed", lesson: { inboxStatus: "proposed" },
    evidence: { steps: [{ capability: "weather.read", status: "failed", error: "UPSTREAM_TIMEOUT" }] },
  };
  assert.ok(learningSignal(valid, "personal"));
  for (const outcome of [
    { ...valid, verified: false },
    { ...valid, resultStatus: "partial" },
    { ...valid, lesson: { inboxStatus: "excluded-sensitive" } },
    { ...valid, evidence: { steps: [...valid.evidence.steps, ...valid.evidence.steps] } },
    { ...valid, evidence: { steps: [{ capability: "calendar.write", status: "failed", error: "EXECUTION_FAILED" }] } },
    { ...valid, evidence: { steps: [{ capability: "weather.read", status: "failed", error: "PERMISSION_DENIED" }] } },
    { ...valid, evidence: { steps: [{ capability: "weather.read", status: "failed", error: "EXECUTION_FAILED" }] } },
    { ...valid, evidence: { steps: [{ capability: "weather.read", status: "failed", error: "UPSTREAM_ERROR" }] } },
    { ...valid, evidence: { steps: [{ capability: "calendar.read", status: "failed", error: "NOT_CONNECTED" }] } },
  ]) assert.equal(learningSignal(outcome, "personal"), null);
  assert.equal(learningSignal(valid, undefined), null);
});

test("a mixed, stale, future, or duplicate-run streak cannot generate a repeated-outcome draft", () => {
  const now = Date.parse("2026-10-10T12:00:00Z");
  const signals = (status) => ({ lane: "personal", capability: "weather.read", status, technical: false });
  const row = (id, age, status = "completed") => ({
    id, projectId: "p", status,
    latestVerifiedOutcome: {
      id: id + "-result", verified: true, resultStatus: status,
      verifiedAt: new Date(now - age).toISOString(),
      evidence: { steps: [{ capability: "weather.read", status, tool: "weather", error: "UPSTREAM_TIMEOUT" }] },
      learningSignal: signals(status),
    },
  });
  const current = row("r1", 0);
  const check = (runs) => proposeRepeatedOutcome({ runs, signal: signals("completed"), currentRunId: "r1", projectId: "p", now });
  assert.equal(check([current, row("r2", 100), row("r3", 200, "failed")]), null);
  assert.equal(check([current, row("r2", 100), row("r3", 31 * 86400000)]), null);
  assert.equal(check([current, row("r2", 100), row("r3", -100)]), null);
  assert.equal(check([current, row("r2", 100), row("r2", 200)]), null);
  assert.equal(check([current, row("r2", 100), { ...row("r3", 200), projectId: "other" }]), null);
  assert.equal(check([current, row("r2", 100), { ...row("r3", 200), status: "running" }]), null);
  const oldReviewed = { ...row("reviewed", 31 * 86400000), status: "paused",
    outcomes: [{ learningProposal: { key: "personal:weather.read:completed" } }] };
  assert.equal(check([current, row("r2", 100), row("r3", 200), oldReviewed]), null);
  assert.equal(check([current, row("r2", 100), row("r3", 200)]).sourceRefs.length, 6);
});
