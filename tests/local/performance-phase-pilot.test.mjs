// Local-only evidence from the real orchestration stage with injected adapters.
// This is not a full chat, latency benchmark, provider or cloud call.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { orchestrateTask } from '../../src/services/taskOrchestratorService.js';
import { RUNTIME_LOG_CAPABILITY } from '../../src/services/runtimeLogService.js';

const percentile = (samples, p) => {
  const ordered = [...samples].sort((a, b) => a - b);
  return ordered.length ? ordered[Math.ceil(p * ordered.length) - 1] : null;
};

async function runFixture({ message, fallbackRequests = [], planned = [], planningAllowed = true, plannerFailure = false }) {
  const phases = [];
  let activeTool = false;
  const measure = async (phase, fn) => {
    const begin = performance.now();
    const event = { phase, elapsedMs: null };
    phases.push(event);
    try { return await fn(); }
    finally { event.elapsedMs = performance.now() - begin; }
  };
  const start = performance.now();
  const execution = await orchestrateTask({
    message, fallbackRequests, planningAllowed,
    planFn: () => measure('planner', async () => {
      if (plannerFailure) throw Object.assign(new Error('synthetic failure'), { code: 'FIXTURE_PLANNER_FAILURE' });
      return planned;
    }),
    onPlan: () => measure('checkpoint', async () => null),
    executeFn: (capability) => measure('tool', async () => {
      assert.equal(activeTool, false, 'actual orchestrator awaits each tool before the next');
      activeTool = true;
      try {
        await Promise.resolve();
        return { tool: { id: capability }, permission: { decision: 'allow' }, requiresConfirmation: false, output: 'synthetic-result' };
      } finally { activeTool = false; }
    }),
    audit: () => measure('audit', async () => null),
  });
  return { execution, phases, elapsedMs: performance.now() - start };
}

test('orchestrator phase pilot: no network; actual guarded planner and execution counts', async (t) => {
  const originalFetch = globalThis.fetch;
  let networkAttempts = 0;
  globalThis.fetch = async () => { networkAttempts++; throw new Error('network prohibited in synthetic pilot'); };
  try {
    const cases = [
      { name: 'greeting', message: 'Здравей', expected: ['checkpoint'] },
      { name: 'ordinary semantic question', message: 'Как се определя площта на кръг?', expected: ['planner', 'checkpoint'] },
      { name: 'exact log scope', message: 'Покажи логовете', fallbackRequests: [{ capability: RUNTIME_LOG_CAPABILITY }], expected: ['checkpoint', 'tool', 'audit'] },
      { name: 'explicit no planner', message: 'Какво прави тази функция?', planningAllowed: false, expected: ['checkpoint'] },
      { name: 'two tool task', message: 'Провери задачите ми', planned: [{ capability: 'fixture.read.one' }, { capability: 'fixture.read.two' }], expected: ['planner', 'checkpoint', 'tool', 'audit', 'tool', 'audit'] },
      { name: 'failed planner and retained fallback', message: 'Провери календара', plannerFailure: true, fallbackRequests: [{ capability: 'fixture.read.one' }], expected: ['planner', 'checkpoint', 'tool', 'audit'] },
    ];
    const output = [];
    for (const fixture of cases) {
      const samples = [];
      const phaseSamples = new Map();
      for (let i = 0; i < 20; i++) {
        const result = await runFixture(fixture);
        assert.deepEqual(result.phases.map(p => p.phase), fixture.expected, fixture.name);
        assert.equal(result.execution.plannerUsed, fixture.expected.includes('planner') && !fixture.plannerFailure);
        if (fixture.plannerFailure) assert.equal(result.execution.plannerErrorCode, 'FIXTURE_PLANNER_FAILURE');
        assert.ok(result.phases.every(p => Number.isFinite(p.elapsedMs) && p.elapsedMs >= 0));
        samples.push(result.elapsedMs);
        for (const phase of result.phases) {
          if (!phaseSamples.has(phase.phase)) phaseSamples.set(phase.phase, []);
          phaseSamples.get(phase.phase).push(phase.elapsedMs);
        }
      }
      output.push({ case: fixture.name, samples: samples.length, phases: fixture.expected, p50Ms: percentile(samples, .50), p95Ms: percentile(samples, .95), perInvocation: Object.fromEntries([...phaseSamples].map(([phase, xs]) => [phase, { samples: xs.length, p50Ms: percentile(xs, .5), p95Ms: percentile(xs, .95) }])) });
    }
    assert.equal(networkAttempts, 0);
    t.diagnostic(JSON.stringify({ kind: 'local-stub-orchestrator-overhead-only', networkAttempts, output }));
  } finally { globalThis.fetch = originalFetch; }
});
