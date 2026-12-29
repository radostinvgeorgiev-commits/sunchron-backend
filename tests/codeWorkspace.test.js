import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import express from "express";
import test from "node:test";
import request from "supertest";

const repository = "radostinvgeorgiev-commits/sunchron-backend";
const sha = "a".repeat(40);
const newCommit = "c".repeat(40);
const original = "export const number = 1;\n";
const changed = "export const number = 2;\n";
const blob = value=>createHash("sha1").update(`blob ${Buffer.byteLength(value)}\0`).update(value).digest("hex");
const pkg = '{"type":"module"}';
Object.assign(process.env, {
  NODE_ENV: "test",
  PERSISTENCE_BACKEND: "firestore",
  GITHUB_REPOSITORY: repository,
  GITHUB_SESSION_ENCRYPTION_KEY: "g".repeat(48),
  OPENAI_API_KEY: "test-openai",
  GEMINI_API_KEY: "test-gemini",
  GROK_API_KEY: "test-grok",
  ANTHROPIC_API_KEY: "test-claude",
  CODEX_AGENT_ENABLED: "true",
  AI_CORE_COUNCIL_CODEX_MODEL: "gpt-5.3-codex",
  VERTEX_AI_ENABLED: "true",
  VERTEX_AI_PROJECT_ID: "novarium-test-12345",
  VERTEX_AI_LOCATION: "us-central1",
  VERTEX_AI_MODEL: "gemini-2.5-flash",
});

const { default: app } = await import("../server.js");
const { createGitHubSession, setFirestoreGitHubSessionStoreForTests } =
  await import("../src/services/githubOAuthService.js");
const { setFirestoreConfirmationStoreForTests } =
  await import("../src/services/confirmationService.js");
const { setFirestoreAuditStoreForTests } =
  await import("../src/services/permissionService.js");
const { setVertexCodeTaskRequesterForTests } =
  await import("../src/services/codeTaskService.js");

