import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import { createPersonalSkillService } from "../src/services/personalSkillService.js";
import {
  createPersonalSkillsRouter,
  createPersonalSkillWorkerRouter,
} from "../src/routes/personalSkillsRouter.js";

function fixture() {
  const secret = "synthetic-only-secret-1234567890123456";
  let clock = Date.parse("2026-12-27T06:00:00Z");
  const service = createPersonalSkillService({
    now: () => clock,
    store: createLocalDocumentStore(),
    env: { REMINDER_CRON_SECRET: secret },
  });
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json());
  // Synthetic identities injected only in this test app. Production uses
  // requireOwnerSession; protectedRoutes.test.js proves anonymous refusal.
  app.use(
    "/api/personal-skills",
    (req, _res, next) => {
      if (["alice", "bob"].includes(req.get("X-Test-Profile")))
        req.owner = {
          memoryOwnerId: req.get("X-Test-Profile"),
          role: "member",
        };
      next();
    },
    createPersonalSkillsRouter({ service }),
  );
  app.use(
    "/api/internal/personal-skills",
    createPersonalSkillWorkerRouter({ service, cronSecret: secret }),
  );
  return {
    app,
    secret,
    service,
    tick: (date) => {
      clock = Date.parse(date);
    },
  };
}
const write = (api, method, path, owner, body = {}) =>
  api[method](path)
    .set("X-Test-Profile", owner)
    .set("Host", "novarium.test")
    .set("X-Forwarded-Proto", "https")
    .set("Origin", "https://novarium.test")
    .set("Sec-Fetch-Site", "same-origin")
    .send(body);
const draft = {
  skillId: "secretary/draft-file",
  input: {
    recipient: "synthetic@example.invalid",
    subject: "Draft",
    purpose: "Do not send",
  },
  permissions: [],
  budgetUnits: 0,
  schedule: "manual",
  timezone: "Europe/Sofia",
  idempotencyKey: "synthetic-idempotency-00001",
};

test("authenticated personal skill API creates, runs and downloads output; tenant scope is from auth only", async () => {
  const { app } = fixture();
  const api = request(app);
  await api.get("/api/personal-skills").expect(401);
  await api
    .post("/api/personal-skills")
    .set("X-Test-Profile", "alice")
    .set("Sec-Fetch-Site", "cross-site")
    .send(draft)
    .expect(403);
  await api
    .post("/api/personal-skills")
    .set("X-Test-Profile", "alice")
    .set("Origin", "https://unrelated.example.invalid")
    .send(draft)
    .expect(403);
  // Missing Origin, insecure transport, simple form and bodyless actions
  // never pass the cookie-authenticated mutation guard.
  await api
    .post("/api/personal-skills")
    .set("X-Test-Profile", "alice")
    .set("Host", "novarium.test")
    .set("X-Forwarded-Proto", "https")
    .send(draft)
    .expect(403);
  await api
    .post("/api/personal-skills")
    .set("X-Test-Profile", "alice")
    .set("Host", "novarium.test")
    .set("Origin", "https://novarium.test")
    .send(draft)
    .expect(403);
  await api
    .post("/api/personal-skills")
    .set("X-Test-Profile", "alice")
    .set("Host", "novarium.test")
    .set("Origin", "https://novarium.test")
    .set("X-Forwarded-Proto", "https")
    .type("form")
    .send({ skillId: "secretary/draft-file" })
    .expect(403);
  const created = await write(api, "post", "/api/personal-skills", "alice", {
    ...draft,
    ownerId: "bob",
  }).expect(201);
  const id = created.body.job.id;
  assert.equal(created.body.job.status, "ready");
  assert.equal(created.body.job.nextRunAt, null);
  const listing = await api
    .get("/api/personal-skills")
    .set("X-Test-Profile", "alice")
    .expect(200);
  assert.equal(listing.body.jobs[0].id, id);
  assert.equal(listing.body.workerConfigured, true);
  assert.equal(listing.body.workerStatus, "trigger_not_verified");
  assert.equal(listing.headers["cache-control"], "no-store");
  assert.equal(
    (
      await api
        .get("/api/personal-skills")
        .set("X-Test-Profile", "bob")
        .expect(200)
    ).body.jobs.length,
    0,
  );
  for (const action of ["run", "pause", "resume", "cancel"]) {
    await api
      .post(`/api/personal-skills/${id}/${action}`)
      .set("X-Test-Profile", "alice")
      .set("Host", "novarium.test")
      .set("X-Forwarded-Proto", "https")
      .set("Origin", "https://novarium.test")
      .expect(403);
    await api
      .post(`/api/personal-skills/${id}/${action}`)
      .set("X-Test-Profile", "alice")
      .set("Host", "novarium.test")
      .set("X-Forwarded-Proto", "https")
      .send({})
      .expect(403);
  }
  await write(api, "post", `/api/personal-skills/${id}/run`, "bob").expect(404);
  const result = await write(
    api,
    "post",
    `/api/personal-skills/${id}/run`,
    "alice",
  ).expect(200);
  assert.equal(result.body.job.status, "completed");
  assert.ok(result.body.job.result.evidence.length);
  assert.equal(result.body.job.result.artifacts[0].base64, undefined);
  await api
    .get(`/api/personal-skills/${id}/artifacts/email`)
    .set("X-Test-Profile", "bob")
    .expect(404);
  const downloaded = await api
    .get(`/api/personal-skills/${id}/artifacts/email`)
    .set("X-Test-Profile", "alice")
    .expect(200);
  assert.match(downloaded.text, /synthetic@example.invalid/u);
  assert.match(
    downloaded.headers["content-disposition"],
    /attachment; filename="email-draft.txt"/u,
  );
  assert.equal(
    downloaded.headers["x-artifact-sha256"],
    result.body.job.result.artifacts[0].sha256,
  );
  await write(api, "delete", `/api/personal-skills/${id}`, "bob").expect(404);
  await api
    .delete(`/api/personal-skills/${id}`)
    .set("X-Test-Profile", "alice")
    .expect(403);
  await write(api, "delete", `/api/personal-skills/${id}`, "alice").expect(204);
  await api
    .get(`/api/personal-skills/${id}/artifacts/email`)
    .set("X-Test-Profile", "alice")
    .expect(404);
});

