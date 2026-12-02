import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyCognitiveMemoryConfidence,
  hasVerifiedOutcomeEvidence,
} from "../src/services/cognitiveMetaCognitionService.js";

test("memory confidence distinguishes confirmed, unconfirmed, recovered, and unknown", () => {
  assert.deepEqual(
    classifyCognitiveMemoryConfidence({
      confidence: "user-confirmed",
      sourceRefs: [{ type: "conversation", id: "session-1" }],
    }),
    {
      label: "помня (потвърдено)",
      confidence: "confirmed",
      verified: true,
    },
  );
  assert.equal(
    classifyCognitiveMemoryConfidence({
      confidence: "inferred",
      sourceRefs: [{ type: "conversation", id: "session-2" }],
    }).confidence,
    "unconfirmed",
  );
  assert.deepEqual(
    classifyCognitiveMemoryConfidence({
      confidence: "observed",
      externalData: true,
      sourceRefs: [{ type: "document", id: "doc-1" }],
    }),
    {
      label: "възстанових (от задача/документ; непотвърдено)",
      confidence: "recovered",
      verified: false,
    },
  );
  assert.equal(
    classifyCognitiveMemoryConfidence({
      confidence: "user-confirmed",
      sourceRefs: [],
    }).confidence,
    "unknown",
  );
});

test("task outcome verification requires explicit evidence and source", () => {
  assert.equal(
    hasVerifiedOutcomeEvidence({
      status: "completed",
      verified: true,
      message: "Тестът приключи с exit code 0.",
      source: "orchestrator",
      evidence: [{ status: "completed" }],
    }),
    true,
  );
  assert.equal(
    hasVerifiedOutcomeEvidence({
      status: "completed",
      verified: true,
      message: "Готово.",
      source: "orchestrator",
    }),
    false,
  );
  assert.equal(
    hasVerifiedOutcomeEvidence({
      status: "completed",
      verified: false,
      message: "Тестът приключи с exit code 0.",
      source: "orchestrator",
      evidence: [{ status: "completed" }],
    }),
    false,
  );
});
