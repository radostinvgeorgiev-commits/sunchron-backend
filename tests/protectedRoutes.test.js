import assert from "node:assert/strict";
import test from "node:test";
import request from "supertest";

process.env.NODE_ENV = "test";
process.env.GITHUB_REPOSITORY = "radostinvgeorgiev-commits/sunchron-backend";

const { default: app } = await import("../server.js");
const { createGitHubSession } =
  await import("../src/services/githubOAuthService.js");

test("keeps liveness and sign-in routes public", async () => {
  await request(app).get("/health").expect(200);
  const publicEntry = await request(app)
    .get("/")
    .set("Host", "cloudaicore.com")
    .expect(200);
  assert.match(publicEntry.text, /NovariumAI/u);
  // Old /register links still open the sign-in page, now without a
  // password sign-up form.
  const registration = await request(app).get("/register").expect(200);
  assert.match(registration.text, /id="googleSignInBtn"/u);
  assert.doesNotMatch(registration.text, /id="registerForm"/u);
  const signUp = await request(app)
    .post("/api/auth/register")
    .send({ displayName: "X", email: "x@example.invalid", password: "long-enough-1" })
    .expect(410);
  assert.equal(signUp.body.code, "AUTH_PASSWORD_SIGNUP_REMOVED");
  const config = await request(app).get("/api/public-config").expect(200);
  assert.equal(config.body.chatgptWorkUrl, "https://chatgpt.com/");
  const auth = await request(app).get("/api/auth/session").expect(200);
  assert.equal(auth.body.authenticated, false);
  const status = await request(app).get("/api/github/status").expect(200);
  assert.equal(status.body.connected, false);
});

test("blocks personal data and paid AI routes without owner sign-in", async () => {
  const routes = [
    ["get", "/memory/conversations"],
    ["get", "/calendar/events"],
    ["get", "/api/tester-auth/status"],
    ["get", "/api/system/configuration"],
    ["get", "/api/workspaces"],
    ["put", "/api/workspaces"],
    ["get", "/api/tasks"],
    ["post", "/api/tasks"],
    ["post", "/api/tasks/status/confirm"],
    ["get", "/api/personal-skills"],
    ["post", "/api/personal-skills"],
    ["post", "/api/personal-skills/assistant/prepare"],
    ["post", "/api/personal-skills/missing/run"],
    ["get", "/api/personal-skills/missing/artifacts/plan"],
    ["get", "/api/task-runs"],
    ["post", "/api/task-runs"],
    ["get", "/permissions/audit"],
    ["post", "/search/ai"],
    ["post", "/chat/chat"],
  ];

  for (const [method, path] of routes) {
    const response = await request(app)[method](path).send({});
    assert.equal(response.status, 401, `${method.toUpperCase()} ${path}`);
    assert.equal(response.body.code, "AUTH_REQUIRED");
  }
});

test("allows the verified repository owner through the private boundary", async () => {
  const session = await createGitHubSession(
    { access_token: "test-owner-token" },
    async () =>
      new Response(JSON.stringify({ login: "radostinvgeorgiev-commits" }), {
        status: 200,
      }),
  );

  const response = await request(app)
    .get("/memory/conversations")
    .set("Cookie", `synchron_github_session=${session.id}`);

  assert.notEqual(response.status, 401);
});

