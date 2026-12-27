import assert from "node:assert/strict";
import test from "node:test";

import {
  PERIODIC_CLEANUP_STEPS,
  runPeriodicCleanup,
} from "../src/services/periodicCleanupService.js";

test("the cleanup runs every step once, in order, and returns the counts", async () => {
  const calls = [];
  const steps = [
    ["a", async () => (calls.push("a"), 3)],
    ["b", async () => (calls.push("b"), 0)],
    ["c", () => (calls.push("c"), 7)],
  ];
  const counts = await runPeriodicCleanup({ steps });
  assert.deepEqual(calls, ["a", "b", "c"]);
  assert.deepEqual(counts, { a: 3, b: 0, c: 7 });
});

test("a failing step does not stop the steps after it", async () => {
  const calls = [];
  const errors = [];
  const original = console.error;
  console.error = (...args) => errors.push(args);
  try {
    const counts = await runPeriodicCleanup({
      steps: [
        ["first", async () => (calls.push("first"), 2)],
        [
          "broken",
          async () => {
            calls.push("broken");
            throw Object.assign(new Error("secret detail"), { code: "X" });
          },
        ],
        ["last", async () => (calls.push("last"), 1)],
      ],
    });
    assert.deepEqual(calls, ["first", "broken", "last"]);
    assert.deepEqual(counts, { first: 2, broken: 0, last: 1 });
  } finally {
    console.error = original;
  }
  assert.equal(errors.length, 1);
  assert.equal(errors[0][0], "[Cleanup] broken failure");
  assert.ok(!JSON.stringify(errors[0]).includes("secret detail"));
});

test("a run that starts while one is going joins it", async () => {
  let release;
  let runs = 0;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const steps = [
    [
      "slow",
      async () => {
        runs += 1;
        await gate;
        return 1;
      },
    ],
  ];
  const first = runPeriodicCleanup({ steps });
  const second = runPeriodicCleanup({ steps });
  assert.equal(first, second);
  release();
  assert.deepEqual(await first, { slow: 1 });
  assert.equal(runs, 1);
  // Once it is over, a new run starts again.
  assert.deepEqual(await runPeriodicCleanup({ steps }), { slow: 1 });
  assert.equal(runs, 2);
});

test("the site's cleanup holds every keeping-time step", () => {
  assert.deepEqual(
    PERIODIC_CLEANUP_STEPS.map(([name]) => name),
    [
      "confirmations",
      "memorySuggestions",
      "mcpGrants",
      "auditEntries",
      "contactMessages",
      "earlyAccess",
      "activityMarkers",
      "videoFiles",
      "claudeWorkFiles",
      "peopleHolds",
      "callRooms",
      "gmailReplies",
      "gmailConnectorReads",
      "dotBridge",
    ],
  );
  for (const [, step] of PERIODIC_CLEANUP_STEPS) {
    assert.equal(typeof step, "function");
  }
});

test("without a database every real step finishes without throwing", async () => {
  const saved = {
    PERSISTENCE_BACKEND: process.env.PERSISTENCE_BACKEND,
    GOOGLE_CLOUD_PROJECT: process.env.GOOGLE_CLOUD_PROJECT,
  };
  process.env.PERSISTENCE_BACKEND = "local";
  delete process.env.GOOGLE_CLOUD_PROJECT;
  const errors = [];
  const original = console.error;
  console.error = (...args) => errors.push(args);
  try {
    const counts = await runPeriodicCleanup();
    assert.deepEqual(
      Object.keys(counts),
      PERIODIC_CLEANUP_STEPS.map(([name]) => name),
    );
    for (const value of Object.values(counts)) {
      assert.equal(Number.isFinite(value), true);
    }
  } finally {
    console.error = original;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
