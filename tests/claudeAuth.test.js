import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import {
  claudeAuthHeaders,
  claudeFederationConfig,
  describeClaudeIdentity,
  hasClaudeAccess,
  resetClaudeAuthCache,
} from "../src/services/claudeAuth.js";
import { requestClaudeResponse } from "../src/services/novariumService.js";

const env = {
  K_SERVICE: "site",
  ANTHROPIC_FEDERATION_RULE_ID: "fdrl_1",
  ANTHROPIC_ORGANIZATION_ID: "org-1",
  ANTHROPIC_SERVICE_ACCOUNT_ID: "svac_1",
};

function fakeGoogle({ exchangeStatus = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).startsWith("http://metadata.google.internal/")) return new Response("google-jwt");
    if (String(url).endsWith("/v1/oauth/token")) {
      return exchangeStatus === 200
        ? Response.json({ access_token: "short-token", expires_in: 600 })
        : new Response("{}", { status: exchangeStatus });
    }
    return Response.json({ content: [{ type: "text", text: "да" }] });
  };
  return { calls, fetchImpl };
}

beforeEach(() => resetClaudeAuthCache());

test("without the identifiers or outside Cloud Run the key is used", async () => {
  assert.equal(claudeFederationConfig({ K_SERVICE: "site" }, {}), null);
  assert.match(claudeFederationConfig({ K_SERVICE: "site" }).federation_rule_id, /^fdrl_/u);
  assert.equal(claudeFederationConfig({ ...env, K_SERVICE: "" }), null);
  assert.equal(hasClaudeAccess({}), false);
  assert.equal(hasClaudeAccess(env), true);
  assert.deepEqual(await claudeAuthHeaders({ apiKey: "k", env: {} }), { "x-api-key": "k" });
});

test("the Google identity token is exchanged once and reused until it nears expiry", async () => {
  const { calls, fetchImpl } = fakeGoogle();
  let time = 0;
  const get = () => claudeAuthHeaders({ apiKey: "old", env, fetchImpl, now: () => time });
  assert.deepEqual(await get(), { authorization: "Bearer short-token" });
  await get();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.headers["Metadata-Flavor"], "Google");
  assert.deepEqual(JSON.parse(calls[1].options.body), {
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion: "google-jwt",
    federation_rule_id: "fdrl_1",
    organization_id: "org-1",
    service_account_id: "svac_1",
    workspace_id: "wrkspc_01DykWeo6jiCjgyTC7hMXPWw",
  });
  time = 550_000;
  await get();
  assert.equal(calls.length, 4);
});

test("a refused exchange falls back to the key, and fails without one", async () => {
  const { calls, fetchImpl } = fakeGoogle({ exchangeStatus: 401 });
  const get = (apiKey) => claudeAuthHeaders({ apiKey, env, fetchImpl, now: () => 0 });
  assert.deepEqual(await get("k"), { "x-api-key": "k" });
  await get("k");
  assert.equal(calls.length, 2);
  resetClaudeAuthCache();
  await assert.rejects(get(undefined), /token exchange 401/u);
});

test("a chat answer works with no key at all", async () => {
  const { calls, fetchImpl } = fakeGoogle();
  const result = await requestClaudeResponse({
    apiKey: "",
    env,
    fetchImpl,
    input: [{ role: "user", content: "здравей" }],
  });
  assert.equal(result.text, "да");
  assert.equal(calls.at(-1).options.headers.authorization, "Bearer short-token");
  assert.equal(calls.at(-1).options.headers["x-api-key"], undefined);
});

test("the service account is described only while the identifiers are missing", async () => {
  const jwt = `h.${Buffer.from(JSON.stringify({ email: "a@b.iam", sub: "42" })).toString("base64url")}.s`;
  const fetchImpl = async () => new Response(jwt);
  assert.deepEqual(await describeClaudeIdentity({ env: { K_SERVICE: "site" }, fetchImpl, defaults: {} }), { email: "a@b.iam", sub: "42" });
  assert.equal(await describeClaudeIdentity({ env, fetchImpl }), null);
});