async function setup(
  t,
  proposal = changed,
  { unavailable = [], badPlanners = [], syntaxSource = original, corruptSyntax = false } = {},
) {
  const confirmations = new Map();
  const audits = [];
  const writes = [];
  const calls = [];
  let head = sha;
  setFirestoreGitHubSessionStoreForTests({ set: async () => {} });
  setFirestoreConfirmationStoreForTests({
    saveConfirmation: async (id, payload) => confirmations.set(id, payload),
    getConfirmation: async (id) =>
      confirmations.has(id) ? { data: confirmations.get(id) } : null,
    deleteConfirmation: async (id) => confirmations.delete(id),
  });
  setFirestoreAuditStoreForTests({
    saveAuditEntry: async (_, entry) => audits.push(entry),
  });
  async function ownerCookie() {
    const login = repository.split("/")[0];
    const session = await createGitHubSession(
      { access_token: "fake-owner-token" },
      async () => Response.json({ login }),
    );
    return `synchron_github_session=${session.id}`;
  }
  const cookie = await ownerCookie();
  const secondCookie = await ownerCookie();
  const plan = JSON.stringify({
    title: "Update example",
    summary: "Make a change",
    commitMessage: "Update example",
    pullRequestBody: "Update example",
    changes: [{ path: "src/example.js", content: proposal, reason: "Example" }],
  });
  setVertexCodeTaskRequesterForTests(async ({ outputSchema }) => {
    const planning = Boolean(outputSchema);
    calls.push({ provider: "gemini", planning });
    if (unavailable.includes("gemini")) throw new Error("Vertex unavailable.");
    if (planning && badPlanners.includes("gemini")) {
      return { model: "vertex-gemini-test", text: "Няма валиден JSON" };
    }
    return {
      model: "vertex-gemini-test",
      text: planning ? plan : "gemini advice",
    };
  });
  t.after(() => setVertexCodeTaskRequesterForTests(null));
  function engineReply(provider, planning, format) {
    calls.push({ provider, planning });
    if (unavailable.includes(provider))
      return new Response(null, { status: 503 });
    if (planning && badPlanners.includes(provider))
      return Response.json(format("Няма валиден JSON"));
    return Response.json(format(planning ? plan : `${provider} advice`));
  }
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const parsed = new URL(url);
    if (parsed.hostname === "api.openai.com") {
      const input = JSON.parse(options.body);
      const planning = Boolean(input.text?.format);
      if (planning)
        assert.match(input.input[0].content, /export const number = 1/u);
      return engineReply(
        input.model === "gpt-5.3-codex" ? "codex" : "openai",
        planning,
        (text) => ({ model: input.model, output_text: text }),
      );
    }
    if (parsed.hostname === "generativelanguage.googleapis.com") {
      const input = JSON.parse(options.body);
      return engineReply(
        "gemini",
        input.generationConfig?.responseMimeType === "application/json",
        (text) => ({ candidates: [{ content: { parts: [{ text }] } }] }),
      );
    }
    if (parsed.hostname === "api.x.ai") {
      const input = JSON.parse(options.body);
      return engineReply(
        "grok",
        input.response_format?.type === "json_object",
        (text) => ({ choices: [{ message: { content: text } }] }),
      );
    }
    if (parsed.hostname === "api.anthropic.com") {
      const input = JSON.parse(options.body);
      return engineReply(
        "claude",
        input.messages[0].content.includes("Върни само JSON"),
        (text) => ({ content: [{ type: "text", text }] }),
      );
    }
    assert.equal(parsed.hostname, "api.github.com");
    const path = parsed.pathname.slice(`/repos/${repository}`.length);
    if (options.method === "POST") {
      writes.push({ path, body: JSON.parse(options.body) });
      if (path === "/git/trees") return Response.json({ sha: "new-tree" });
      if (path === "/git/commits") return Response.json({ sha: newCommit });
      if (path === "/git/refs") return Response.json({});
      if (path === "/pulls")
        return Response.json({
          number: 12,
          html_url: `https://github.com/${repository}/pull/12`,
        });
    }
    if (path === "")
      return Response.json({ full_name: repository, default_branch: "main" });
    if (path === "/git/ref/heads/main")
      return Response.json({ object: { sha: head } });
    if (path === `/git/trees/${sha}`) {
      assert.equal(parsed.searchParams.get("recursive"), "1");
      return Response.json({
        tree: [
          {
            path: "package.json",
            type: "blob",
            mode: "100644",
            size: Buffer.byteLength(pkg), sha:blob(pkg),
          },
          {path:"src",type:"tree",mode:"040000"},
          {
            path: "src/example.js",
            type: "blob",
            mode: "100644",
            size: Buffer.byteLength(syntaxSource), sha:blob(syntaxSource),
          },
        ],
      });
    }
    if (path.startsWith("/contents/")) {
      assert.equal(parsed.searchParams.get("ref"), sha);
      const file = path.endsWith("package.json") ? pkg : syntaxSource;
      return Response.json({
        type: "file",
        content: Buffer.from(file).toString("base64"),
        path:path.endsWith("package.json")?"package.json":"src/example.js",
        sha:corruptSyntax&&!path.endsWith("package.json")?"f".repeat(40):blob(file),
        size:Buffer.byteLength(file),
      });
    }
    if (path === `/git/commits/${sha}`)
      return Response.json({ tree: { sha: "base-tree" } });
    if (path === `/commits/${newCommit}/check-runs`) {
      return Response.json({
        check_runs: [
          { name: "Node.js", status: "completed", conclusion: "success" },
        ],
      });
    }
    assert.fail(`Unexpected GitHub fixture route: ${path}`);
  });
  return {
    cookie,
    secondCookie,
    writes,
    calls,
    audits,
    confirmations,
    moveHead: () => {
      head = "b".repeat(40);
    },
  };
}

const prepare = (cookie) =>
  request(app)
    .post("/api/code-workspace/prepare")
    .set("Cookie", cookie)
    .send({ repository, message: "Update src/example.js." });

const confirm = (cookie, confirmationId) =>
  request(app)
    .post("/api/code-workspace/confirm")
    .set("Cookie", cookie)
    .send({ confirmationId });

