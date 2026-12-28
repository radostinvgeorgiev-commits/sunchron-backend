import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createMcpRequestHandler } from "../src/services/mcpReadService.js";
import { LEGACY_MCP_TOOL_NAMES, renameLegacyMcpTools } from "../src/routes/mcpRouter.js";
import {
  MCP_READ_SCOPE, createMcpAuthorizationCode, exchangeMcpAuthorizationCode,
  verifyMcpAccessToken, validateMcpAuthorizationRequest, requiredScopesForMcpTool,
  resetMcpOAuthStateForTests,
} from "../src/services/mcpOAuthService.js";

const env = { NODE_ENV: "test", PERSISTENCE_BACKEND: "local", MCP_ACCESS_TOKEN: "fixture-oauth-secret-more-than-32-characters", MCP_RESOURCE_URL: "https://novariumai.com/mcp" };
const client_id = "https://chatgpt.com/oauth/synchron/client.json";
const redirect_uri = "https://chatgpt.com/connector/oauth/test-callback";
const verifier = "v".repeat(64);
const ownerProjectTools = ["get_github_overview", "get_github_file", "get_google_cloud_project_diagnostics", "run_novarium_self_test", "run_ai_core_self_test"];

test("a real verified member read grant retains own memory but cannot call owner project reads or self-test over MCP", async t => {
  resetMcpOAuthStateForTests(); t.after(resetMcpOAuthStateForTests);
  const external = [];
  t.mock.method(globalThis, "fetch", async url => { external.push(String(url)); throw new Error("Blocked non-fixture request"); });
  const request = await validateMcpAuthorizationRequest({
    response_type: "code", client_id, redirect_uri, state: "state-fixture",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
    resource: env.MCP_RESOURCE_URL, scope: MCP_READ_SCOPE,
  }, { env, fetchImpl: async url => {
    assert.equal(url, client_id);
    return Response.json({ client_id, client_name: "fixture", redirect_uris: [redirect_uri], token_endpoint_auth_method: "none" });
  } });
  const code = createMcpAuthorizationCode(request, { id: "fixture-member", memoryOwnerId: "identity-platform:fixture-member", role: "member" }, env);
  const token = await exchangeMcpAuthorizationCode({ grant_type: "authorization_code", code, client_id, redirect_uri, code_verifier: verifier, resource: env.MCP_RESOURCE_URL }, env);
  const ownMemory = [];
  const handle = createMcpRequestHandler({
    audit: async () => {}, toolState: async () => "on",
    gmailExposure: () => ({ guardCall: async (_owner, run) => run() }),
    listMemories: async input => { ownMemory.push(input); return [{ fact: "Synthetic own memory" }]; },
  });
  let id = 0;
  for (const requestedName of ownerProjectTools) {
    const body = { jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: requestedName, arguments: requestedName === "get_github_file" ? { path: "README.md" } : {} } };
    let normalized = false;
    renameLegacyMcpTools(LEGACY_MCP_TOOL_NAMES)({ body }, {}, () => { normalized = true; });
    assert.equal(normalized, true);
    if (requestedName === "run_ai_core_self_test") assert.equal(body.params.name, "run_novarium_self_test");
    const required = requiredScopesForMcpTool(body.params.name);
    assert.deepEqual(required, [MCP_READ_SCOPE], "existing OAuth grant not expanded or changed");
    const identity = verifyMcpAccessToken(`Bearer ${token.access_token}`, required, env);
    assert.equal(identity.role, "member");
    const result = await handle(body, identity.memoryOwnerId, identity);
    assert.equal(result.error?.code, -32602);
    assert.match(result.error?.message, /само за собственика/u);
    assert.equal(result.result, undefined);
  }
  const identity = verifyMcpAccessToken(`Bearer ${token.access_token}`, [MCP_READ_SCOPE], env);
  const own = await handle({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: "get_personal_context", arguments: {} } }, identity.memoryOwnerId, identity);
  assert.equal(own.result.structuredContent.items[0].fact, "Synthetic own memory");
  assert.deepEqual(ownMemory, [{ scope: "personal", ownerId: identity.memoryOwnerId }]);
  assert.deepEqual(external, []);
});
