import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { ownerPageGate, ownerToolIdentity, ownerWorkAllowed, requireWorkCenterOwner, isWorkCenterRequest, isOwnerPageRequest } from "../src/middleware/ownerWorkCenter.js";
import { redirectOldSiteName } from "../src/middleware/redirectOldSiteName.js";
import { createApiRateLimiter } from "../src/middleware/rateLimits.js";

process.env.NODE_ENV = "test";

const owner = { role: "owner", id: "owner", memoryOwnerId: "same-account" };
const member = { role: "member", id: "member", memoryOwnerId: "member-account" };
const identify = (req) => req.get("x-test-role") === "owner" ? owner : req.get("x-test-role") === "member" ? member : null;
function harness({ limit = 300, identifyPage = identify } = {}) {
  const app = express();
  app.use(redirectOldSiteName());
  const ownerPageRateLimiter = createApiRateLimiter({
    limit, code: "OWNER_PAGE_RATE_LIMIT_EXCEEDED", skip: (req) => !isOwnerPageRequest(req),
  });
  app.use(ownerPageRateLimiter, ownerPageGate({ identify: identifyPage }));
  app.use(express.static("public"));
  app.get("/api/infrastructure", (req, res, next) => { req.owner = identify(req); next(); }, requireWorkCenterOwner, (_req, res) => res.json({ ok: true }));
  app.get("/api/personal", (req, res) => { req.owner = identify(req); res.json({ actual: req.owner, tool: ownerToolIdentity(req), work: ownerWorkAllowed(req) }); });
  return app;
}

test("owner infrastructure pages are role-gated before static including encoded aliases", async () => {
  const app = harness();
  for (const path of ["/owner", "/owner/", "/owner.html", "/%6fwner.html", "/panel", "/panel.html", "/panel%2ehtml", "/work", "/work.html"]) {
    for (const host of ["cloudaicore.com", "www.cloudaicore.com", "localhost"]) {
      const signed = (call) => call.set("Host", host);
      await signed(request(app).get(path)).set("x-test-role", "member").expect(403);
      await signed(request(app).get(path)).expect(302);
      const response = await signed(request(app).get(path)).set("x-test-role", "owner").expect(200);
      assert.match(response.text, /Режим Собственик|Control Panel/u);
      assert.match(response.headers["cache-control"], /no-store/u);
    }
    const denied = await request(app).get(path).set("Host", "novariumai.com").set("Sec-Fetch-Dest", "empty").set("Sec-Fetch-Mode", "cors").set("x-test-role", "owner").expect(404);
    assert.doesNotMatch(denied.text, /Control Panel|Асистенти \/ Работа/u);
  }
  await request(app).get("/owner").set("Host", "novariumai.com").set("Sec-Fetch-Dest", "document").expect(301).expect("Location", "https://cloudaicore.com/owner");
  await request(app).get("/").set("Host", "cloudaicore.com").expect(200); // sign in
  await request(app).get("/").set("Host", "cloudaicore.com").set("x-test-role", "member").expect(403);
  await request(app).get("/").set("Host", "novariumai.com").set("x-test-role", "owner").expect(200);
});

test("host is not authority: role and owner console required, personal identity unchanged", async () => {
  const app = harness();
  const approvedHosts = new Set(["cloudaicore.com", "www.cloudaicore.com"]);
  for (const host of ["cloudaicore.com", "www.cloudaicore.com", "novariumai.com", "www.novariumai.com", "NovariumAI.com.", "spoofed.example", "fakecloudaicore.com", "cloudaicore.com.evil.example", "synchron-backend.run.app"]) {
    const approved = approvedHosts.has(host);
    await request(app).get("/api/infrastructure").set("Host", host).set("x-test-role", "member").expect(403);
    await request(app).get("/api/infrastructure").set("Host", host).set("x-test-role", "owner").expect(approved ? 200 : 403);
    const personal = await request(app).get("/api/personal").set("Host", host).set("x-test-role", "owner").expect(200);
    assert.deepEqual(personal.body.actual, owner);
    assert.equal(personal.body.tool.memoryOwnerId, owner.memoryOwnerId);
    assert.equal(personal.body.tool.role, approved ? "owner" : "member");
    assert.equal(personal.body.work, approved);
  }
});

