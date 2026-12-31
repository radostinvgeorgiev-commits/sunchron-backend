import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import express from "express";
import request from "supertest";
import { createMcpOAuthRouter } from "../src/routes/mcpOAuthRouter.js";
import {
  ANTIGRAVITY_APP_CALLBACK,
  ANTIGRAVITY_CLIENT_ID,
  assertMcpGrantActive,
  CLAUDE_CALLBACK,
  CLAUDE_CLIENT_ID,
  createMcpAuthorizationCode,
  createMcpConsentToken,
  exchangeMcpAuthorizationCode,
  exchangeMcpRefreshToken,
  resetMcpOAuthStateForTests,
  revokeMcpGrants,
  validateMcpAuthorizationRequest,
  verifyMcpAccessToken,
} from "../src/services/mcpOAuthService.js";

const clientId = "synchron-gemini-cli";
const callback = "http://127.0.0.1:7777/oauth/callback";
const verifier = "g".repeat(64);
const owner = {
  id: "google-test-owner",
  memoryOwnerId: "google-test-memory",
  role: "owner",
};
const registered = {
  client_id: clientId,
  client_name: "Gemini CLI",
  redirect_uris: [callback],
  scope: "synchron:read synchron:google.read offline_access",
};
const env = {
  MCP_ACCESS_TOKEN:
    "isolated-google-oauth-test-secret-longer-than-32-characters",
  MCP_RESOURCE_URL: "https://novariumai.com/mcp",
  MCP_GOOGLE_OAUTH_CLIENTS: JSON.stringify([registered]),
};
function input(overrides = {}) {
  return {
    response_type: "code",
    client_id: clientId,
    redirect_uri: callback,
    state: "google-state",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: env.MCP_RESOURCE_URL,
    scope: "synchron:read",
    ...overrides,
  };
}
const noFetch = () => {
  throw new Error("Native client must not fetch remote metadata");
};
test.beforeEach(() => resetMcpOAuthStateForTests());

test("registered Google native client completes PKCE and preserves owner identity", async () => {
  const validated = await validateMcpAuthorizationRequest(input(), {
    env,
    fetchImpl: noFetch,
  });
  const code = createMcpAuthorizationCode(validated, owner, env);
  const token = await exchangeMcpAuthorizationCode(
    {
      grant_type: "authorization_code",
      code,
      client_id: clientId,
      redirect_uri: callback,
      code_verifier: verifier,
      resource: env.MCP_RESOURCE_URL,
    },
    env,
  );
  const identity = verifyMcpAccessToken(
    `Bearer ${token.access_token}`,
    ["synchron:read"],
    env,
  );
  assert.equal(identity.id, owner.id);
  assert.equal(identity.memoryOwnerId, owner.memoryOwnerId);
  assert.equal(identity.clientId, clientId);
  await assertMcpGrantActive(identity, { env, client: null });
  await assert.rejects(
    exchangeMcpRefreshToken(
      {
        grant_type: "refresh_token",
        refresh_token: token.refresh_token,
        client_id: "synchron-antigravity",
        resource: env.MCP_RESOURCE_URL,
      },
      env,
    ),
  );
  assert.throws(() =>
    verifyMcpAccessToken(
      `Bearer ${token.access_token}`,
      ["synchron:github.write"],
      env,
    ),
  );
});

test("Google native clients fail closed without an exact operator registration", async () => {
  for (const raw of [
    undefined,
    "[]",
    "{}",
    "bad-json",
    JSON.stringify([registered, registered]),
  ]) {
    await assert.rejects(
      validateMcpAuthorizationRequest(input(), {
        env: { ...env, MCP_GOOGLE_OAUTH_CLIENTS: raw },
        fetchImpl: noFetch,
      }),
      (error) => error.code === "invalid_client",
    );
  }
  for (const redirect_uri of [
    "http://127.0.0.1:7778/oauth/callback",
    "http://localhost:7777/oauth/callback",
    "http://127.0.0.1.evil.example:7777/oauth/callback",
    `${callback}?x=1`,
    `${callback}#fragment`,
    "https://attacker.example/oauth/callback",
  ]) {
    await assert.rejects(
      validateMcpAuthorizationRequest(input({ redirect_uri }), {
        env,
        fetchImpl: noFetch,
      }),
      (error) => error.code === "invalid_client",
    );
  }
});

test("invalid native registration callbacks are rejected even when exactly requested", async () => {
  for (const uri of [
    "http://attacker.example:7777/oauth/callback",
    `${callback}?x=1`,
    "https://user:password@example.com/oauth/callback",
    "https://example.com/not-a-callback",
    `${callback}#x`,
  ]) {
    const invalidEnv = {
      ...env,
      MCP_GOOGLE_OAUTH_CLIENTS: JSON.stringify([
        { ...registered, redirect_uris: [uri] },
      ]),
    };
    await assert.rejects(
      validateMcpAuthorizationRequest(input({ redirect_uri: uri }), {
        env: invalidEnv,
        fetchImpl: noFetch,
      }),
    );
  }
});

