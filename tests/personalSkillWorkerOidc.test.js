import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import express from "express";
import request from "supertest";
import { OAuth2Client } from "google-auth-library";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import { createPersonalSkillService } from "../src/services/personalSkillService.js";
import { createPersonalSkillsRouter, createPersonalSkillWorkerRouter } from "../src/routes/personalSkillsRouter.js";
import { personalSkillWorkerOidcConfig } from "../src/services/personalSkillWorkerAuth.js";

const path = "/api/internal/personal-skills/run-due";
const env = {
  PERSONAL_SKILL_WORKER_OIDC_AUDIENCE: "https://scheduler.synthetic.invalid/internal",
  PERSONAL_SKILL_WORKER_OIDC_SUBJECT: "123456789012345678901",
};
const secret = "synthetic-only-secret-0123456789012345";
const now = Date.now();
const timestamp = Math.floor(now / 1000);
const valid = {
  iss: "https://accounts.google.com",
  aud: env.PERSONAL_SKILL_WORKER_OIDC_AUDIENCE,
  sub: env.PERSONAL_SKILL_WORKER_OIDC_SUBJECT,
  email: "worker@synthetic-project.iam.gserviceaccount.com",
  email_verified: true,
  iat: timestamp - 1,
  exp: timestamp + 600,
};
const token = "synthetic.header.signature";

function appFor({ service, oidcEnv = {}, verifyIdToken, cronSecret = "" }) {
  const app = express();
  app.use(express.json());
  app.use("/api/personal-skills", createPersonalSkillsRouter({ service }));
  app.use("/api/internal/personal-skills", createPersonalSkillWorkerRouter({
    service, cronSecret, oidc: { env: oidcEnv, verifyIdToken, now: () => now },
  }));
  return request(app);
}

test("OIDC requires complete explicit config; disabled/partial/malformed never invokes verifier or due work", async () => {
  let verification = 0, runs = 0;
  const service = { runDue: async () => { runs++; return {}; } };
  for (const oidcEnv of [
    {}, { PERSONAL_SKILL_WORKER_OIDC_AUDIENCE: env.PERSONAL_SKILL_WORKER_OIDC_AUDIENCE },
    { PERSONAL_SKILL_WORKER_OIDC_SUBJECT: env.PERSONAL_SKILL_WORKER_OIDC_SUBJECT },
    { ...env, PERSONAL_SKILL_WORKER_OIDC_AUDIENCE: "http://synthetic.invalid" },
    { ...env, PERSONAL_SKILL_WORKER_OIDC_AUDIENCE: "https://user@synthetic.invalid/" },
    { ...env, PERSONAL_SKILL_WORKER_OIDC_AUDIENCE: "https://synthetic.invalid/?target=other" },
    { ...env, PERSONAL_SKILL_WORKER_OIDC_SUBJECT: "worker@synthetic-project.iam.gserviceaccount.com" },
  ]) {
    assert.equal(personalSkillWorkerOidcConfig(oidcEnv), null);
    const api = appFor({ service, oidcEnv, verifyIdToken: async () => { verification++; throw Error("not called"); } });
    await api.post(path).set("Authorization", "Bearer " + token).send({
      issuer: valid.iss, aud: valid.aud, subject: valid.sub,
    }).expect(401);
    assert.equal(createPersonalSkillService({ env: oidcEnv, store: createLocalDocumentStore() }).workerConfigured, false);
  }
  assert.equal(verification, 0);
  assert.equal(runs, 0);
  assert.equal(createPersonalSkillService({ env, store: createLocalDocumentStore() }).workerConfigured, true);
});

