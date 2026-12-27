import assert from "node:assert/strict";
import test from "node:test";

import { getRepositorySummary } from "../src/services/githubService.js";
import { prepareGitHubChange } from "../src/services/githubActionService.js";
import {
  isGoogleSignInEnabled,
  startGoogleSignIn,
} from "../src/services/googleSignInService.js";
import { createGoogleSignInCallbackHandler } from "../src/routes/userAuthRouter.js";

test("githubService falls back to public read when server GITHUB_TOKEN returns 401", async () => {
  const prevToken = process.env.GITHUB_TOKEN;
  const prevFetch = globalThis.fetch;
  const seenAuth = [];
  process.env.GITHUB_TOKEN = "ghp_expired_token_for_test";
  globalThis.fetch = async (_url, init = {}) => {
    const auth = init.headers?.Authorization || null;
    seenAuth.push(auth);
    if (auth) {
      return { ok: false, status: 401, json: async () => ({ message: "Bad credentials" }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        full_name: "radostinvgeorgiev-commits/sunchron-backend",
        default_branch: "main",
        private: false,
        description: "NovariumAI",
        html_url: "https://github.com/radostinvgeorgiev-commits/sunchron-backend",
      }),
    };
  };
  try {
    const summary = await getRepositorySummary();
    assert.equal(summary.repository, "radostinvgeorgiev-commits/sunchron-backend");
    assert.equal(summary.defaultBranch, "main");
    assert.deepEqual(seenAuth, ["Bearer ghp_expired_token_for_test", null]);

    // Also falls back to public read when a stored personal OAuth token returns 401.
    seenAuth.length = 0;
    const summaryWithExpiredOAuth = await getRepositorySummary(
      "radostinvgeorgiev-commits/sunchron-backend",
      { accessToken: "gho_expired_oauth_token" },
    );
    assert.equal(summaryWithExpiredOAuth.defaultBranch, "main");
    assert.deepEqual(seenAuth, ["Bearer gho_expired_oauth_token", null]);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = prevToken;
  }
});

test("prepareGitHubChange lets a signed-in user write to their own repo branch, never main or owner repo", async () => {
  const fakeCreateConfirmation = async ({ action, resource, params }) => ({
    id: "11111111-1111-4111-8111-111111111111",
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    action,
    resource,
    params,
  });

  const prepared = await prepareGitHubChange(
    {
      ownerId: "user-alice",
      sessionId: "sess-1",
      githubSession: { accessToken: "gho_alice_token", login: "alice" },
      operation: "create_file",
      input: {
        repository: "alice/my-project",
        branch: "feat/hello",
        path: "hello.txt",
        content: "hello world",
        message: "Add hello",
      },
    },
    { createConfirmation: fakeCreateConfirmation },
  );
  assert.equal(prepared.resource.repository, "alice/my-project");
  assert.equal(prepared.resource.branch, "feat/hello");

  await assert.rejects(
    () =>
      prepareGitHubChange(
        {
          ownerId: "user-alice",
          sessionId: "sess-1",
          githubSession: { accessToken: "gho_alice_token", login: "alice" },
          operation: "create_file",
          input: {
            repository: "alice/my-project",
            branch: "main",
            path: "hello.txt",
            content: "blocked",
          },
        },
        { createConfirmation: fakeCreateConfirmation },
      ),
    (err) => err.code === "PROTECTED_BRANCH" && err.status === 403,
  );

  await assert.rejects(
    () =>
      prepareGitHubChange(
        {
          ownerId: "user-alice",
          sessionId: "sess-1",
          githubSession: { accessToken: "gho_alice_token", login: "alice" },
          operation: "create_branch",
          input: {
            repository: "radostinvgeorgiev-commits/sunchron-backend",
            branchName: "feat/hijack",
          },
        },
        { createConfirmation: fakeCreateConfirmation },
      ),
    (err) => err.code === "GITHUB_SESSION_REQUIRED" && err.status === 401,
  );

  await assert.rejects(
    () =>
      prepareGitHubChange(
        {
          ownerId: "user-alice",
          sessionId: "sess-1",
          githubSession: { accessToken: "gho_alice_token", login: "alice" },
          operation: "create_branch",
          input: {
            repository: "bob/other-project",
            branchName: "feat/other",
          },
        },
        { createConfirmation: fakeCreateConfirmation },
      ),
    (err) => err.code === "REPOSITORY_NOT_ALLOWED" && err.status === 403,
  );
});