test("worker refuses ordinary profile/invalid secret, ignores manual-ready, runs due scheduled job without client", async () => {
  const { app, secret, tick } = fixture();
  const api = request(app);
  const manual = await write(
    api,
    "post",
    "/api/personal-skills",
    "alice",
    draft,
  ).expect(201);
  const marketing = {
    ...draft,
    skillId: "marketing/campaign-file",
    input: {
      product: "Synthetic",
      audience: "People",
      benefit: "Draft",
      goal: "Goal",
      callToAction: "View",
    },
    idempotencyKey: "synthetic-scheduled-00001",
    schedule: "daily",
    localTime: "09:00",
  };
  const created = await write(
    api,
    "post",
    "/api/personal-skills",
    "alice",
    marketing,
  ).expect(201);
  tick(created.body.job.nextRunAt);
  const path = "/api/internal/personal-skills/run-due";
  await api.post(path).set("X-Test-Profile", "alice").expect(401);
  await api.post(path).set("X-Reminder-Cron-Secret", "guess").expect(401);
  const run = await api
    .post(path)
    .set("X-Reminder-Cron-Secret", secret)
    .send({ maxBatch: 1, ownerId: "bob" })
    .expect(200);
  assert.equal(run.body.claimed, 1);
  assert.equal(run.body.completed, 1);
  assert.doesNotMatch(
    JSON.stringify(run.body),
    /alice|bob|synthetic@example|artifact/u,
  );
  const listing = await api
    .get("/api/personal-skills")
    .set("X-Test-Profile", "alice")
    .expect(200);
  assert.equal(
    listing.body.jobs.find(({ id }) => id === manual.body.job.id).status,
    "ready",
  );
  const done = listing.body.jobs.find(({ id }) => id === created.body.job.id);
  assert.equal(done.status, "queued");
  assert.equal(done.checkpoint.status, "completed");
  const again = await api
    .post(path)
    .set("X-Reminder-Cron-Secret", secret)
    .expect(200);
  assert.equal(again.body.claimed, 0);
});