test("an owner can review a pinned diff, approve the exact change once and see CI", async (t) => {
  const { cookie, secondCookie, writes, audits } = await setup(t);
  await request(app).get("/api/code-workspace/repository").expect(401);
  await request(app)
    .get("/api/code-workspace/repository")
    .set("Cookie", cookie)
    .expect(200, { repository, base: "main" });
  await request(app)
    .post("/api/code-workspace/prepare")
    .set("Cookie", cookie)
    .send({ repository: "another/project", message: "Change it." })
    .expect(400);

  const { body: draft } = await prepare(cookie).expect(200);
  assert.equal(draft.baseSha, sha);
  assert.deepEqual(
    draft.council.map(({ provider }) => provider),
    ["gemini"],
  );
  assert.equal(draft.executor.provider, "gemini");
  assert.equal(draft.review[0].check.status, "passed");
  assert.match(
    draft.review[0].diff,
    /-export const number = 1;\n\+export const number = 2;/u,
  );
  assert.equal(writes.length, 0);
  await confirm(secondCookie, draft.confirmationId).expect(409);
  assert.equal(writes.length, 0);

  const { body: pr } = await confirm(cookie, draft.confirmationId).expect(200);
  assert.equal(pr.pullRequestNumber, 12);
  assert.equal(pr.commitSha, newCommit);
  assert.deepEqual(
    writes.map(({ path }) => path),
    ["/git/trees", "/git/commits", "/git/refs", "/pulls"],
  );
  assert.equal(writes[0].body.tree[0].content, changed);
  assert.deepEqual(writes[1].body.parents, [sha]);
  assert.match(writes[2].body.ref, /^refs\/heads\/novarium\/task-/u);
  assert.deepEqual(
    audits.map(({ phase }) => phase),
    ["intent", "outcome"],
  );
  await confirm(cookie, draft.confirmationId).expect(409);
  assert.equal(writes.length, 4);
  await request(app)
    .get(`/api/code-workspace/checks/${newCommit}`)
    .set("Cookie", cookie)
    .expect(200, {
      checks: [{ name: "Node.js", status: "completed", conclusion: "success" }],
    });
});

test("failed syntax prevents approval and GitHub writes", async (t) => {
  const invalid = await setup(t, "export const = ;\n");
  const { body: failed } = await prepare(invalid.cookie).expect(200);
  assert.equal(failed.review[0].check.status, "failed");
  assert.equal(failed.confirmationId, undefined);
  assert.equal(invalid.confirmations.size, 0);
  assert.deepEqual(invalid.writes, []);
});

test("confirming a review whose base moved does not create a commit", async (t) => {
  const { cookie, writes, moveHead } = await setup(t);
  const { body: draft } = await prepare(cookie).expect(200);
  moveHead();
  const { body } = await confirm(cookie, draft.confirmationId).expect(409);
  assert.equal(body.code, "CODE_TASK_BASE_CHANGED");
  assert.deepEqual(writes, []);
});

test("Code uses only Vertex Gemini", async (t) => {
  const { cookie, calls, writes } = await setup(t);
  const { body: draft } = await prepare(cookie).expect(200);
  assert.deepEqual(
    draft.council.map(({ provider }) => provider),
    ["gemini"],
  );
  assert.deepEqual(draft.unavailableProviders, []);
  assert.equal(draft.executor.provider, "gemini");
  assert.ok(draft.confirmationId);
  assert.deepEqual(
    calls.filter(({ planning }) => planning),
    [{ provider: "gemini", planning: true }],
  );
  assert.deepEqual(writes, []);
});

test("Code does not fall back to external providers when Gemini cannot produce a plan", async (t) => {
  const { cookie, calls } = await setup(t, changed, {
    badPlanners: ["gemini"],
  });
  const { body: draft } = await prepare(cookie).expect(200);
  assert.equal(draft.confirmationId, undefined);
  assert.deepEqual(draft.advice.map(({ provider }) => provider), ["gemini"]);
  assert.deepEqual(
    calls.filter(({ planning }) => planning).map(({ provider }) => provider),
    ["gemini"],
  );
});

test("Code keeps available advice when no engine can prepare a valid diff", async (t) => {
  const { cookie, confirmations, writes } = await setup(t, changed, {
    badPlanners: ["gemini"],
  });
  const { body: draft } = await prepare(cookie).expect(200);
  assert.deepEqual(
    draft.advice.map(({ provider }) => provider),
    ["gemini"],
  );
  assert.equal(draft.confirmationId, undefined);
  assert.deepEqual(draft.review, []);
  assert.equal(confirmations.size, 0);
  assert.deepEqual(writes, []);
});