test("mounted worker requires exact verified Google claims, never trusts scheduler headers or body and denies before database work", async t => {
  const noNetwork = t.mock.method(globalThis, "fetch", async () => { throw Error("network prohibited"); });
  let claims = valid, verifyCalls = 0, runs = 0, shouldThrow = false;
  const service = { runDue: async ({ maxBatch }) => { runs++; assert.equal(maxBatch, 1); return { checked: 1, claimed: 1, committed: 1, completed: 1 }; } };
  const api = appFor({ service, oidcEnv: env, verifyIdToken: async ({ idToken, audience }) => {
    verifyCalls++;
    assert.equal(idToken, token);
    assert.equal(audience, valid.aud);
    if (shouldThrow) throw Error("synthetic private verifier error");
    return { getPayload: () => claims };
  } });
  for (const authorization of ["", "Basic " + token, "Bearer invalid", "Bearer " + "x".repeat(8193), "Bearer " + token + ", Bearer " + token]) {
    const req = api.post(path).set("X-CloudScheduler", "true").set("X-CloudScheduler-JobName", "synthetic");
    if (authorization) req.set("Authorization", authorization);
    await req.send({ maxBatch: 1, sub: valid.sub, aud: valid.aud }).expect(401);
  }
  assert.equal(verifyCalls, 0);
  for (const overrides of [
    { iss: "https://other.invalid" }, { aud: "https://wrong.invalid" },
    { aud: [valid.aud] }, { sub: "999999999999999999999" },
    { email_verified: false }, { email_verified: "true" }, { email: "somebody@synthetic.invalid" },
    { exp: timestamp }, { exp: timestamp - 1 }, { exp: String(timestamp + 600) },
    { exp: undefined }, { sub: undefined }, { email: undefined },
  ]) {
    claims = { ...valid, ...overrides };
    const refusal = await api.post(path).set("Authorization", "Bearer " + token).send({ maxBatch: 1 }).expect(401);
    assert.deepEqual(refusal.body, { error: "Unauthorized", code: "PERSONAL_SKILL_WORKER_AUTH_REQUIRED" });
    assert.equal(refusal.headers["cache-control"], "no-store");
  }
  claims = undefined;
  await api.post(path).set("Authorization", "Bearer " + token).send({ maxBatch: 1 }).expect(401);
  claims = valid;
  shouldThrow = true;
  await api.post(path).set("Authorization", "Bearer " + token).send({ maxBatch: 1 }).expect(401);
  assert.equal(runs, 0);
  shouldThrow = false;
  // A scheduler token isn't a person session and cannot read account data.
  await api.get("/api/personal-skills").set("Authorization", "Bearer " + token).expect(401);
  await api.post("/api/internal/personal-skills/other").set("Authorization", "Bearer " + token).expect(404);
  assert.equal(runs, 0);
  for (const iss of [valid.iss, "accounts.google.com"]) {
    claims = { ...valid, iss };
    const res = await api.post(path).set("Authorization", "Bearer " + token)
      .send({ maxBatch: 1, ownerId: "foreign", executionPath: "interactive" }).expect(200);
    assert.deepEqual(res.body, { checked: 1, claimed: 1, committed: 1, completed: 1 });
  }
  assert.equal(runs, 2);
  assert.equal(noNetwork.mock.callCount(), 0);
});

test("strong legacy secret still works with absent or partial OIDC config; short/incorrect secret denied", async () => {
  let runs = 0, verifyCalls = 0;
  const service = { runDue: async () => { runs++; return {}; } };
  for (const oidcEnv of [{}, { ...env, PERSONAL_SKILL_WORKER_OIDC_SUBJECT: undefined }, env]) {
    const api = appFor({ service, oidcEnv, cronSecret: secret, verifyIdToken: async () => { verifyCalls++; throw Error("not used"); } });
    await api.post(path).set("X-Reminder-Cron-Secret", "guess").expect(401);
    await api.post(path).set("X-Reminder-Cron-Secret", secret).expect(200);
  }
  const short = appFor({ service, cronSecret: "short" });
  await short.post(path).set("X-Reminder-Cron-Secret", "short").expect(401);
  assert.equal(runs, 3);
  assert.equal(verifyCalls, 0);
});