test("GitHub API reads use the verified owner OAuth session", async () => {
  const originalFetch = global.fetch;
  const originalApiUrl = process.env.GITHUB_API_URL;
  const originalToken = process.env.GITHUB_TOKEN;
  process.env.GITHUB_API_URL = "https://github.test";
  process.env.GITHUB_TOKEN = "configured-read-token";
  const session = await createGitHubSession(
    { access_token: "oauth-router-token" },
    async () =>
      new Response(JSON.stringify({ login: "radostinvgeorgiev-commits" }), {
        status: 200,
      }),
  );
  global.fetch = async (_url, options) => {
    assert.equal(options.headers.Authorization, "Bearer oauth-router-token");
    return new Response(
      JSON.stringify({
        full_name: "radostinvgeorgiev-commits/sunchron-backend",
        default_branch: "main",
        private: true,
        html_url: "https://github.test/repository",
      }),
      { status: 200 },
    );
  };

  try {
    const response = await request(app)
      .get("/github/status")
      .set("Cookie", `synchron_github_session=${session.id}`);

    assert.equal(response.status, 200);
    assert.equal(response.body.private, true);
  } finally {
    global.fetch = originalFetch;
    if (originalApiUrl === undefined) delete process.env.GITHUB_API_URL;
    else process.env.GITHUB_API_URL = originalApiUrl;
    if (originalToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = originalToken;
  }
});

test("mounted personal workflow uses verified sign-in and HTTPS JSON mutation, downloads actual owner draft", async () => {
  const session = await createGitHubSession(
    { access_token: "synthetic-owner-only" },
    async () => new Response(JSON.stringify({ login: "radostinvgeorgiev-commits" }), { status: 200 }),
  );
  const cookie = `synchron_github_session=${session.id}`;
  const auth = (req) => req.set("Cookie", cookie).set("Host", "cloudaicore.com").set("X-Forwarded-Proto", "https");
  const write = (req, body = {}) => auth(req).set("Origin", "https://cloudaicore.com").send(body);
  const api = request(app);
  const input = { skillId: "secretary/draft-file", input: { recipient: "synthetic-owner@example.invalid", subject: "Test draft", purpose: "No external send" }, budgetUnits: 0, permissions: [], idempotencyKey: "mounted-synthetic-owner-001", schedule: "manual", timezone: "Europe/Sofia" };
  await auth(api.post("/api/personal-skills")).send(input).expect(403);
  const made = await write(api.post("/api/personal-skills"), input).expect(201);
  assert.equal(made.body.job.status, "ready");
  const id = made.body.job.id;
  const ran = await write(api.post(`/api/personal-skills/${id}/run`)).expect(200);
  assert.equal(ran.body.job.status, "completed");
  const file = await auth(api.get(`/api/personal-skills/${id}/artifacts/email`)).expect(200);
  assert.match(file.text, /synthetic-owner@example.invalid/u);
  await write(api.delete(`/api/personal-skills/${id}`)).expect(204);
});

test("mounted avatar personal workflow prepares only with authenticated HTTPS JSON; Run is distinct", async () => {
  const session = await createGitHubSession(
    { access_token: "synthetic-avatar-test" },
    async () => new Response(JSON.stringify({ login: "radostinvgeorgiev-commits" }), { status: 200 }),
  );
  const cookie = `synchron_github_session=${session.id}`;
  const api = request(app);
  const auth = (req) => req.set("Cookie", cookie).set("Host", "cloudaicore.com").set("X-Forwarded-Proto", "https");
  const write = (req, body = {}) => auth(req).set("Origin", "https://cloudaicore.com").send(body);
  const path = "/api/personal-skills/assistant/prepare";
  const payload = {
    workflow: "secretary/draft-file",
    input: { recipient: "synthetic-avatar@example.invalid", subject: "Fixture", purpose: "Draft only" },
    permissions: [], timezone: "Europe/Sofia",
    confirmed: true, idempotencyKey: "mounted-avatar-synthetic-001",
  };
  await auth(api.post(path)).send(payload).expect(403);
  await write(api.post(path), { ...payload, role: "owner" }).expect(400);
  const prepared = (await write(api.post(path), payload).expect(201)).body.job;
  assert.equal(prepared.status, "ready");
  assert.equal(prepared.result, null);
  const run = (await write(api.post(`/api/personal-skills/${prepared.id}/run`)).expect(200)).body.job;
  assert.equal(run.status, "completed");
  const file = await auth(api.get(`/api/personal-skills/${prepared.id}/artifacts/email`)).expect(200);
  assert.match(file.text, /synthetic-avatar@example.invalid/u);
  assert.equal(file.headers["x-artifact-sha256"], run.result.artifacts[0].sha256);
  await write(api.delete(`/api/personal-skills/${prepared.id}`)).expect(204);
});
