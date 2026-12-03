import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_CANONICAL_ORIGIN,
  buildDeclarativeAgentManifest,
  validateDeclarativeAgentManifest,
} from "../src/services/microsoftAgentManifestService.js";

test("buildDeclarativeAgentManifest targets canonical novariumai.com /mcp endpoint", () => {
  const manifest = buildDeclarativeAgentManifest();
  assert.equal(manifest.name, "NovariumAI");
  assert.equal(manifest.actions[0].endpoint, `${DEFAULT_CANONICAL_ORIGIN}/mcp`);
  assert.equal(manifest.actions[0].privacy_url, `${DEFAULT_CANONICAL_ORIGIN}/privacy`);
  assert.equal(manifest.actions[0].terms_url, `${DEFAULT_CANONICAL_ORIGIN}/terms`);
  const check = validateDeclarativeAgentManifest(manifest);
  assert.equal(check.valid, true);
  assert.deepEqual(check.errors, []);
});

test("buildDeclarativeAgentManifest trims trailing slashes and normalizes version", () => {
  const manifest = buildDeclarativeAgentManifest({
    origin: "https://novariumai.com///",
    version: "invalid",
  });
  assert.equal(manifest.version, "1.0.0");
  assert.equal(manifest.actions[0].endpoint, "https://novariumai.com/mcp");
});

test("validateDeclarativeAgentManifest rejects HTTP endpoints and embedded secrets", () => {
  const badHttp = buildDeclarativeAgentManifest({ origin: "http://novariumai.com" });
  const httpCheck = validateDeclarativeAgentManifest(badHttp);
  assert.equal(httpCheck.valid, false);
  assert.ok(httpCheck.errors.some((e) => e.includes("HTTPS")));

  const withSecret = {
    ...buildDeclarativeAgentManifest(),
    description: "leak sk-1234567890abcdefghijklmno",
  };
  const secretCheck = validateDeclarativeAgentManifest(withSecret);
  assert.equal(secretCheck.valid, false);
  assert.ok(secretCheck.errors.some((e) => e.includes("secrets")));
});