test("exact positive production hosts; loopback is explicit development/test only; forwarded host is ignored", async () => {
  const requestFor = (host) => ({ get: (name) => name === "host" ? host : "cloudaicore.com" });
  for (const host of ["cloudaicore.com", "www.cloudaicore.com", "CLOUDAICORE.COM.:443"]) assert.equal(isWorkCenterRequest(requestFor(host), { NODE_ENV: "production" }), true);
  for (const host of ["novariumai.com", "cloudaicore.com.evil.test", "run.app", "localhost", "127.0.0.1", "[::1]", ""]) assert.equal(isWorkCenterRequest(requestFor(host), { NODE_ENV: "production" }), false);
  assert.equal(isWorkCenterRequest(requestFor("localhost:1234"), { NODE_ENV: "development" }), true);
  assert.equal(isWorkCenterRequest(requestFor("127.0.0.1"), { NODE_ENV: "test" }), true);
  assert.equal(isWorkCenterRequest(requestFor("localhost"), {}), false);
  const app = harness();
  await request(app).get("/api/infrastructure").set("Host", "run.app").set("X-Forwarded-Host", "cloudaicore.com").set("x-test-role", "owner").expect(403);
  await request(app).get("/owner.html").set("Host", "run.app").set("x-test-role", "owner").expect(404);
});

test("owner-page limiter bounds identity and file access, including aliases and old root only", async () => {
  let identities = 0;
  const app = harness({ limit: 2, identifyPage: (req) => { identities++; return identify(req); } });
  const api = request(app);
  const auth = (call) => call.set("Host", "cloudaicore.com").set("x-test-role", "owner");
  await auth(api.get("/owner")).expect(200);
  await auth(api.head("/panel%2ehtml")).expect(200);
  const limited = await auth(api.get("/%6fwner.html")).expect(429);
  assert.equal(limited.body.code, "OWNER_PAGE_RATE_LIMIT_EXCEEDED");
  await auth(api.get("/")).expect(429);
  assert.equal(identities, 2, "exhaustion stops before account lookup and page file read");
  await auth(api.get("/api/personal")).expect(200);
  await auth(api.get("/api/google/callback?code=synthetic")).expect(404);
  await api.get("/").set("Host", "novariumai.com").expect(200);
  assert.equal(identities, 2);
});

test("production mounts deny consumer infrastructure even with a verified owner session", async () => {
  process.env.NODE_ENV = "test";
  process.env.GITHUB_REPOSITORY = "radostinvgeorgiev-commits/sunchron-backend";
  const { default: app } = await import("../server.js");
  const { createGitHubSession } = await import("../src/services/githubOAuthService.js");
  const session = await createGitHubSession(
    { access_token: "synthetic-owner-test" },
    async () => new Response(JSON.stringify({ login: "radostinvgeorgiev-commits" }), { status: 200 }),
  );
  const cookie = `synchron_github_session=${session.id}`;
  for (const host of ["novariumai.com", "www.novariumai.com", "synchron-backend.run.app", "spoofed.example"]) {
    for (const [method, path] of [["get", "/cloud/status"], ["get", "/github/status"], ["get", "/api/system/configuration"], ["post", "/api/code-workspace/prepare"], ["get", "/permissions/audit"], ["get", "/api/activity"]]) {
      const result = await request(app)[method](path).set("Host", host).set("Cookie", cookie).send({}).expect(403);
      assert.equal(result.body.code, "OWNER_WORK_CENTER_REQUIRED", path);
    }
    const identity = await request(app).get("/api/auth/session").set("Host", host).set("Cookie", cookie).expect(200);
    assert.equal(identity.body.user.role, "owner");
    const catalog = await request(app).get("/api/tools/switches/catalog").set("Host", host).set("Cookie", cookie).expect(200);
    assert.equal(catalog.body.role, "member");
    assert.equal(catalog.body.counts.devSkills, 0);
    await request(app).get("/memory/conversations").set("Host", host).set("Cookie", cookie).expect(200);
    const rejected = await request(app).post("/chat/chat").set("Host", host).set("Cookie", cookie).send({ mode: "work", message: "Тестова задача" }).expect(403);
    assert.equal(rejected.body.code, "OWNER_WORK_CENTER_REQUIRED");
  }
  const cockpit = await request(app).get("/owner").set("Host", "cloudaicore.com").set("Cookie", cookie).expect(200);
  assert.match(cockpit.headers["ratelimit-policy"], /q=120; w=900/u);
  await request(app).get("/owner.html").set("Host", "cloudaicore.com").expect(302);
});

