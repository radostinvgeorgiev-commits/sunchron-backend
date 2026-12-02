import assert from "node:assert/strict";
import test from "node:test";

import {
  isEntraExternalIdConfigured,
  resolveAuthBackend,
} from "../src/config/authBackend.js";
import { createEntraExternalIdClient } from "../src/services/entraExternalIdService.js";
import {
  createAuthClient,
  isUserAuthConfigured,
} from "../src/services/userAuthService.js";
import {
  isProviderSignInEnabled,
  providerCallbackUri,
} from "../src/services/providerSignInService.js";

const env = {
  NODE_ENV: "production",
  AUTH_BACKEND: "entra-external-id",
  ENTRA_EXTERNAL_AUTHORITY:
    "https://novarium.ciamlogin.com/11111111-2222-3333-8444-555555555555/v2.0",
  ENTRA_EXTERNAL_CLIENT_ID: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  USER_SESSION_ENCRYPTION_KEY: "a-long-test-session-key",
  USER_REGISTRATION_MODE: "public",
};
const metadata = {
  authorization_endpoint:
    "https://novarium.ciamlogin.com/11111111-2222-3333-8444-555555555555/oauth2/v2.0/authorize",
  token_endpoint:
    "https://novarium.ciamlogin.com/11111111-2222-3333-8444-555555555555/oauth2/v2.0/token",
  jwks_uri:
    "https://novarium.ciamlogin.com/11111111-2222-3333-8444-555555555555/discovery/v2.0/keys",
  issuer:
    "https://novarium.ciamlogin.com/11111111-2222-3333-8444-555555555555/v2.0",
};

test("Entra External ID is explicit and Microsoft sign-in is enabled", () => {
  assert.equal(resolveAuthBackend(env), "entra-external-id");
  assert.equal(isEntraExternalIdConfigured(env), true);
  assert.equal(isUserAuthConfigured(env), true);
  assert.equal(isProviderSignInEnabled("microsoft", env), true);
  assert.equal(createAuthClient(env).provider, "entra-external-id");
});

test("Entra uses PKCE, encrypted state, nonce and a rotating refresh token", async () => {
  let nonce = "";
  let tokenRequest;
  const client = createEntraExternalIdClient({
    env,
    metadata,
    now: () => 1_700_000_000_000,
    verifyIdToken: async (token) => {
      assert.equal(token, "entra-id-token");
      return {
        oid: "entra-user-1",
        tid: "11111111-2222-3333-8444-555555555555",
        name: "Тестов потребител",
        email: "person@example.com",
        email_verified: true,
        nonce,
      };
    },
    fetchImpl: async (url, options) => {
      tokenRequest = {
        url: String(url),
        body: new URLSearchParams(await options.body),
      };
      return new Response(
        JSON.stringify({
          id_token: "entra-id-token",
          refresh_token: "entra-refresh-token",
          expires_in: 3600,
          token_type: "Bearer",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  });
  const start = await client.auth.createProviderAuthUri({
    continueUri: providerCallbackUri("microsoft", env),
    scopes: ["openid"],
  });
  assert.equal(start.error, null);
  const authUri = new URL(start.data.authUri);
  nonce = authUri.searchParams.get("nonce");
  assert.equal(authUri.searchParams.get("code_challenge_method"), "S256");
  assert.ok(authUri.searchParams.get("code_challenge"));
  assert.match(start.data.sessionId, /^[A-Za-z0-9_-]+$/u);
  assert.ok(!start.data.sessionId.includes("verifier"));

  const callback = new URL(start.data.authUri);
  const state = callback.searchParams.get("state");
  const finish = await client.auth.signInWithProviderRedirect({
    requestUri: `${providerCallbackUri("microsoft", env)}?code=one-time-code&state=${state}`,
    sessionId: start.data.sessionId,
  });
  assert.equal(finish.error, null);
  assert.equal(finish.data.user.id, "entra-user-1");
  assert.equal(finish.data.user.authProvider, "entra-external-id");
  assert.equal(finish.data.session.refresh_token, "entra-refresh-token");
  assert.equal(tokenRequest.url, metadata.token_endpoint);
  assert.equal(tokenRequest.body.get("grant_type"), "authorization_code");
  assert.ok(tokenRequest.body.get("code_verifier"));
  assert.equal(tokenRequest.body.get("client_secret"), null);
});

test("a changed Entra OAuth state is rejected before token exchange", async () => {
  let requests = 0;
  const client = createEntraExternalIdClient({
    env,
    metadata,
    now: () => 1_700_000_000_000,
    verifyIdToken: async () => ({}),
    fetchImpl: async () => {
      requests++;
      return new Response("{}", { status: 500 });
    },
  });
  const start = await client.auth.createProviderAuthUri({
    continueUri: providerCallbackUri("microsoft", env),
  });
  const finish = await client.auth.signInWithProviderRedirect({
    requestUri: `${providerCallbackUri("microsoft", env)}?code=x&state=changed`,
    sessionId: start.data.sessionId,
  });
  assert.equal(finish.data, null);
  assert.equal(finish.error.code, "ENTRA_EXTERNAL_ID_STATE_INVALID");
  assert.equal(requests, 0);
});