test("explicit owner syntax action proves pinned blob parser verdict, no models or GitHub writes",async t=>{
  const {setToolSwitchServiceForTests}=await import("../src/services/toolSwitchService.js");
  let off=new Set();
  setToolSwitchServiceForTests({capabilitiesOff:async()=>off});t.after(()=>setToolSwitchServiceForTests(null));
  const fixture=await setup(t);
  const syntax=(cookie,path="src/example.js")=>request(app).post("/api/code-workspace/syntax-check").set("Cookie",cookie).send({repository,path});
  await request(app).post("/api/code-workspace/syntax-check").send({repository,path:"src/example.js"}).expect(401);
  const {body}=await syntax(fixture.cookie).expect(200);
  assert.deepEqual({...body.receipt,checkedAt:null},{repository,baseSha:sha,path:"src/example.js",blobSha:blob(original),contentSha256:createHash("sha256").update(original).digest("hex"),packageBlobSha:blob(pkg),mode:"module",verdict:"passed",validation:"syntax-only",checkedAt:null});
  assert.ok(Number.isFinite(Date.parse(body.receipt.checkedAt)));
  assert.doesNotMatch(JSON.stringify(body),/export const number|fake-owner-token/u);
  for(const path of ["../src/example.js","src/secret.js","src/example.py","src/example.js/","src/missing.js"])await syntax(fixture.cookie,path).expect(400);
  for(const capability of ["code.read","code.analyze"]){
    off=new Set([capability]);await syntax(fixture.cookie).expect(403);
  }
  off=new Set();off.unavailable=true;await syntax(fixture.cookie).expect(403);
  off=new Set();
  const previousEnabled=process.env.CODEX_AGENT_ENABLED;
  try{
    for(const disabled of ["false"," false ","  FALSE\t"]){
      process.env.CODEX_AGENT_ENABLED=disabled;
      const denied=await syntax(fixture.cookie).expect(403);
      assert.equal(denied.body.code,"CODE_SYNTAX_DISABLED");
      assert.equal(denied.body.receipt,undefined);
    }
  }finally{if(previousEnabled===undefined)delete process.env.CODEX_AGENT_ENABLED;else process.env.CODEX_AGENT_ENABLED=previousEnabled;}
  fixture.moveHead();await syntax(fixture.cookie).expect(503);
  // Real router defense-in-depth: a synthetic member with a GitHub cookie
  // cannot use the action even if an outer mount were misconfigured.
  const {default:router}=await import("../src/routes/codeWorkspaceRouter.js");
  const memberApp=express().use(express.json(),(req,_res,next)=>{req.owner={role:"member",memoryOwnerId:"member-fixture"};next();},router);
  await request(memberApp).post("/syntax-check").set("Cookie",fixture.cookie).send({repository,path:"src/example.js"}).expect(403);
  assert.deepEqual(fixture.calls,[]);assert.deepEqual(fixture.writes,[]);
});

test("syntax error is a real negative verdict; forged blob mismatch fails without receipt",async t=>{
  const {setToolSwitchServiceForTests}=await import("../src/services/toolSwitchService.js");
  setToolSwitchServiceForTests({capabilitiesOff:async()=>new Set()});t.after(()=>setToolSwitchServiceForTests(null));
  const fixture=await setup(t,changed,{syntaxSource:"export const = ;\n"});
  const result=await request(app).post("/api/code-workspace/syntax-check").set("Cookie",fixture.cookie).send({repository,path:"src/example.js"}).expect(200);
  assert.equal(result.body.receipt.verdict,"failed");assert.equal(result.body.receipt.validation,"syntax-only");assert.deepEqual(fixture.calls,[]);assert.deepEqual(fixture.writes,[]);
});
test("syntax read response with mismatched pinned blob is denied",async t=>{
  const {setToolSwitchServiceForTests}=await import("../src/services/toolSwitchService.js");
  setToolSwitchServiceForTests({capabilitiesOff:async()=>new Set()});t.after(()=>setToolSwitchServiceForTests(null));
  const fixture=await setup(t,changed,{corruptSyntax:true});
  const result=await request(app).post("/api/code-workspace/syntax-check").set("Cookie",fixture.cookie).send({repository,path:"src/example.js"}).expect(502);
  assert.equal(result.body.code,"CODE_SYNTAX_FILE_MISMATCH");assert.equal(result.body.receipt,undefined);assert.deepEqual(fixture.calls,[]);assert.deepEqual(fixture.writes,[]);
});