test("owner full workspace is confined to work center; consumer can atomically change only memory preference", async () => {
  const { default: app } = await import("../server.js");
  const { createGitHubSession } = await import("../src/services/githubOAuthService.js");
  const { setFirestoreWorkspaceStoreForTests } = await import("../src/services/workspaceStateService.js");
  const { createFirestoreWorkspaceStore } = await import("../src/services/firestoreWorkspaceStore.js");
  const { createLocalDocumentStore } = await import("../src/services/localDocumentStore.js");
  setFirestoreWorkspaceStoreForTests(createFirestoreWorkspaceStore({ documentStore: createLocalDocumentStore() }));
  try {
    const session = await createGitHubSession({ access_token: "synthetic-owner-pref" }, async () => new Response(JSON.stringify({ login: "radostinvgeorgiev-commits" }), { status: 200 }));
    const auth = (req, host) => req.set("Cookie", `synchron_github_session=${session.id}`).set("Host", host);
    const api = request(app);
    const state = { mode: "work", projects: [{ id: "p1", name: "Synthetic infrastructure", resources: [{ label: "Private repo", url: "https://example.invalid/private" }], run: { summary: "Private run", nextStep: "Review" } }], agents: [{ id: "a1", name: "Synthetic code", role: "coder", engine: "codex" }] };
    const made = await auth(api.put("/api/workspaces"), "cloudaicore.com").send({ state }).expect(200);
    for (const host of ["novariumai.com", "www.novariumai.com", "run.app"]) {
      const safe = await auth(api.get("/api/workspaces"), host).expect(200);
      assert.deepEqual(Object.keys(safe.body.state), ["preferences"]);
      assert.doesNotMatch(JSON.stringify(safe.body), /private|infrastructure|Synthetic code/i);
      await auth(api.put("/api/workspaces"), host).send({ state: { ...state, preferences: { memoryMode: "disabled" } } }).expect(403);
      await auth(api.put("/api/workspaces/preferences"), host).send({ state: { projects: [] } }).expect(403);
      const changed = await auth(api.put("/api/workspaces"), host).send({ state: { preferences: { memoryMode: "disabled" } } }).expect(200);
      assert.deepEqual(changed.body.state, { preferences: { memoryMode: "disabled" } });
    }
    await auth(api.put("/api/workspaces/preferences"), "novariumai.com").send({ state: { preferences: { memoryMode: "automatic" } } }).expect(200);
    const ownerRead = await auth(api.get("/api/workspaces"), "cloudaicore.com").expect(200);
    assert.deepEqual(ownerRead.body.state.projects, made.body.state.projects);
    assert.deepEqual(ownerRead.body.state.agents, made.body.state.agents);
    assert.equal(ownerRead.body.state.mode, "work");
    assert.equal(ownerRead.body.state.preferences.memoryMode, "automatic");
    const saved = await auth(api.put("/api/workspaces"), "cloudaicore.com").send({ state: { ...state, preferences: { memoryMode: "confirm" } } }).expect(200);
    assert.equal(saved.body.state.preferences.memoryMode, "automatic", "stale full owner save must not overwrite live memory setting");
  } finally { setFirestoreWorkspaceStoreForTests(null); }
});