test("Google scope and PKCE restrictions remain enforced", async () => {
  await assert.rejects(
    validateMcpAuthorizationRequest(
      input({ resource: "https://attacker.example/mcp" }),
      { env, fetchImpl: noFetch },
    ),
    (error) => error.code === "invalid_target",
  );
  await assert.rejects(
    validateMcpAuthorizationRequest(input({ scope: "synchron:github.write" }), {
      env,
      fetchImpl: noFetch,
    }),
    (error) => error.code === "invalid_scope",
  );
  await assert.rejects(
    validateMcpAuthorizationRequest(input({ code_challenge_method: "plain" }), {
      env,
      fetchImpl: noFetch,
    }),
  );
  const validated = await validateMcpAuthorizationRequest(
    input({ scope: "synchron:google.read" }),
    { env, fetchImpl: noFetch },
  );
  assert.throws(
    () =>
      createMcpAuthorizationCode(validated, { ...owner, role: "user" }, env),
    (error) => error.code === "access_denied",
  );
  const code = createMcpAuthorizationCode(validated, owner, env);
  await assert.rejects(
    exchangeMcpAuthorizationCode(
      {
        grant_type: "authorization_code",
        code,
        client_id: clientId,
        redirect_uri: callback,
        code_verifier: "x".repeat(64),
        resource: env.MCP_RESOURCE_URL,
      },
      env,
    ),
  );
});

test("malformed Google configuration cannot disable the existing ChatGPT login", async () => {
  const chatId = "https://chatgpt.com/oauth/synchron/client.json";
  const chatCallback = "https://chatgpt.com/connector/oauth/test-callback";
  const validated = await validateMcpAuthorizationRequest(
    input({ client_id: chatId, redirect_uri: chatCallback }),
    {
      env: { ...env, MCP_GOOGLE_OAUTH_CLIENTS: "bad-json" },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            client_id: chatId,
            client_name: "ChatGPT",
            redirect_uris: [chatCallback],
            token_endpoint_auth_method: "none",
          }),
        ),
    },
  );
  assert.equal(validated.clientId, chatId);
  assert.equal(validated.redirectUri, chatCallback);
});

test("Google grant revocation leaves the owner's ChatGPT grant active", async () => {
  const chatId = "https://chatgpt.com/oauth/synchron/client.json";
  const chatCallback = "https://chatgpt.com/connector/oauth/test-callback";
  const identities = [];
  for (const [id, uri] of [
    [clientId, callback],
    [chatId, chatCallback],
  ]) {
    const validated = await validateMcpAuthorizationRequest(
      input({ client_id: id, redirect_uri: uri }),
      {
        env,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              client_id: chatId,
              client_name: "ChatGPT",
              redirect_uris: [chatCallback],
              token_endpoint_auth_method: "none",
            }),
            { status: 200 },
          ),
      },
    );
    const code = createMcpAuthorizationCode(validated, owner, env);
    const token = await exchangeMcpAuthorizationCode(
      {
        grant_type: "authorization_code",
        code,
        client_id: id,
        redirect_uri: uri,
        code_verifier: verifier,
        resource: env.MCP_RESOURCE_URL,
      },
      env,
    );
    identities.push(
      verifyMcpAccessToken(
        `Bearer ${token.access_token}`,
        ["synchron:read"],
        env,
      ),
    );
  }
  assert.notEqual(identities[0].grantId, identities[1].grantId);
  await revokeMcpGrants({
    subject: owner.id,
    grantId: identities[0].grantId,
    env,
    client: null,
  });
  await assert.rejects(
    assertMcpGrantActive(identities[0], { env, client: null }),
  );
  await assertMcpGrantActive(identities[1], { env, client: null });
});

