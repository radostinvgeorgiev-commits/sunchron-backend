import assert from "node:assert/strict";
import test from "node:test";
import request from "supertest";
import { GoogleAuth } from "google-auth-library";

process.env.NODE_ENV = "test";
process.env.OPENAI_API_KEY = "test-openai-key";
process.env.AI_CORE_PROVIDER = "openai";
process.env.VERTEX_AI_ENABLED = "true";
process.env.VERTEX_AI_PROJECT_ID = "novarium-test";
process.env.GITHUB_REPOSITORY = "radostinvgeorgiev-commits/sunchron-backend";

const { default: app } = await import("../server.js");
const { createGitHubSession } = await import("../src/services/githubOAuthService.js");
const { withVertexBackup, buildVertexBackupNote } = await import("../src/services/workModeService.js");

const ownerSession = await createGitHubSession(
  { access_token: "test-owner-token" },
  async () => new Response(JSON.stringify({ login: "radostinvgeorgiev-commits" }), { status: 200 }),
);

test("Vertex stands last, once, and only when it is set up", () => {
  const openai = [{ provider: "openai" }];
  assert.deepEqual(withVertexBackup(openai, { configured: true }), [...openai, { provider: "vertex-gemini" }]);
  assert.equal(withVertexBackup(openai, { configured: false }), openai);
  const vertex = [{ provider: "vertex-gemini" }];
  assert.equal(withVertexBackup(vertex, { configured: true }), vertex);
  assert.deepEqual(withVertexBackup([], { configured: true }), []);
  assert.match(buildVertexBackupNote("claude", "en"), /^⚠️ Claude did not answer/u);
});

test("Auto chat answers through Vertex, and says so, on explicit authentication rejection", async (t) => {
  t.mock.method(GoogleAuth.prototype, "getClient", async () => ({
    getRequestHeaders: async () => new Headers({ authorization: "Bearer test" }),
  }));
  const hosts = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const host = new URL(url).hostname;
    hosts.push(host);
    if (host === "api.openai.com") return new Response("", { status: 401 });
    assert.match(host, /^(?:[a-z0-9-]+-)?aiplatform\.googleapis\.com$/u);
    return Response.json({
      modelVersion: "gemini-test",
      candidates: [{ content: { parts: [{ text: "Добър ден!" }] }, finishReason: "STOP" }],
    });
  });
  const response = await request(app)
    .post("/chat/chat")
    .set("Cookie", `synchron_github_session=${ownerSession.id}`)
    .send({ sessionId: "vertex-backup", message: "Добър ден" })
    .expect(200);
  assert.equal(hosts.filter((host) => host === "api.openai.com").length >= 1, true);
  assert.match(response.text, /⚠️ Автоматичен избор: openai не беше наличен; отговори резервният gemini-test\./u);
  assert.match(response.text, /Добър ден!/u);
  assert.match(response.text, /"provider":"vertex-gemini"/u);
  assert.doesNotMatch(response.text, /event: error/u);
});
