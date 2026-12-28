import test from "node:test";
import assert from "node:assert/strict";
import { learningSignal, observeLearningCheckpoint, proposeRepeatedOutcome } from "../src/services/outcomeLearningService.js";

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
    learningObservations: [{ lane: "personal", capability: "weather.read", at: new Date(now - age).toISOString(), outcomeId: id + "-result" }],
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
  // A contrary eligible timeout tied at the cutoff must not be hidden by
  // lexicographic ID order when three matching successes are present.
  assert.equal(check([current, row("r2", 100), row("r3", 200), row("z-contrary", 200, "failed")]), null);
});

test("trusted ineligible reads are chronological barriers, never proposals", () => {
  const now = Date.parse("2026-10-10T12:00:00Z");
  const capability = "calendar.read";
  const signal = { lane: "personal", capability, status: "completed", technical: false };
  function row(id, age, status = "completed", { lane = "personal", projectId = "p", error = "GOOGLE_REQUEST_FAILED", sensitive = false, runtime = true } = {}) {
    const at = new Date(now - age).toISOString();
    const verification = [{ capability, status, tool: "google-calendar-read", error }];
    const outcome = {
      id: id + "-outcome", verified: true, resultStatus: status, verifiedAt: at,
      evidence: { steps: verification },
      lesson: { inboxStatus: sensitive ? "excluded-sensitive" : "proposed" },
    };
    const learningSignalValue = learningSignal(outcome, runtime ? lane : undefined);
    if (learningSignalValue) outcome.learningSignal = learningSignalValue;
    return {
      id, status, projectId, latestVerifiedOutcome: outcome,
      learningObservations: observeLearningCheckpoint([], { lane: runtime ? lane : undefined, verification, at, outcome }),
    };
  }
  const check = (runs, currentRunId = "new") => proposeRepeatedOutcome({ runs, signal, currentRunId, projectId: "p", now });
  const a = row("a", 500), b = row("b", 400), bad = row("bad", 300, "failed");
  assert.deepEqual(bad.learningObservations, [{ lane: "personal", capability, at: bad.latestVerifiedOutcome.verifiedAt, outcomeId: null }]);
  assert.equal(learningSignal(bad.latestVerifiedOutcome, "personal"), null);
  const recent = row("new", 200), second = row("second", 100), third = row("third", 0);
  assert.equal(check([a, b, bad, recent]), null);
  assert.equal(check([a, b, bad, recent, second], "second"), null);
  const proposal = check([a, b, bad, recent, second, third], "third");
  assert.deepEqual(proposal.sourceRefs.filter((ref) => ref.type === "task-run").map((ref) => ref.id), ["third", "second", "new"]);
  assert.ok(check([a, b, row("other", 300, "failed", { projectId: "q" }), recent]));
  assert.ok(check([a, b, row("owner", 300, "failed", { lane: "owner-review" }), recent]));
  assert.ok(check([a, b, row("forged", 300, "failed", { runtime: false }), recent]));
  assert.equal(check([a, b, row("sensitive", 300, "completed", { sensitive: true }), recent]), null);
  assert.equal(check([a, b, { ...row("resumed", 300), status: "running" }, recent]), null);
  const paused = row("paused", 600);
  paused.learningObservations = observeLearningCheckpoint(paused.learningObservations, { at: new Date(now - 300).toISOString() });
  paused.status = "paused";
  assert.equal(check([a, b, paused, recent]), null);
  const nonterminal = { id: "incomplete", status: "waiting_input", projectId: "p",
    learningObservations: observeLearningCheckpoint([], { lane: "personal", verification: [{ capability, status: "failed" }], at: new Date(now - 300).toISOString() }) };
  assert.equal(check([a, b, nonterminal, recent]), null);
  assert.equal(check([a, b, row("same-time-barrier", 400, "failed"), recent]), null);
});