test("synthetic RSA JWT uses actual library signature verification offline; authorized due occurrence survives lost acknowledgement and two profiles stay isolated", async t => {
  // Synthetic trusted key only. Stub Google's certificate lookup with an
  // offline cert set; OAuth2Client still verifies actual JWT signature/claims.
  const noNetwork = t.mock.method(globalThis, "fetch", async () => { throw Error("network prohibited"); });
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const certificates = { fixture: publicKey.export({ type: "spki", format: "pem" }) };
  const lookup = t.mock.method(OAuth2Client.prototype, "getFederatedSignonCertsAsync",
    async () => ({ certs: certificates, format: "PEM" }));
  function jwt(payload, unsigned = false) {
    const data = [JSON.stringify({ alg: "RS256", kid: "fixture" }), JSON.stringify(payload)]
      .map(value => Buffer.from(value).toString("base64url")).join(".");
    return data + "." + (unsigned ? "invalid" : sign("RSA-SHA256", Buffer.from(data), privateKey).toString("base64url"));
  }
  const store = createLocalDocumentStore();
  let clock = Date.parse("2026-12-27T06:00:00Z");
  const createService = () => createPersonalSkillService({ store, env, now: () => clock });
  let service = createService();
  const input = {
    skillId: "marketing/campaign-file", input: { product: "Synthetic only", audience: "People", benefit: "Fact", goal: "Draft", callToAction: "Read" },
    permissions: [], budgetUnits: 0, schedule: "daily", localTime: "09:00", timezone: "Europe/Sofia",
    idempotencyKey: "synthetic-oidc-scheduled-01",
  };
  const job = await service.create("synthetic-a", input);
  const stopped = await service.create("synthetic-b", { ...input, idempotencyKey: "synthetic-oidc-scheduled-02" });
  await service.action("synthetic-b", stopped.id, "cancel");
  clock = Date.parse(job.nextRunAt);
  let api = appFor({ service, oidcEnv: env });
  for (const bad of [jwt(valid, true), jwt({ ...valid, aud: "https://wrong.invalid" }), jwt({ ...valid, sub: "999999999999999999999" })]) {
    await api.post(path).set("Authorization", "Bearer " + bad).expect(401);
  }
  const pending = (await service.list("synthetic-a"))[0];
  assert.equal(pending.result, null);
  const run = await api.post(path).set("Authorization", "Bearer " + jwt(valid)).expect(200);
  assert.equal(run.body.completed, 1);
  const completed = (await service.list("synthetic-a"))[0];
  assert.equal(completed.result.costUnits, 0);
  assert.equal(completed.result.aiProviderCalled, false);
  assert.equal(completed.result.executionPath, "due_worker");
  const artifact = completed.result.artifacts[0];
  const file = await service.artifact("synthetic-a", job.id, artifact.id);
  assert.equal(createHash("sha256").update(file.bytes).digest("hex"), artifact.sha256);
  // Discard the first result's HTTP receipt and recreate service on same store.
  service = createService();
  api = appFor({ service, oidcEnv: env });
  const retry = await api.post(path).set("Authorization", "Bearer " + jwt(valid)).expect(200);
  assert.equal(retry.body.claimed, 0);
  const recovered = (await service.list("synthetic-a"))[0];
  assert.equal(recovered.result.occurrenceId, completed.result.occurrenceId);
  assert.deepEqual(recovered.history, completed.history);
  assert.equal(recovered.history.length, 1);
  assert.equal((await service.list("synthetic-b"))[0].status, "cancelled");
  assert.equal((await service.list("synthetic-b"))[0].result, null);
  await assert.rejects(() => service.artifact("synthetic-b", job.id, artifact.id), { code: "PERSONAL_SKILL_JOB_NOT_FOUND" });
  assert.ok(lookup.mock.callCount() >= 5);
  assert.equal(noNetwork.mock.callCount(), 0);
});