test("startGoogleSignIn requests offline access and member Workspace scopes on sign-in", () => {
  const env = {
    GOOGLE_SIGN_IN: "on",
    GOOGLE_CLIENT_ID: "test-client-id",
    GOOGLE_CLIENT_SECRET: "test-client-secret",
    USER_REGISTRATION_MODE: "public",
  };
  assert.equal(isGoogleSignInEnabled(env), true);
  const { url } = startGoogleSignIn({ env });
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("access_type"), "offline");
  assert.equal(parsed.searchParams.get("include_granted_scopes"), null);
  const scopes = new Set((parsed.searchParams.get("scope") || "").split(" "));
  assert.ok(scopes.has("openid"));
  assert.ok(scopes.has("email"));
  assert.ok(scopes.has("profile"));
  assert.ok(scopes.has("https://www.googleapis.com/auth/gmail.send"));
  assert.ok(scopes.has("https://www.googleapis.com/auth/calendar.events"));
  assert.ok(scopes.has("https://www.googleapis.com/auth/contacts"));
});

test("Google sign-in callback auto-connects and sets synchron_google_session cookie", async () => {
  const prevSecret = process.env.USER_SESSION_ENCRYPTION_KEY;
  const prevApiKey = process.env.IDENTITY_PLATFORM_API_KEY;
  const prevProject = process.env.IDENTITY_PLATFORM_PROJECT_ID;
  process.env.USER_SESSION_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef";
  process.env.IDENTITY_PLATFORM_API_KEY = "AIzaSyTestKey1234567890abcdef";
  process.env.IDENTITY_PLATFORM_PROJECT_ID = "test-project-12345";
  let savedTokens = null;
  let savedOwner = null;
  const handler = createGoogleSignInCallbackHandler({
    finish: async () => ({
      user: { id: "uid-123", email: "user@example.com" },
      session: {
        access_token: "user-jwt",
        refresh_token: "user-refresh",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      },
      created: false,
      googleTokens: {
        access_token: "ya29.test-access",
        refresh_token: "1//test-refresh",
        expires_in: 3600,
        scope: "openid email https://www.googleapis.com/auth/calendar.events",
      },
    }),
    getSession: async () => null,
    resolveGoogleOwner: async (user) => ({ memoryOwnerId: `identity-platform:${user.id}`, role: "member" }),
    saveGoogleSession: async (tokens, owner) => {
      savedTokens = tokens;
      savedOwner = owner;
      return "gsess-auto-123";
    },
  });

  const headers = {};
  let redirectedTo = null;
  const res = {
    setHeader(name, value) {
      headers[name.toLowerCase()] = value;
    },
    redirect(_code, location) {
      redirectedTo = location;
    },
  };

  try {
    await handler(
      { query: { code: "c", state: "s" }, headers: { cookie: "" } },
      res,
    );

    assert.equal(redirectedTo, "/");
    assert.equal(savedTokens?.access_token, "ya29.test-access");
    assert.equal(savedOwner?.memoryOwnerId, "identity-platform:uid-123");
    const cookies = Array.isArray(headers["set-cookie"])
      ? headers["set-cookie"]
      : [headers["set-cookie"]];
    assert.ok(
      cookies.some((c) => String(c).includes("synchron_google_session=gsess-auto-123")),
      "expected synchron_google_session cookie to be set automatically on Google sign-in",
    );
  } finally {
    if (prevSecret === undefined) delete process.env.USER_SESSION_ENCRYPTION_KEY;
    else process.env.USER_SESSION_ENCRYPTION_KEY = prevSecret;
    if (prevApiKey === undefined) delete process.env.IDENTITY_PLATFORM_API_KEY;
    else process.env.IDENTITY_PLATFORM_API_KEY = prevApiKey;
    if (prevProject === undefined) delete process.env.IDENTITY_PLATFORM_PROJECT_ID;
    else process.env.IDENTITY_PLATFORM_PROJECT_ID = prevProject;
  }
});