test("real Google consent route labels the client, binds callback CSP, and exchanges the code", async () => {
  const previous = Object.fromEntries(
    Object.keys(env).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, env);
  try {
    const app = express();
    app.use(createMcpOAuthRouter({ resolveIdentity: async () => owner }));
    const consent = await request(app)
      .get("/oauth/authorize")
      .query(input())
      .expect(200);
    assert.match(consent.text, /Свързване на Gemini CLI със NovariumAI/u);
    assert.match(
      consent.headers["content-security-policy"],
      /http:\/\/127\.0\.0\.1:7777/u,
    );
    assert.doesNotMatch(consent.headers["content-security-policy"], /\*/u);
    const consentToken = consent.text.match(
      /name="consent_token" value="([^"]+)"/u,
    )?.[1];
    assert.ok(consentToken);
    const approved = await request(app)
      .post("/oauth/authorize")
      .type("form")
      .send({ consent_token: consentToken, decision: "allow" })
      .expect(302);
    const target = new URL(approved.headers.location);
    assert.equal(target.origin + target.pathname, callback);
    assert.equal(target.searchParams.get("state"), "google-state");
    assert.match(
      approved.headers["content-security-policy"],
      /http:\/\/127\.0\.0\.1:7777/u,
    );
    const token = await request(app)
      .post("/oauth/token")
      .type("form")
      .send({
        grant_type: "authorization_code",
        code: target.searchParams.get("code"),
        client_id: clientId,
        redirect_uri: callback,
        code_verifier: verifier,
        resource: env.MCP_RESOURCE_URL,
      })
      .expect(200);
    assert.equal(token.body.token_type, "Bearer");
    const denied = await request(app)
      .get("/oauth/authorize")
      .query(input({ redirect_uri: "https://evil.example/oauth/callback" }))
      .expect(400);
    assert.doesNotMatch(
      denied.headers["content-security-policy"],
      /evil\.example/u,
    );
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

const antigravityRegistered = {
  client_id: ANTIGRAVITY_CLIENT_ID,
  client_name: "Antigravity",
  redirect_uris: [ANTIGRAVITY_APP_CALLBACK],
  scope: "synchron:read offline_access",
};
const antigravityEnv = {
  MCP_ACCESS_TOKEN:
    "isolated-antigravity-oauth-test-secret-longer-than-32-chars",
  MCP_RESOURCE_URL: "https://cloudaicore.com/mcp",
  MCP_ISSUER_URL: "https://cloudaicore.com",
  MCP_CLAUDE_OAUTH_ENABLED: "true",
  MCP_GOOGLE_OAUTH_CLIENTS: JSON.stringify([registered, antigravityRegistered]),
};
function antigravityInput(overrides = {}) {
  return {
    response_type: "code",
    client_id: ANTIGRAVITY_CLIENT_ID,
    redirect_uri: ANTIGRAVITY_APP_CALLBACK,
    state: "antigravity-state",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: "https://novariumai.com/mcp",
    scope: "synchron:read offline_access",
    ...overrides,
  };
}

test("Antigravity exact callback is accepted only for synchron-antigravity and rejected for Gemini CLI", async () => {
  const validated = await validateMcpAuthorizationRequest(antigravityInput(), {
    env: antigravityEnv,
    fetchImpl: noFetch,
  });
  assert.equal(validated.clientId, ANTIGRAVITY_CLIENT_ID);
  assert.equal(validated.redirectUri, ANTIGRAVITY_APP_CALLBACK);
  assert.equal(validated.resource, "https://novariumai.com/mcp");
  assert.deepEqual(validated.scopes, ["synchron:read", "offline_access"]);

  // Exact Antigravity callback must remain rejected for synchron-gemini-cli.
  const geminiWithAntigravityCallback = {
    ...antigravityEnv,
    MCP_GOOGLE_OAUTH_CLIENTS: JSON.stringify([
      { ...registered, redirect_uris: [ANTIGRAVITY_APP_CALLBACK] },
      antigravityRegistered,
    ]),
  };
  await assert.rejects(
    validateMcpAuthorizationRequest(
      antigravityInput({ client_id: clientId }),
      { env: geminiWithAntigravityCallback, fetchImpl: noFetch },
    ),
    (error) => error.code === "invalid_client",
  );
});

test("Antigravity rejects non-exact callbacks including Remote Agents, http, port, query, hash, credentials, slash, and subdomains", async () => {
  for (const uri of [
    "http://antigravity.google/oauth-callback",
    "https://antigravity.google:8443/oauth-callback",
    `${ANTIGRAVITY_APP_CALLBACK}?x=1`,
    `${ANTIGRAVITY_APP_CALLBACK}#fragment`,
    "https://user:pass@antigravity.google/oauth-callback",
    `${ANTIGRAVITY_APP_CALLBACK}/`,
    "https://attacker.example/oauth-callback",
    "https://sub.antigravity.google/oauth-callback",
    "https://antigravity.google.com/oauth/callback",
    "https://antigravity.google/oauth/callback",
  ]) {
    const strictEnv = {
      ...antigravityEnv,
      MCP_GOOGLE_OAUTH_CLIENTS: JSON.stringify([
        registered,
        { ...antigravityRegistered, redirect_uris: [uri] },
      ]),
    };
    await assert.rejects(
      validateMcpAuthorizationRequest(
        antigravityInput({ redirect_uri: uri }),
        { env: strictEnv, fetchImpl: noFetch },
      ),
      (error) => error.code === "invalid_client",
      `Expected rejection for callback: ${uri}`,
    );
  }
});

test("Antigravity and Gemini CLI coexist; malformed sibling does not break the valid one; 3 entries and duplicate IDs fail", async () => {
  const validBoth = await Promise.all([
    validateMcpAuthorizationRequest(antigravityInput(), {
      env: antigravityEnv,
      fetchImpl: noFetch,
    }),
    validateMcpAuthorizationRequest(
      input({ resource: "https://cloudaicore.com/mcp" }),
      { env: antigravityEnv, fetchImpl: noFetch },
    ),
  ]);
  assert.equal(validBoth[0].clientId, ANTIGRAVITY_CLIENT_ID);
  assert.equal(validBoth[1].clientId, clientId);

  // Bad Antigravity entry must not break Gemini CLI.
  const badAntigravityEnv = {
    ...antigravityEnv,
    MCP_GOOGLE_OAUTH_CLIENTS: JSON.stringify([
      registered,
      {
        ...antigravityRegistered,
        redirect_uris: ["https://evil.example/oauth-callback"],
      },
    ]),
  };
  await assert.rejects(
    validateMcpAuthorizationRequest(antigravityInput(), {
      env: badAntigravityEnv,
      fetchImpl: noFetch,
    }),
    (error) => error.code === "invalid_client",
  );
  const geminiOk = await validateMcpAuthorizationRequest(
    input({ resource: "https://cloudaicore.com/mcp" }),
    { env: badAntigravityEnv, fetchImpl: noFetch },
  );
  assert.equal(geminiOk.clientId, clientId);

  // Three entries and duplicate client_id must fail closed for both.
  for (const list of [
    [registered, antigravityRegistered, { ...registered }],
    [antigravityRegistered, antigravityRegistered],
  ]) {
    const invalidListEnv = {
      ...antigravityEnv,
      MCP_GOOGLE_OAUTH_CLIENTS: JSON.stringify(list),
    };
    await assert.rejects(
      validateMcpAuthorizationRequest(antigravityInput(), {
        env: invalidListEnv,
        fetchImpl: noFetch,
      }),
      (error) => error.code === "invalid_client",
    );
    await assert.rejects(
      validateMcpAuthorizationRequest(
        input({ resource: "https://cloudaicore.com/mcp" }),
        { env: invalidListEnv, fetchImpl: noFetch },
      ),
      (error) => error.code === "invalid_client",
    );
  }
});

test("Antigravity enforces PKCE S256 without secret, allowed resources, cross-host issuer, and scope boundaries", async () => {
  // Both allowed resources pass with issuer cloudaicore.com.
  for (const resource of [
    "https://novariumai.com/mcp",
    "https://cloudaicore.com/mcp",
  ]) {
    const validated = await validateMcpAuthorizationRequest(
      antigravityInput({ resource }),
      { env: antigravityEnv, fetchImpl: noFetch },
    );
    assert.equal(validated.resource, resource);
  }
  // Missing, trailing-slash, or foreign resource fail.
  for (const resource of [
    "",
    "https://novariumai.com/mcp/",
    "https://attacker.example/mcp",
  ]) {
    await assert.rejects(
      validateMcpAuthorizationRequest(antigravityInput({ resource }), {
        env: antigravityEnv,
        fetchImpl: noFetch,
      }),
      (error) => error.code === "invalid_target",
    );
  }
  // Missing PKCE or plain fail.
  for (const overrides of [
    { code_challenge: "", code_challenge_method: "" },
    { code_challenge_method: "plain" },
  ]) {
    await assert.rejects(
      validateMcpAuthorizationRequest(antigravityInput(overrides), {
        env: antigravityEnv,
        fetchImpl: noFetch,
      }),
    );
  }
  // Write/extra/full scopes are refused and never issued outside registration.
  for (const scope of [
    "synchron:github.write",
    "synchron:google.read",
    "synchron:memory.write",
    "synchron:read synchron:agent.chat synchron:memory.write synchron:tasks.write synchron:github.write synchron:google.read synchron:google.write synchron:audit.read synchron:infrastructure.write synchron:media.write offline_access",
  ]) {
    await assert.rejects(
      validateMcpAuthorizationRequest(antigravityInput({ scope }), {
        env: antigravityEnv,
        fetchImpl: noFetch,
      }),
      (error) => error.code === "invalid_scope",
    );
  }
  // Wrong verifier and mismatched resource at exchange fail.
  const validated = await validateMcpAuthorizationRequest(antigravityInput(), {
    env: antigravityEnv,
    fetchImpl: noFetch,
  });
  const code = createMcpAuthorizationCode(validated, owner, antigravityEnv);
  await assert.rejects(
    exchangeMcpAuthorizationCode(
      {
        grant_type: "authorization_code",
        code,
        client_id: ANTIGRAVITY_CLIENT_ID,
        redirect_uri: ANTIGRAVITY_APP_CALLBACK,
        code_verifier: "x".repeat(64),
        resource: "https://novariumai.com/mcp",
      },
      antigravityEnv,
    ),
    (error) => error.code === "invalid_grant",
  );
  await assert.rejects(
    exchangeMcpAuthorizationCode(
      {
        grant_type: "authorization_code",
        code,
        client_id: ANTIGRAVITY_CLIENT_ID,
        redirect_uri: ANTIGRAVITY_APP_CALLBACK,
        code_verifier: verifier,
        resource: "https://cloudaicore.com/mcp",
      },
      antigravityEnv,
    ),
    (error) => error.code === "invalid_grant",
  );
  // Token minted for novariumai.com/mcp is rejected when checked for cloudaicore.com/mcp.
  const token = await exchangeMcpAuthorizationCode(
    {
      grant_type: "authorization_code",
      code,
      client_id: ANTIGRAVITY_CLIENT_ID,
      redirect_uri: ANTIGRAVITY_APP_CALLBACK,
      code_verifier: verifier,
      resource: "https://novariumai.com/mcp",
    },
    antigravityEnv,
  );
  assert.throws(
    () =>
      verifyMcpAccessToken(
        `Bearer ${token.access_token}`,
        ["synchron:read"],
        antigravityEnv,
        { expectedResource: "https://cloudaicore.com/mcp" },
      ),
    (error) => error.code === "invalid_token",
  );
  // Write scope on read-only Antigravity token returns 403 insufficient_scope.
  assert.throws(
    () =>
      verifyMcpAccessToken(
        `Bearer ${token.access_token}`,
        ["synchron:github.write"],
        antigravityEnv,
        { expectedResource: "https://novariumai.com/mcp" },
      ),
    (error) => error.status === 403 && error.code === "insufficient_scope",
  );
});

test("Antigravity is owner-only at consent, code creation, and OAuth authorize route", async () => {
  const validated = await validateMcpAuthorizationRequest(antigravityInput(), {
    env: antigravityEnv,
    fetchImpl: noFetch,
  });
  for (const role of ["member", "tester"]) {
    const nonOwner = {
      id: `${role}-user`,
      memoryOwnerId: `${role}-memory`,
      role,
    };
    assert.throws(
      () => createMcpConsentToken(validated, nonOwner, antigravityEnv),
      (error) => error.status === 403 && error.code === "access_denied",
    );
    assert.throws(
      () => createMcpAuthorizationCode(validated, nonOwner, antigravityEnv),
      (error) => error.status === 403 && error.code === "access_denied",
    );
  }
  const previous = Object.fromEntries(
    Object.keys(antigravityEnv).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, antigravityEnv);
  try {
    for (const role of ["member", "tester"]) {
      const app = express();
      app.use(
        createMcpOAuthRouter({
          resolveIdentity: async () => ({
            id: `${role}-user`,
            memoryOwnerId: `${role}-memory`,
            role,
          }),
        }),
      );
      await request(app)
        .get("/oauth/authorize")
        .query(antigravityInput())
        .expect(403);
    }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("Antigravity refresh rotation works and selective revocation isolates ChatGPT, Claude, and Gemini CLI", async () => {
  const chatId = "https://chatgpt.com/oauth/synchron/client.json";
  const chatCallback = "https://chatgpt.com/connector/oauth/test-callback";
  const fetchChat = async () =>
    new Response(
      JSON.stringify({
        client_id: chatId,
        client_name: "ChatGPT",
        redirect_uris: [chatCallback],
        token_endpoint_auth_method: "none",
      }),
      { status: 200 },
    );

  const specs = [
    [
      ANTIGRAVITY_CLIENT_ID,
      ANTIGRAVITY_APP_CALLBACK,
      antigravityInput(),
      "https://novariumai.com/mcp",
    ],
    [
      clientId,
      callback,
      input({ resource: "https://cloudaicore.com/mcp" }),
      "https://cloudaicore.com/mcp",
    ],
    [
      chatId,
      chatCallback,
      input({
        client_id: chatId,
        redirect_uri: chatCallback,
        resource: "https://cloudaicore.com/mcp",
      }),
      "https://cloudaicore.com/mcp",
    ],
    [
      CLAUDE_CLIENT_ID,
      CLAUDE_CALLBACK,
      input({
        client_id: CLAUDE_CLIENT_ID,
        redirect_uri: CLAUDE_CALLBACK,
        resource: "https://cloudaicore.com/mcp",
      }),
      "https://cloudaicore.com/mcp",
    ],
  ];

  const issued = [];
  for (const [id, uri, reqInput, resource] of specs) {
    const validated = await validateMcpAuthorizationRequest(reqInput, {
      env: antigravityEnv,
      fetchImpl: fetchChat,
    });
    const code = createMcpAuthorizationCode(validated, owner, antigravityEnv);
    const tokens = await exchangeMcpAuthorizationCode(
      {
        grant_type: "authorization_code",
        code,
        client_id: id,
        redirect_uri: uri,
        code_verifier: verifier,
        resource,
      },
      antigravityEnv,
    );
    const identity = verifyMcpAccessToken(
      `Bearer ${tokens.access_token}`,
      ["synchron:read"],
      antigravityEnv,
      { expectedResource: resource },
    );
    issued.push({ id, resource, tokens, identity });
  }

  const ag = issued[0];
  // Rotate refresh token once; old refresh token, foreign client, and missing resource fail.
  const rotated = await exchangeMcpRefreshToken(
    {
      grant_type: "refresh_token",
      refresh_token: ag.tokens.refresh_token,
      client_id: ANTIGRAVITY_CLIENT_ID,
      resource: ag.resource,
    },
    antigravityEnv,
  );
  assert.ok(rotated.access_token);
  assert.ok(rotated.refresh_token);
  assert.notEqual(rotated.refresh_token, ag.tokens.refresh_token);
  await assert.rejects(
    exchangeMcpRefreshToken(
      {
        grant_type: "refresh_token",
        refresh_token: ag.tokens.refresh_token,
        client_id: ANTIGRAVITY_CLIENT_ID,
        resource: ag.resource,
      },
      antigravityEnv,
    ),
    (error) => error.code === "invalid_grant",
  );
  await assert.rejects(
    exchangeMcpRefreshToken(
      {
        grant_type: "refresh_token",
        refresh_token: rotated.refresh_token,
        client_id: clientId,
        resource: ag.resource,
      },
      antigravityEnv,
    ),
    (error) => error.code === "invalid_grant",
  );
  // Antigravity omits `resource` on refresh_token; it rotates bound to payload.aud.
  const rotatedNoResource = await exchangeMcpRefreshToken(
    {
      grant_type: "refresh_token",
      refresh_token: rotated.refresh_token,
      client_id: ANTIGRAVITY_CLIENT_ID,
    },
    antigravityEnv,
  );
  assert.ok(rotatedNoResource.access_token);
  assert.ok(rotatedNoResource.refresh_token);
  assert.notEqual(rotatedNoResource.refresh_token, rotated.refresh_token);
  const noResourceIdentity = verifyMcpAccessToken(
    `Bearer ${rotatedNoResource.access_token}`,
    ["synchron:read"],
    antigravityEnv,
    { expectedResource: "https://novariumai.com/mcp" },
  );
  assert.equal(noResourceIdentity.clientId, ANTIGRAVITY_CLIENT_ID);
  assert.equal(noResourceIdentity.grantId, ag.identity.grantId);
  assert.throws(
    () =>
      verifyMcpAccessToken(
        `Bearer ${rotatedNoResource.access_token}`,
        ["synchron:read"],
        antigravityEnv,
        { expectedResource: "https://cloudaicore.com/mcp" },
      ),
    (error) => error.code === "invalid_token",
  );

  // Revoking only Antigravity kills its access and refresh while siblings survive.
  await revokeMcpGrants({
    subject: owner.id,
    grantId: ag.identity.grantId,
    env: antigravityEnv,
    client: null,
  });
  await assert.rejects(
    assertMcpGrantActive(ag.identity, { env: antigravityEnv, client: null }),
  );
  await assert.rejects(
    exchangeMcpRefreshToken(
      {
        grant_type: "refresh_token",
        refresh_token: rotatedNoResource.refresh_token,
        client_id: ANTIGRAVITY_CLIENT_ID,
        resource: ag.resource,
      },
      antigravityEnv,
    ),
    (error) => error.code === "invalid_grant",
  );
  for (const sibling of issued.slice(1)) {
    await assertMcpGrantActive(sibling.identity, {
      env: antigravityEnv,
      client: null,
    });
  }
});

test("refresh without resource is allowed only for Antigravity, keeps strict checks, and logs safe categories", async () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args);

  const chatId = "https://chatgpt.com/oauth/synchron/client.json";
  const chatCallback = "https://chatgpt.com/connector/oauth/test-callback";
  const fetchChat = async () =>
    new Response(
      JSON.stringify({
        client_id: chatId,
        client_name: "ChatGPT",
        redirect_uris: [chatCallback],
        token_endpoint_auth_method: "none",
      }),
      { status: 200 },
    );

  async function issueFor(id, uri, reqInput, resource) {
    const validated = await validateMcpAuthorizationRequest(reqInput, {
      env: antigravityEnv,
      fetchImpl: fetchChat,
    });
    const code = createMcpAuthorizationCode(validated, owner, antigravityEnv);
    return exchangeMcpAuthorizationCode(
      {
        grant_type: "authorization_code",
        code,
        client_id: id,
        redirect_uri: uri,
        code_verifier: verifier,
        resource,
      },
      antigravityEnv,
    );
  }

  const secretSamples = [];
  const origNow = Date.now;
  try {
    // 1. Present-but-invalid `resource` values still fail for Antigravity.
    for (const badResource of [
      "",
      "   ",
      null,
      "https://novariumai.com/mcp/",
      "https://cloudaicore.com/mcp",
      "https://evil.example/mcp",
    ]) {
      const issued = await issueFor(
        ANTIGRAVITY_CLIENT_ID,
        ANTIGRAVITY_APP_CALLBACK,
        antigravityInput(),
        "https://novariumai.com/mcp",
      );
      secretSamples.push(issued.refresh_token, issued.access_token);
      warnings.length = 0;
      await assert.rejects(
        exchangeMcpRefreshToken(
          {
            grant_type: "refresh_token",
            refresh_token: issued.refresh_token,
            client_id: ANTIGRAVITY_CLIENT_ID,
            resource: badResource,
          },
          antigravityEnv,
        ),
        (error) => error.status === 400 && error.code === "invalid_grant",
      );
      assert.deepEqual(warnings, [
        [
          "[MCP OAuth] refresh rejected",
          { reason: "resource_mismatch", clientKind: "antigravity" },
        ],
      ]);
    }

    // 2. Omitted or wrong client_id still fails for Antigravity.
    const agClientCheck = await issueFor(
      ANTIGRAVITY_CLIENT_ID,
      ANTIGRAVITY_APP_CALLBACK,
      antigravityInput(),
      "https://novariumai.com/mcp",
    );
    secretSamples.push(agClientCheck.refresh_token, agClientCheck.access_token);
    warnings.length = 0;
    await assert.rejects(
      exchangeMcpRefreshToken(
        {
          grant_type: "refresh_token",
          refresh_token: agClientCheck.refresh_token,
        },
        antigravityEnv,
      ),
      (error) => error.status === 400 && error.code === "invalid_grant",
    );
    assert.deepEqual(warnings, [
      [
        "[MCP OAuth] refresh rejected",
        { reason: "client_id_missing", clientKind: "antigravity" },
      ],
    ]);

    warnings.length = 0;
    await assert.rejects(
      exchangeMcpRefreshToken(
        {
          grant_type: "refresh_token",
          refresh_token: agClientCheck.refresh_token,
          client_id: clientId,
        },
        antigravityEnv,
      ),
      (error) => error.status === 400 && error.code === "invalid_grant",
    );
    assert.deepEqual(warnings, [
      [
        "[MCP OAuth] refresh rejected",
        { reason: "client_id_mismatch", clientKind: "antigravity" },
      ],
    ]);

    // 3. Expired, revoked, and concurrent replay still fail for Antigravity.
    const agExpired = await issueFor(
      ANTIGRAVITY_CLIENT_ID,
      ANTIGRAVITY_APP_CALLBACK,
      antigravityInput(),
      "https://novariumai.com/mcp",
    );
    secretSamples.push(agExpired.refresh_token, agExpired.access_token);
    warnings.length = 0;
    Date.now = () => origNow() + 60 * 60 * 24 * 60 * 1000;
    await assert.rejects(
      exchangeMcpRefreshToken(
        {
          grant_type: "refresh_token",
          refresh_token: agExpired.refresh_token,
          client_id: ANTIGRAVITY_CLIENT_ID,
        },
        antigravityEnv,
      ),
      (error) => error.status === 400 && error.code === "invalid_grant",
    );
    Date.now = origNow;
    assert.deepEqual(warnings, [
      [
        "[MCP OAuth] refresh rejected",
        { reason: "expired", clientKind: "antigravity" },
      ],
    ]);

    const agRevoked = await issueFor(
      ANTIGRAVITY_CLIENT_ID,
      ANTIGRAVITY_APP_CALLBACK,
      antigravityInput(),
      "https://novariumai.com/mcp",
    );
    secretSamples.push(agRevoked.refresh_token, agRevoked.access_token);
    const agRevokedId = verifyMcpAccessToken(
      `Bearer ${agRevoked.access_token}`,
      ["synchron:read"],
      antigravityEnv,
      { expectedResource: "https://novariumai.com/mcp" },
    );
    await revokeMcpGrants({
      subject: owner.id,
      grantId: agRevokedId.grantId,
      env: antigravityEnv,
      client: null,
    });
    warnings.length = 0;
    await assert.rejects(
      exchangeMcpRefreshToken(
        {
          grant_type: "refresh_token",
          refresh_token: agRevoked.refresh_token,
          client_id: ANTIGRAVITY_CLIENT_ID,
        },
        antigravityEnv,
      ),
      (error) => error.status === 400 && error.code === "invalid_grant",
    );
    assert.deepEqual(warnings, [
      [
        "[MCP OAuth] refresh rejected",
        { reason: "grant_inactive", clientKind: "antigravity" },
      ],
    ]);

    const agReplay = await issueFor(
      ANTIGRAVITY_CLIENT_ID,
      ANTIGRAVITY_APP_CALLBACK,
      antigravityInput(),
      "https://novariumai.com/mcp",
    );
    secretSamples.push(agReplay.refresh_token, agReplay.access_token);
    warnings.length = 0;
    const settled = await Promise.allSettled([
      exchangeMcpRefreshToken(
        {
          grant_type: "refresh_token",
          refresh_token: agReplay.refresh_token,
          client_id: ANTIGRAVITY_CLIENT_ID,
        },
        antigravityEnv,
      ),
      exchangeMcpRefreshToken(
        {
          grant_type: "refresh_token",
          refresh_token: agReplay.refresh_token,
          client_id: ANTIGRAVITY_CLIENT_ID,
        },
        antigravityEnv,
      ),
    ]);
    assert.equal(settled.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(settled.filter((r) => r.status === "rejected").length, 1);
    assert.equal(
      settled.find((r) => r.status === "rejected").reason.code,
      "invalid_grant",
    );
    assert.deepEqual(warnings, [
      [
        "[MCP OAuth] refresh rejected",
        { reason: "replay_or_consumed", clientKind: "antigravity" },
      ],
    ]);

    // 4. Non-Antigravity clients still fail when `resource` is omitted.
    const siblingCases = [
      [
        clientId,
        callback,
        input({ resource: "https://cloudaicore.com/mcp" }),
        "https://cloudaicore.com/mcp",
        "gemini-cli",
      ],
      [
        chatId,
        chatCallback,
        input({
          client_id: chatId,
          redirect_uri: chatCallback,
          resource: "https://cloudaicore.com/mcp",
        }),
        "https://cloudaicore.com/mcp",
        "openai",
      ],
      [
        CLAUDE_CLIENT_ID,
        CLAUDE_CALLBACK,
        input({
          client_id: CLAUDE_CLIENT_ID,
          redirect_uri: CLAUDE_CALLBACK,
          resource: "https://cloudaicore.com/mcp",
        }),
        "https://cloudaicore.com/mcp",
        "claude",
      ],
    ];
    for (const [id, uri, reqInput, resource, expectedKind] of siblingCases) {
      const issued = await issueFor(id, uri, reqInput, resource);
      secretSamples.push(issued.refresh_token, issued.access_token);
      warnings.length = 0;
      await assert.rejects(
        exchangeMcpRefreshToken(
          {
            grant_type: "refresh_token",
            refresh_token: issued.refresh_token,
            client_id: id,
          },
          antigravityEnv,
        ),
        (error) => error.status === 400 && error.code === "invalid_grant",
      );
      assert.deepEqual(warnings, [
        [
          "[MCP OAuth] refresh rejected",
          { reason: "resource_missing", clientKind: expectedKind },
        ],
      ]);
    }

    // 5. Real HTTP form-encoded /oauth/token without `resource` rotates Antigravity.
    const previous = Object.fromEntries(
      Object.keys(antigravityEnv).map((key) => [key, process.env[key]]),
    );
    Object.assign(process.env, antigravityEnv);
    try {
      const app = express();
      app.use(createMcpOAuthRouter({ resolveIdentity: async () => owner }));
      const issued = await issueFor(
        ANTIGRAVITY_CLIENT_ID,
        ANTIGRAVITY_APP_CALLBACK,
        antigravityInput(),
        "https://novariumai.com/mcp",
      );
      secretSamples.push(issued.refresh_token, issued.access_token);
      const res = await request(app)
        .post("/oauth/token")
        .type("form")
        .send({
          grant_type: "refresh_token",
          refresh_token: issued.refresh_token,
          client_id: ANTIGRAVITY_CLIENT_ID,
        })
        .expect(200);
      assert.ok(res.body.access_token);
      assert.ok(res.body.refresh_token);
      assert.notEqual(res.body.refresh_token, issued.refresh_token);
      const httpIdentity = verifyMcpAccessToken(
        `Bearer ${res.body.access_token}`,
        ["synchron:read"],
        antigravityEnv,
        { expectedResource: "https://novariumai.com/mcp" },
      );
      assert.equal(httpIdentity.clientId, ANTIGRAVITY_CLIENT_ID);

      // Malformed token logs only fixed categories with no secrets or PII.
      warnings.length = 0;
      await request(app)
        .post("/oauth/token")
        .type("form")
        .send({
          grant_type: "refresh_token",
          refresh_token: "not-a-valid-secret-token-value",
          client_id: "untrusted-client-value",
          resource: "https://untrusted.example/mcp",
        })
        .expect(400);
      assert.deepEqual(warnings, [
        [
          "[MCP OAuth] refresh rejected",
          { reason: "decrypt_or_type", clientKind: "unknown" },
        ],
      ]);
      const serialized = JSON.stringify(warnings);
      for (const forbidden of [
        ...secretSamples,
        owner.id,
        "not-a-valid-secret-token-value",
        "untrusted-client-value",
        "untrusted.example",
      ]) {
        assert.equal(serialized.includes(forbidden), false);
      }
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  } finally {
    Date.now = origNow;
    console.warn = originalWarn;
  }
});

test("real Antigravity consent route allows only exact https://antigravity.google origin in CSP", async () => {
  const previous = Object.fromEntries(
    Object.keys(antigravityEnv).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, antigravityEnv);
  try {
    const app = express();
    app.use(createMcpOAuthRouter({ resolveIdentity: async () => owner }));
    const consent = await request(app)
      .get("/oauth/authorize")
      .query(antigravityInput())
      .expect(200);
    assert.match(consent.text, /Свързване на Antigravity със NovariumAI/u);
    assert.match(
      consent.headers["content-security-policy"],
      /form-action 'self' https:\/\/chatgpt\.com https:\/\/antigravity\.google;/u,
    );
    assert.doesNotMatch(consent.headers["content-security-policy"], /\*/u);
    const consentToken = consent.text.match(
      /name="consent_token" value="([^"]+)"/u,
    )?.[1];
    assert.ok(consentToken);
    const approved = await request(app)
      .post("/oauth/authorize")
      .type("form")
      .send({ consent_token: consentToken, decision: "allow" })
      .expect(302);
    const target = new URL(approved.headers.location);
    assert.equal(target.origin + target.pathname, ANTIGRAVITY_APP_CALLBACK);
    assert.equal(target.searchParams.get("state"), "antigravity-state");
    assert.match(
      approved.headers["content-security-policy"],
      /form-action 'self' https:\/\/chatgpt\.com https:\/\/antigravity\.google;/u,
    );
    const token = await request(app)
      .post("/oauth/token")
      .type("form")
      .send({
        grant_type: "authorization_code",
        code: target.searchParams.get("code"),
        client_id: ANTIGRAVITY_CLIENT_ID,
        redirect_uri: ANTIGRAVITY_APP_CALLBACK,
        code_verifier: verifier,
        resource: "https://novariumai.com/mcp",
      })
      .expect(200);
    assert.equal(token.body.token_type, "Bearer");
    assert.equal(token.body.scope, "synchron:read offline_access");
    assert.ok(token.body.refresh_token);

    const denied = await request(app)
      .get("/oauth/authorize")
      .query(
        antigravityInput({
          redirect_uri: "https://antigravity.google.com/oauth/callback",
        }),
      )
      .expect(400);
    assert.doesNotMatch(
      denied.headers["content-security-policy"],
      /antigravity\.google/u,
    );
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
