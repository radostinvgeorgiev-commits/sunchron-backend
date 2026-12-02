import assert from "node:assert/strict";
import test from "node:test";

import {
  assertMicrosoftOwnedAiProvider,
  MicrosoftOnlyPolicyError,
} from "../src/config/microsoftOnlyPolicy.js";
import {
  createPublicAiBudgetContext,
  reservePublicAiCall,
} from "../src/services/publicAiBudget.js";
import { isGoogleSignInEnabled } from "../src/services/googleSignInService.js";
import { isAiProviderConfigured } from "../src/services/novariumService.js";

test("Microsoft-only mode rejects every non-Microsoft AI provider", () => {
  const env = { MICROSOFT_ONLY_RUNTIME: "on" };
  assert.throws(
    () => assertMicrosoftOwnedAiProvider("gemini", env),
    (error) =>
      error instanceof MicrosoftOnlyPolicyError &&
      error.code === "MICROSOFT_ONLY_AI_PROVIDER_BLOCKED",
  );
  assert.doesNotThrow(() => assertMicrosoftOwnedAiProvider("foundry", env));
  assert.doesNotThrow(() => assertMicrosoftOwnedAiProvider("copilot", env));
  assert.equal(
    isAiProviderConfigured("openai", {
      ...env,
      OPENAI_API_KEY: "present",
    }),
    false,
  );
});

test("owner requests still pass through the Microsoft-only AI gate", async () => {
  const middleware = createPublicAiBudgetContext({
    env: { MICROSOFT_ONLY_RUNTIME: "on" },
    reserveSpend: async (details) => ({ id: details.provider, release: async () => true }),
  });
  await assert.rejects(
    middleware({ owner: { role: "owner" } }, {}, () =>
      reservePublicAiCall(
        [{ role: "user", content: "legacy" }],
        "openai",
        "gpt-test",
      )),
    { code: "MICROSOFT_ONLY_AI_PROVIDER_BLOCKED" },
  );
  const result = await middleware(
    { owner: { role: "owner" } },
    {},
    () =>
      reservePublicAiCall(
        [{ role: "user", content: "Microsoft" }],
        "foundry",
        "Phi-4",
      ),
  );
  assert.equal(result.id, "foundry");
});

test("legacy Google sign-in is disabled under the cutover policy", () => {
  assert.equal(
    isGoogleSignInEnabled({
      MICROSOFT_ONLY_RUNTIME: "on",
      GOOGLE_SIGN_IN: "on",
      GOOGLE_SIGN_IN_CLIENT_ID: "client",
      GOOGLE_SIGN_IN_CLIENT_SECRET: "secret",
      USER_REGISTRATION_MODE: "public",
    }),
    false,
  );
});
