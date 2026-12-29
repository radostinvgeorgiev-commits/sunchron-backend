import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { inflateRawSync } from "node:zlib";
import express from "express";
import { JSDOM } from "jsdom";
import request from "supertest";
import { taskCard } from "../public/v2/day.mjs";
import { renderSkillForm, validPersonalResult } from "../public/v2/personal-skills.mjs";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import { createPersonalSkillService, PERSONAL_SKILL_COLLECTION } from "../src/services/personalSkillService.js";
import {
  createPersonalSkillsRouter,
  createPersonalSkillWorkerRouter,
} from "../src/routes/personalSkillsRouter.js";

function fixture(options = {}) {
  const { ownerProfile = null, ...serviceOptions } = options;
  const secret = "synthetic-only-secret-1234567890123456";
  let clock = Date.parse("2026-12-27T06:00:00Z");
  const service = createPersonalSkillService({
    now: () => clock,
    store: createLocalDocumentStore(),
    env: { REMINDER_CRON_SECRET: secret },
    ...serviceOptions,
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
          role: req.get("X-Test-Profile") === ownerProfile ? "owner" : "member",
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

test("artifact receipt pins the displayed occurrence and digest; recurring output cannot silently replace it", async () => {
  const store = createLocalDocumentStore();
  const { app, secret, tick } = fixture({ store });
  const api = request(app);
  const created = await write(api, "post", "/api/personal-skills", "alice", {
    ...draft,
    skillId: "marketing/campaign-file",
    input: { product: "Synthetic", audience: "People", benefit: "Draft", goal: "Goal", callToAction: "View" },
    idempotencyKey: "synthetic-pinned-receipt-01",
    schedule: "daily",
    localTime: "09:00",
  }).expect(201);
  const jobId = created.body.job.id;
  const worker = async (when) => {
    tick(when);
    await api.post("/api/internal/personal-skills/run-due").set("X-Reminder-Cron-Secret", secret).expect(200);
    const listing = await api.get("/api/personal-skills").set("X-Test-Profile", "alice").expect(200);
    return listing.body.jobs.find((job) => job.id === jobId);
  };
  const path = `/api/personal-skills/${jobId}/artifacts/campaign`;
  const link = (result) => `${path}?occurrenceId=${result.occurrenceId}&sha256=${result.artifacts[0].sha256}`;
  const get = (url, who = "alice") => api.get(url).set("X-Test-Profile", who);
  const first = await worker(created.body.job.nextRunAt);
  const firstUrl = link(first.result);
  const downloaded = await get(firstUrl).expect(200);
  assert.equal(downloaded.headers["x-artifact-sha256"], first.result.artifacts[0].sha256);
  assert.equal(downloaded.headers["cache-control"], "no-store");
  await get(firstUrl, "bob").expect(404);
  await api.get(firstUrl).expect(401);
  const second = await worker(first.nextRunAt);
  assert.equal(second.result.artifacts[0].id, first.result.artifacts[0].id);
  assert.notEqual(second.result.occurrenceId, first.result.occurrenceId);
  assert.notEqual(second.result.artifacts[0].sha256, first.result.artifacts[0].sha256);
  const secondUrl = link(second.result);
  const stale = await get(firstUrl).expect(409);
  assert.equal(stale.body.code, "PERSONAL_SKILL_ARTIFACT_STALE");
  assert.equal(stale.headers["x-artifact-sha256"], undefined);
  assert.equal(stale.headers["content-disposition"], undefined);
  assert.doesNotMatch(stale.text, /Synthetic|campaign-calendar/u);
  await get(firstUrl, "bob").expect(404);
  // Same digest, wrong occurrence and vice versa both fail closed.
  await get(`${path}?occurrenceId=${first.result.occurrenceId}&sha256=${second.result.artifacts[0].sha256}`).expect(409);
  await get(`${path}?occurrenceId=${second.result.occurrenceId}&sha256=${first.result.artifacts[0].sha256}`).expect(409);
  await get(`${path}?occurrenceId=${second.result.occurrenceId}`).expect(400);
  await get(`${path}?sha256=${second.result.artifacts[0].sha256}`).expect(400);
  await get(`${secondUrl}&occurrenceId=${second.result.occurrenceId}`).expect(400);
  // Malformed or unknown markers never degrade into latest-only legacy URLs,
  // whether the HTTP query parser would keep a key literal or parse a nest.
  const currentOccurrence = second.result.occurrenceId, currentSha = second.result.artifacts[0].sha256;
  for (const malformed of [
    `${path}?occurrenceId%5B%5D=${currentOccurrence}&sha256%5B%5D=${currentSha}`,
    `${path}?OccurrenceId=${currentOccurrence}&SHA256=${currentSha}`,
    `${path}?occurrenceId%5Bvalue%5D=${currentOccurrence}&sha256%5Bvalue%5D=${currentSha}`,
    `${path}?arbitrary=fixture`,
    `${secondUrl}&arbitrary=fixture`,
    `${path}?__proto__=fixture`,
  ]) {
    const malformedResult = await get(malformed).expect(400);
    assert.equal(malformedResult.headers["content-disposition"], undefined);
    assert.equal(malformedResult.headers["x-artifact-sha256"], undefined);
    await get(malformed, "bob").expect(404);
  }
  const latest = await get(secondUrl).expect(200);
  assert.equal(latest.headers["x-artifact-sha256"], second.result.artifacts[0].sha256);
  assert.equal(createHash("sha256").update(latest.text, "utf8").digest("hex"), second.result.artifacts[0].sha256);
  assert.equal(createHash("sha256").update(downloaded.text, "utf8").digest("hex"), first.result.artifacts[0].sha256);
  assert.notEqual(latest.text, downloaded.text);
  // Legacy path is latest-only, deliberately does not pretend to be pinned.
  assert.equal((await get(path).expect(200)).headers["x-artifact-sha256"], second.result.artifacts[0].sha256);
  // Matching metadata alone isn't sufficient; corrupt only the synthetic
  // stored bytes in place and verify that no file can be delivered.
  const row = await store.get(PERSONAL_SKILL_COLLECTION, jobId);
  const bytes = Buffer.from(row.data.result.artifacts[0].base64, "base64");
  bytes[0] ^= 1;
  row.data.result.artifacts[0].base64 = bytes.toString("base64");
  await store.commitOperations([{ type: "set", collection: PERSONAL_SKILL_COLLECTION, id: jobId, data: row.data, updateTime: row.updateTime }]);
  const corrupt = await get(secondUrl).expect(503);
  assert.equal(corrupt.body.code, "PERSONAL_SKILL_ARTIFACT_INVALID");
  assert.equal(corrupt.headers["content-disposition"], undefined);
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
    .send({ maxBatch: 1, ownerId: "bob", executionPath: "interactive" })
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
  assert.equal(done.result.executionPath, "due_worker");
  assert.equal(done.history.at(-1).executionPath, "due_worker");
  assert.deepEqual(
    (
      await api
        .get("/api/personal-skills")
        .set("X-Test-Profile", "bob")
        .expect(200)
    ).body.jobs,
    [],
  );
  const again = await api
    .post(path)
    .set("X-Reminder-Cron-Secret", secret)
    .expect(200);
  assert.equal(again.body.claimed, 0);
});

test("avatar prepares closed personal workflows per authenticated account; no run or owner dispatch", async () => {
  const { app, service } = fixture();
  const api = request(app);
  const path = "/api/personal-skills/assistant/prepare";
  const payload = {
    workflow: "secretary/draft-file",
    input: draft.input,
    permissions: [],
    timezone: "Europe/Sofia",
    confirmed: true,
    idempotencyKey: "avatar-synthetic-001",
  };
  await api.post(path).send(payload).expect(401);
  for (const extra of [
    { ownerId: "bob" },
    { role: "owner" },
    { scope: "project" },
    { tool: "code.write" },
    { assistant: "custom:12345678" },
    { workflow: "code.copilot-task" },
    { workflow: "infrastructure.googlecloud.write" },
    { permissions: ["mail.send"] },
    { confirmed: false },
    { schedule: "daily" },
    { input: { ...payload.input, model: "owner" } },
  ])
    await write(api, "post", path, "alice", { ...payload, ...extra }).expect(
      400,
    );
  const alice = (await write(api, "post", path, "alice", payload).expect(201))
    .body.job;
  const bob = (
    await write(api, "post", path, "bob", {
      ...payload,
      input: { ...draft.input, purpose: "Bob's isolated fixture" },
    }).expect(201)
  ).body.job;
  assert.notEqual(alice.id, bob.id);
  assert.equal(alice.status, "ready");
  assert.equal(alice.result, null);
  assert.equal(alice.nextRunAt, null);
  const repeat = (await write(api, "post", path, "alice", payload).expect(201))
    .body.job;
  assert.equal(repeat.id, alice.id);
  await service.runDue({ maxBatch: 10 });
  assert.equal((await service.list("alice"))[0].status, "ready");
  await write(
    api,
    "post",
    `/api/personal-skills/${alice.id}/run`,
    "bob",
  ).expect(404);
  const ran = (
    await write(
      api,
      "post",
      `/api/personal-skills/${alice.id}/run`,
      "alice",
    ).expect(200)
  ).body.job;
  assert.equal(ran.status, "completed");
  assert.ok(ran.result.evidence.length);
  assert.equal((await service.list("bob"))[0].status, "ready");
  await api
    .get(`/api/personal-skills/${alice.id}/artifacts/email`)
    .set("X-Test-Profile", "bob")
    .expect(404);
  const file = await api
    .get(`/api/personal-skills/${alice.id}/artifacts/email`)
    .set("X-Test-Profile", "alice")
    .expect(200);
  assert.equal(
    file.headers["x-artifact-sha256"],
    ran.result.artifacts[0].sha256,
  );
  assert.doesNotMatch(file.text, /Bob's isolated fixture/u);
});

test("avatar routes calendar, real XLSX and marketing to their existing own-account executors only after run", async () => {
  const reads = [];
  const { app } = fixture({
    calendarSession: async (ownerId) => `fixture-${ownerId}`,
    readCalendar: async (session) => {
      reads.push(session);
      return {
        events: [
          {
            id: "fixture-1",
            title: session,
            start: "2026-12-27T09:00:00Z",
            end: "2026-12-27T09:30:00Z",
          },
        ],
        truncated: false,
      };
    },
  });
  const api = request(app);
  const path = "/api/personal-skills/assistant/prepare";
  const prepare = async (owner, workflow, input, permissions, suffix) =>
    (
      await write(api, "post", path, owner, {
        workflow,
        input,
        permissions,
        timezone: "Europe/Sofia",
        confirmed: true,
        idempotencyKey: `avatar-synthetic-${suffix}`,
      }).expect(201)
    ).body.job;
  const calendar = await prepare(
    "alice",
    "secretary/calendar-plan",
    {},
    ["calendar.read"],
    "002",
  );
  const otherCalendar = await prepare(
    "bob",
    "secretary/calendar-plan",
    {},
    ["calendar.read"],
    "002",
  );
  const csv = await prepare(
    "alice",
    "accountant/reconcile-csv",
    {
      sourceName: "Synthetic cash report",
      csv: "reference,expected,actual,currency\nTest,47.31,46.31,EUR\n",
    },
    [],
    "003",
  );
  const marketing = await prepare(
    "alice",
    "marketing/campaign-file",
    {
      product: "Fixture",
      audience: "Fixture audience",
      benefit: "Provided fact",
      goal: "Draft",
      callToAction: "Read",
    },
    [],
    "004",
  );
  assert.deepEqual(reads, []);
  for (const [owner, job] of [
    ["alice", calendar],
    ["bob", otherCalendar],
    ["alice", csv],
    ["alice", marketing],
  ]) {
    assert.equal(job.status, "ready");
    const result = (
      await write(
        api,
        "post",
        `/api/personal-skills/${job.id}/run`,
        owner,
      ).expect(200)
    ).body.job;
    assert.equal(result.status, "completed");
    assert.equal(result.result.aiProviderCalled, false);
    assert.ok(result.result.evidence.length);
    assert.ok(
      result.result.artifacts.every((item) => item.sha256 && item.bytes > 0),
    );
    if (job === calendar || job === otherCalendar) {
      const file = await api
        .get(
          `/api/personal-skills/${job.id}/artifacts/${result.result.artifacts[0].id}`,
        )
        .set("X-Test-Profile", owner)
        .expect(200);
      assert.match(file.text, new RegExp(`fixture-${owner}`, "u"));
      assert.doesNotMatch(
        file.text,
        new RegExp(owner === "alice" ? "fixture-bob" : "fixture-alice", "u"),
      );
    }
    if (job === csv) {
      const file = result.result.artifacts.find((x) =>
        x.filename.endsWith(".xlsx"),
      );
      assert.ok(file);
      const downloaded = await api
        .get(`/api/personal-skills/${job.id}/artifacts/${file.id}`)
        .set("X-Test-Profile", owner)
        .expect(200);
      assert.equal(downloaded.headers["x-artifact-sha256"], file.sha256);
    }
  }
  assert.deepEqual(reads, ["fixture-alice", "fixture-bob"]);
});

test("avatar composer structured draft proposal is read-only, scope/price verified, manual prepare and actual artifact shared by owner/public", async t => {
  const { app, service } = fixture({ ownerProfile: "alice" });
  const api = request(app);
  const external=t.mock.method(globalThis,"fetch",async()=>{throw Error("No model or external write")});
  const send=(host,who,path,payload)=>api.post(path).set("X-Test-Profile",who).set("Host",host)
    .set("X-Forwarded-Proto","https").set("Origin","https://"+host).set("Sec-Fetch-Site","same-origin").send(payload);
  const previewPath="/api/personal-skills/assistant/preview", preparePath="/api/personal-skills/assistant/prepare";
  const base={workflow:"secretary/draft-file",input:draft.input,permissions:[],timezone:"Europe/Sofia",idempotencyKey:"preview-test-0123456789"};
  await api.post(previewPath).send(base).expect(401);
  await api.post(previewPath).set("X-Test-Profile","alice").set("Host","cloudaicore.com")
    .set("X-Forwarded-Proto","https").set("Origin","https://evil.invalid").send(base).expect(403);
  for(const forged of [
    {ownerId:"bob"},{role:"owner"},{workflow:"code.write"},{workflow:"secretary/calendar-plan"},
    {permissions:["mail.send"]},{costUnits:0},{confirmed:true},{input:{...base.input,subject:"bad\nheader"}},
    {input:{...base.input,purpose:""}},{timezone:"Invalid/Zone"},{idempotencyKey:"bad"},
  ]) await send("cloudaicore.com","alice",previewPath,{...base,...forged}).expect(400);
  const a=(await send("cloudaicore.com","alice",previewPath,base).expect(200)).body.proposal;
  const bInput={...base,input:{...draft.input,purpose:"Public isolated fixture draft."}};
  const b=(await send("novariumai.com","bob",previewPath,bInput).expect(200)).body.proposal;
  for(const item of [a,b]){
    assert.equal(item.workflow,base.workflow);assert.equal(item.version,"1");assert.equal(item.status,"awaiting-confirmation");
    assert.equal(item.scope,"account");assert.equal(item.mode,"executable");assert.deepEqual(item.permissions,[]);
    assert.equal(item.costUnits,0);assert.equal(item.maximumUnits,0);assert.equal(item.requiresConfirmation,true);
    assert.equal(item.schedule,"manual");assert.equal(item.artifactType,"text/plain");
    assert.match(item.previewDigest,/^[a-f0-9]{64}$/u);
    assert.equal(item.id,undefined);assert.equal(item.job,undefined);
    assert.doesNotMatch(JSON.stringify(item),/synthetic@example.invalid|Public isolated fixture draft/u);
  }
  assert.notEqual(a.previewDigest,b.previewDigest);
  const sameOther=(await send("novariumai.com","bob",previewPath,base).expect(200)).body.proposal;
  assert.notEqual(a.previewDigest,sameOther.previewDigest); // account bound
  assert.deepEqual(await service.list("alice"),[]);assert.deepEqual(await service.list("bob"),[]);
  await send("cloudaicore.com","alice",preparePath,{...base,previewDigest:a.previewDigest,confirmed:false}).expect(400);
  await send("novariumai.com","bob",preparePath,{...base,previewDigest:a.previewDigest,confirmed:true}).expect(400);
  await send("cloudaicore.com","alice",preparePath,{...base,input:{...base.input,purpose:"Changed after preview"},previewDigest:a.previewDigest,confirmed:true}).expect(400);
  await send("cloudaicore.com","alice",preparePath,{...base,idempotencyKey:"new-key-12345678901234",previewDigest:a.previewDigest,confirmed:true}).expect(400);
  assert.deepEqual(await service.list("alice"),[]);assert.deepEqual(await service.list("bob"),[]);
  for(const [host,who,payload,preview] of [["cloudaicore.com","alice",base,a],["novariumai.com","bob",bInput,b]]){
    const req={...payload,previewDigest:preview.previewDigest,confirmed:true};
    const job=(await send(host,who,preparePath,req).expect(201)).body.job;
    assert.equal(job.status,"ready");assert.equal(job.result,null);assert.equal(job.nextRunAt,null);
    assert.equal((await send(host,who,preparePath,req).expect(201)).body.job.id,job.id);
    await service.runDue({maxBatch:10});assert.equal((await service.list(who))[0].status,"ready");
    const wrong=who==="alice"?"bob":"alice";
    await send(host,wrong,`/api/personal-skills/${job.id}/run`,{}).expect(404);
    const complete=(await send(host,who,`/api/personal-skills/${job.id}/run`,{}).expect(200)).body.job;
    assert.equal(complete.status,"completed");assert.equal(complete.result.costUnits,0);assert.equal(complete.result.aiProviderCalled,false);
    assert.ok(complete.result.evidence.length>0);
    const artifact=await api.get(`/api/personal-skills/${job.id}/artifacts/email`).set("Host",host).set("X-Test-Profile",who).expect(200);
    assert.equal(artifact.headers["x-artifact-sha256"],complete.result.artifacts[0].sha256);
    assert.ok(artifact.text.includes(payload.input.purpose));
    await api.get(`/api/personal-skills/${job.id}/artifacts/email`).set("Host",host).set("X-Test-Profile",wrong).expect(404);
  }
  assert.equal(external.mock.callCount(),0);
});

test("owner and member prepare exact business and meeting workflow previews, run only manually, produce private evidence", async () => {
  const {app, service} = fixture({ownerProfile:"alice"});
  const api = request(app);
  const items = [
    ["alice", "business/unit-economics-report", {currency:"EUR", price:"12.30", variableCost:"5.10", fixedCosts:"100.01", quantity:"20"}, "report", /Месечен оперативен резултат: 43.99/u],
    ["bob", "business/meeting-action-register", {title:"Synthetic meeting", actions:"=SUM(1,2) | Test | 2027-01-31\nCheck totals | |", decisions:"Approved fixture decision"}, "csv", /"'=SUM\(1,2\)","Test","2027-01-31"/u],
  ];
  for (const [owner, workflow, input, artifactId, pattern] of items) {
    const other=owner==="alice"?"bob":"alice";
    const payload={workflow,input,permissions:[],timezone:"Europe/Sofia",idempotencyKey:"new-fixture-unique-12345"};
    const preview=(await write(api,"post","/api/personal-skills/assistant/preview",owner,payload).expect(200)).body.proposal;
    assert.equal(preview.costUnits,0);
    assert.deepEqual(preview.permissions,[]);
    assert.deepEqual(await service.list(owner),[]);
    await write(api,"post","/api/personal-skills/assistant/preview",owner,{...payload,permissions:["code.write"]}).expect(400);
    await write(api,"post","/api/personal-skills/assistant/prepare",owner,{...payload,confirmed:false,previewDigest:preview.previewDigest}).expect(400);
    await write(api,"post","/api/personal-skills/assistant/prepare",owner,{...payload,input:{...input,[workflow.includes("economics")?"quantity":"title"]:"2"},confirmed:true,previewDigest:preview.previewDigest}).expect(400);
    await write(api,"post","/api/personal-skills/assistant/prepare",other,{...payload, confirmed:true,previewDigest:preview.previewDigest}).expect(400);
    const prepared=(await write(api,"post","/api/personal-skills/assistant/prepare",owner,{...payload,confirmed:true,previewDigest:preview.previewDigest}).expect(201)).body.job;
    assert.equal(prepared.status,"ready");
    assert.equal((await service.runDue()).claimed,0);
    await write(api,"post",`/api/personal-skills/${prepared.id}/run`,other).expect(404);
    const done=(await write(api,"post",`/api/personal-skills/${prepared.id}/run`,owner).expect(200)).body.job;
    assert.equal(done.status,"completed");
    assert.equal(done.result.costUnits,0);
    assert.equal(done.result.aiProviderCalled,false);
    const path=`/api/personal-skills/${done.id}/artifacts/${artifactId}`;
    const downloaded=await api.get(path).set("X-Test-Profile",owner).expect(200);
    assert.match(downloaded.text,pattern);
    assert.equal(downloaded.headers["x-artifact-sha256"],done.result.artifacts.find(a=>a.id===artifactId).sha256);
    await api.get(path).set("X-Test-Profile",other).expect(404);
  }
  for(const [workflow,input] of [
    ["business/unit-economics-report",{currency:"EUR",price:"0",variableCost:"0",fixedCosts:"0",quantity:"0"}],
    ...["JPY","KWD","ZZZ"].map(currency=>["business/unit-economics-report",{currency,price:"5.00",variableCost:"2.00",fixedCosts:"3.00",quantity:"1"}]),
    ["business/meeting-action-register",{title:"Bad date",actions:"Fixture | Test | 2027-02-29"}],
  ]) await write(api,"post","/api/personal-skills/assistant/preview","alice",{workflow,input,permissions:[],timezone:"Europe/Sofia",idempotencyKey:"invalid-fixture-key-12345"}).expect(400);
});

test("a failed due-row claim does not starve later due work; partial HTTP receipt retries without duplicate", async () => {
  for (const secondOwner of ["bob", "alice"]) {
    const underlying = createLocalDocumentStore();
    let failId = null, injectedErrors = 0;
    const store = {
      ...underlying,
      async get(collection, id, options) {
        if (collection === PERSONAL_SKILL_COLLECTION && id === failId) {
          failId = null;
          injectedErrors++;
          throw new Error("private synthetic storage failure");
        }
        return underlying.get(collection, id, options);
      },
    };
    const { app, secret, tick } = fixture({ store });
    const api = request(app);
    const scheduled = {
      ...draft,
      skillId: "marketing/campaign-file",
      input: { product: "Synthetic fixture", audience: "People", benefit: "Draft", goal: "Goal", callToAction: "View" },
      schedule: "daily",
      localTime: "09:00",
      idempotencyKey: "synthetic-first-due-00001",
    };
    const first = (await write(api, "post", "/api/personal-skills", "alice", scheduled).expect(201)).body.job;
    const second = (await write(api, "post", "/api/personal-skills", secondOwner, {
      ...scheduled,
      localTime: "09:01",
      idempotencyKey: "synthetic-second-due-0002",
    }).expect(201)).body.job;
    const manual = (await write(api, "post", "/api/personal-skills", "alice", draft).expect(201)).body.job;
    tick(second.nextRunAt);
    failId = first.id;
    const path = "/api/internal/personal-skills/run-due";
    const run = () => api.post(path).set("X-Reminder-Cron-Secret", secret).send({ maxBatch: 2 });
    const partial = await run().expect(503);
    assert.deepEqual(partial.body, {
      checked: 2, claimed: 1, committed: 1, completed: 1,
      checkedAt: second.nextRunAt,
      workerErrors: 1, code: "PERSONAL_SKILL_WORKER_PARTIAL_FAILURE",
    });
    assert.equal(injectedErrors, 1);
    assert.doesNotMatch(JSON.stringify(partial.body), /private synthetic|alice|bob|artifact|Synthetic fixture/u);
    const jobs = async (owner) => (await api.get("/api/personal-skills").set("X-Test-Profile", owner).expect(200)).body.jobs;
    const firstBefore = (await jobs("alice")).find(({ id }) => id === first.id);
    const secondBefore = (await jobs(secondOwner)).find(({ id }) => id === second.id);
    assert.equal(firstBefore.result, null);
    assert.equal(firstBefore.history.length, 0);
    assert.equal(secondBefore.history.length, 1);
    assert.equal(secondBefore.result.executionPath, "due_worker");
    assert.equal(secondBefore.result.costUnits, 0);
    assert.equal(secondBefore.result.aiProviderCalled, false);
    const retried = await run().expect(200);
    assert.equal(retried.body.claimed, 1);
    assert.equal(retried.body.completed, 1);
    assert.equal(retried.body.workerErrors, undefined);
    const aliceJobs = await jobs("alice");
    const firstAfter = aliceJobs.find(({ id }) => id === first.id);
    const secondAfter = (await jobs(secondOwner)).find(({ id }) => id === second.id);
    assert.equal(firstAfter.history.length, 1);
    assert.equal(firstAfter.result.executionPath, "due_worker");
    assert.equal(secondAfter.history.length, 1);
    assert.equal(secondAfter.result.occurrenceId, secondBefore.result.occurrenceId);
    assert.equal(secondAfter.result.artifacts[0].sha256, secondBefore.result.artifacts[0].sha256);
    assert.equal(aliceJobs.find(({ id }) => id === manual.id).status, "ready");
    assert.equal((await run().expect(200)).body.claimed, 0);
    if (secondOwner !== "alice") {
      assert.equal(aliceJobs.some(({ id }) => id === second.id), false);
      assert.equal((await jobs("bob")).some(({ id }) => id === first.id), false);
    }
  }
});

test("a partial due-worker finish and lease retry preserve the later job's pinned receipt until its own next occurrence", async () => {
  const underlying = createLocalDocumentStore();
  let failId = null, injectedErrors = 0;
  const store = {
    ...underlying,
    async commitOperations(operations) {
      if (failId && operations.some((op) => op.collection === PERSONAL_SKILL_COLLECTION &&
        op.id === failId && op.type === "set" && op.data?.lease === null)) {
        injectedErrors++;
        throw new Error("synthetic finish outage private fixture");
      }
      return underlying.commitOperations(operations);
    },
  };
  const { app, secret, tick } = fixture({ store });
  const api = request(app);
  const scheduled = {
    ...draft,
    skillId: "marketing/campaign-file",
    input: { product: "Synthetic cross-feature", audience: "People", benefit: "Draft", goal: "Goal", callToAction: "View" },
    schedule: "daily", localTime: "09:00", idempotencyKey: "synthetic-combined-first-01",
  };
  const first = (await write(api, "post", "/api/personal-skills", "alice", scheduled).expect(201)).body.job;
  const second = (await write(api, "post", "/api/personal-skills", "alice", {
    ...scheduled, localTime: "09:01", idempotencyKey: "synthetic-combined-second-02",
  }).expect(201)).body.job;
  const worker = () => api.post("/api/internal/personal-skills/run-due").set("X-Reminder-Cron-Secret", secret).send({ maxBatch: 2 });
  const jobs = async () => (await api.get("/api/personal-skills").set("X-Test-Profile", "alice").expect(200)).body.jobs;
  const find = (rows, id) => rows.find(row => row.id === id);
  const artifactPath = `/api/personal-skills/${second.id}/artifacts/campaign`;
  const link = result => `${artifactPath}?occurrenceId=${result.occurrenceId}&sha256=${result.artifacts[0].sha256}`;
  const get = (url, who="alice") => api.get(url).set("X-Test-Profile", who);
  tick(second.nextRunAt);
  failId = first.id;
  const partial = await worker().expect(503);
  assert.equal(partial.body.code, "PERSONAL_SKILL_WORKER_PARTIAL_FAILURE");
  assert.equal(partial.body.claimed, 2);
  assert.equal(partial.body.committed, 1);
  assert.equal(partial.body.completed, 1);
  assert.equal(partial.body.workerErrors, 1);
  assert.ok(injectedErrors > 0);
  assert.doesNotMatch(partial.text, /Synthetic|private fixture|alice/u);
  const before = await jobs();
  const firstStalled = find(before, first.id), later = find(before, second.id);
  assert.equal(firstStalled.status, "running");assert.equal(firstStalled.result, null);assert.equal(firstStalled.history.length, 0);
  assert.equal(later.history.length, 1);assert.equal(later.result.costUnits, 0);assert.equal(later.result.aiProviderCalled, false);
  const pinned = link(later.result);
  const initial = await get(pinned).expect(200);
  const expectedHash = later.result.artifacts[0].sha256;
  assert.equal(initial.headers["x-artifact-sha256"], expectedHash);
  assert.equal(createHash("sha256").update(initial.text,"utf8").digest("hex"), expectedHash);
  await get(pinned,"bob").expect(404);await api.get(pinned).expect(401);
  failId = null;
  assert.equal((await worker().expect(200)).body.claimed, 0); // first still has a live lease
  tick(new Date(Date.parse(second.nextRunAt) + 60_001).toISOString());
  const retry = await worker().expect(200);
  assert.equal(retry.body.claimed, 1);assert.equal(retry.body.completed, 1);assert.equal(retry.body.workerErrors, undefined);
  const after = await jobs(), secondAfter = find(after,second.id);
  assert.equal(find(after,first.id).history.length, 1);assert.equal(secondAfter.history.length, 1);
  assert.equal(secondAfter.result.occurrenceId, later.result.occurrenceId);
  assert.equal(secondAfter.result.artifacts[0].sha256, expectedHash);
  const redownload = await get(pinned).expect(200);
  assert.equal(redownload.text, initial.text);assert.equal(redownload.headers["x-artifact-sha256"], expectedHash);
  assert.equal((await worker().expect(200)).body.claimed, 0);
  // The next daily recurrence, not a retry of the first row, changes the
  // selected job's manifest. The old pinned receipt must now fail closed.
  tick(secondAfter.nextRunAt);
  const next = await worker().expect(200);assert.equal(next.body.completed, 2);
  const subsequent = find(await jobs(),second.id);
  assert.notEqual(subsequent.result.occurrenceId, later.result.occurrenceId);
  assert.notEqual(subsequent.result.artifacts[0].sha256, expectedHash);
  const stale = await get(pinned).expect(409);
  assert.equal(stale.body.code, "PERSONAL_SKILL_ARTIFACT_STALE");
  assert.equal(stale.headers["content-disposition"],undefined);assert.equal(stale.headers["x-artifact-sha256"],undefined);
  await get(pinned,"bob").expect(404);await api.get(pinned).expect(401);
  const fresh = await get(link(subsequent.result)).expect(200);
  assert.equal(createHash("sha256").update(fresh.text,"utf8").digest("hex"),subsequent.result.artifacts[0].sha256);
});

test("owner and member accountant previews bind exact CSV bytes; only explicit manual run produces private verified artifacts", async t => {
  const { app, service } = fixture({ ownerProfile: "alice" });
  const api = request(app);
  const external = t.mock.method(globalThis, "fetch", async () => { throw Error("No external calls"); });
  const previewPath = "/api/personal-skills/assistant/preview";
  const preparePath = "/api/personal-skills/assistant/prepare";
  const send = (host, who, path, body) => api.post(path)
    .set("X-Test-Profile", who).set("Host", host)
    .set("X-Forwarded-Proto", "https").set("Origin", "https://" + host)
    .set("Sec-Fetch-Site", "same-origin").send(body);
  const base = {
    workflow: "accountant/reconcile-csv",
    input: {
      sourceName: "private-fixture.csv",
      csv: "\uFEFFreference,expected,actual,currency\r\nprivate-fixture-A,47.31,46.01,EUR\r\nprivate-fixture-B,1.02,1.02,EUR\r\n",
    },
    permissions: [],
    timezone: "Europe/Sofia",
    idempotencyKey: "accountant-preview-test-001",
  };
  await api.post(previewPath).send(base).expect(401);
  for (const [host, who] of [["cloudaicore.com", "alice"], ["novariumai.com", "bob"]]) {
    const other = who === "alice" ? "bob" : "alice";
    await send(host, who, previewPath, { ...base, permissions: ["calendar.read"] }).expect(400);
    await send(host, who, previewPath, {
      ...base, input: { ...base.input, csv: "reference,expected,actual,currency\ninvalid,=2,3,EUR" },
    }).expect(400);
    const response = await send(host, who, previewPath, base).expect(200);
    const preview = response.body.proposal;
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(preview.workflow, base.workflow);
    assert.equal(preview.artifactType, "text/csv");
    assert.equal(preview.schedule, "manual");
    assert.equal(preview.status, "awaiting-confirmation");
    assert.equal(preview.requiresConfirmation, true);
    assert.equal(preview.costUnits, 0);
    assert.equal(preview.maximumUnits, 0);
    assert.deepEqual(preview.permissions, []);
    assert.match(preview.previewDigest, /^[a-f0-9]{64}$/u);
    assert.doesNotMatch(response.text, /private-fixture|47\.31|46\.01/u);
    assert.deepEqual(await service.list(who), []);

    const req = { ...base, confirmed: true, previewDigest: preview.previewDigest };
    const mismatch = async (payload, profile = who) => {
      const result = await send(host, profile, preparePath, payload).expect(400);
      assert.equal(result.body.code, "CONSUMER_ASSISTANT_PREVIEW_MISMATCH");
      assert.doesNotMatch(result.text, /private-fixture|47\.31|46\.01/u);
    };
    await send(host, who, preparePath, { ...req, confirmed: false }).expect(400);
    await mismatch(req, other);
    await mismatch({ ...req, idempotencyKey: "different-preview-nonce-002" });
    await mismatch({ ...req, input: { ...base.input, csv: base.input.csv.replace("46.01", "46.02") } });
    await mismatch({ ...req, input: { ...base.input, csv: base.input.csv.replaceAll("\r\n", "\n") } });
    await mismatch({ ...req, input: { ...base.input, sourceName: "changed.csv" } });
    await mismatch({ ...req, previewDigest: "f".repeat(64) });
    assert.deepEqual(await service.list(who), []);

    const job = (await send(host, who, preparePath, req).expect(201)).body.job;
    assert.equal(job.status, "ready");
    assert.equal(job.schedule, "manual");
    assert.equal(job.nextRunAt, null);
    assert.equal(job.result, null);
    assert.equal((await send(host, who, preparePath, req).expect(201)).body.job.id, job.id);
    assert.equal((await service.list(who)).length, 1);
    assert.equal((await service.runDue()).claimed, 0);
    const runPath = `/api/personal-skills/${job.id}/run`;
    await send(host, other, runPath, {}).expect(404);
    const done = (await send(host, who, runPath, {}).expect(200)).body.job;
    assert.equal(done.status, "completed");
    assert.equal(done.result.costUnits, 0);
    assert.equal(done.result.aiProviderCalled, false);
    assert.deepEqual(done.result.artifacts.map(x => x.id), ["csv", "xlsx", "evidence"]);
    for (const file of done.result.artifacts) {
      assert.equal(file.base64, undefined);
      const path = `/api/personal-skills/${job.id}/artifacts/${file.id}?occurrenceId=${done.result.occurrenceId}&sha256=${file.sha256}`;
      const get = profile => api.get(path).set("Host", host).set("X-Test-Profile", profile);
      await get(other).expect(404);
      const downloaded = await get(who).buffer(true).parse((res, callback) => {
        const chunks = [];
        res.on("data", chunk => chunks.push(Buffer.from(chunk)));
        res.on("end", () => callback(null, Buffer.concat(chunks)));
        res.on("error", callback);
      }).expect(200);
      assert.equal(downloaded.headers["x-artifact-sha256"], file.sha256);
      assert.equal(downloaded.headers["cache-control"], "no-store");
      assert.equal(createHash("sha256").update(downloaded.body).digest("hex"), file.sha256);
      if (file.id === "csv")
        assert.match(downloaded.body.toString(), /TOTAL,48\.33,47\.03,EUR,-1\.30/u);
      if (file.id === "xlsx")
        assert.equal(downloaded.body.subarray(0, 4).toString("hex"), "504b0304");
      if (file.id === "evidence") {
        const proof = JSON.parse(downloaded.body);
        assert.equal(proof.sourceSha256, createHash("sha256").update(base.input.csv).digest("hex"));
        assert.deepEqual([proof.expected, proof.actual, proof.difference, proof.mismatches], ["48.33", "47.03", "-1.30", 1]);
      }
    }
  }
  assert.equal(external.mock.callCount(), 0);
});

test("avatar accountant request reaches My Day and downloads the exact verified one-shot artifacts", async () => {
  const { app, service } = fixture();
  const api = request(app);
  const dom = new JSDOM("<div id='form'></div>", { url: "https://novarium.test/" });
  const previousDocument = globalThis.document;
  const previousFetch = globalThis.fetch;
  const calls = [];
  let profile = "alice";
  const csv = "reference,expected,actual,currency\nARTIFACT-TEST,47.31,46.31,EUR\n";
  const waitFor = async (condition) => {
    for (let i = 0; i < 100; i++) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail("Timed out waiting for the local UI");
  };
  const getJobs = async (profile) =>
    (await api.get("/api/personal-skills").set("X-Test-Profile", profile).expect(200)).body.jobs;
  const download = (path, profile) =>
    api.get(path).set("X-Test-Profile", profile).buffer(true).parse((res, callback) => {
      const chunks = [];
      res.on("data", chunk => chunks.push(Buffer.from(chunk)));
      res.on("end", () => callback(null, Buffer.concat(chunks)));
      res.on("error", callback);
    });
  globalThis.document = dom.window.document;
  globalThis.fetch = async (path, options = {}) => {
    assert.match(path, /^\/api\/personal-skills(?:\/|$)/u);
    assert.equal(options.method, "POST");
    calls.push(path);
    const response = await write(api, "post", path, profile, JSON.parse(options.body));
    return { ok: response.status >= 200 && response.status < 300, status: response.status, json: async () => response.body };
  };
  try {
    const skill = service.catalog().find(item => item.id === "accountant/reconcile-csv");
    assert.ok(skill);
    renderSkillForm(skill, document.getElementById("form"), {
      avatarTaskMode: true, workerConfigured: false, openSheet: () => {},
    });
    const form = document.querySelector("form");
    form.elements.sourceName.value = "synthetic.csv";
    form.elements.csv.value = csv;
    form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
    const approve = [...form.querySelectorAll("button")].find(button => button.textContent.startsWith("Потвърди и подготви"));
    await waitFor(() => !approve.hidden);
    assert.deepEqual(calls, ["/api/personal-skills/assistant/preview"]);
    assert.deepEqual(await getJobs("alice"), []);
    approve.click();
    approve.click();
    await waitFor(() => form.querySelector("[role=status]").textContent.includes("Моят ден"));
    assert.deepEqual(calls, ["/api/personal-skills/assistant/preview", "/api/personal-skills/assistant/prepare"]);
    const [ready] = await getJobs("alice");
    assert.equal(ready.status, "ready");
    assert.equal(ready.result, null);
    assert.deepEqual(await getJobs("bob"), []);
    assert.equal((await service.runDue()).claimed, 0);

    profile = "bob";
    const deniedCard = taskCard(ready, true, () => assert.fail("A denied run must not refresh as successful"));
    [...deniedCard.querySelectorAll("button")].find(button => button.textContent === "Изпълни").click();
    await waitFor(() => deniedCard.querySelector("[role=status]").textContent.includes("не е намерена"));
    assert.doesNotMatch(deniedCard.textContent, /Завършена/u);
    assert.equal(deniedCard.querySelectorAll("a[download]").length, 0);
    assert.equal((await getJobs("alice"))[0].status, "ready");
    profile = "alice";
    assert.equal(calls.pop(), `/api/personal-skills/${ready.id}/run`);

    let refreshed = false;
    const readyCard = taskCard(ready, true, () => { refreshed = true; });
    assert.equal(readyCard.querySelectorAll("a[download]").length, 0);
    const run = [...readyCard.querySelectorAll("button")].find(button => button.textContent === "Изпълни");
    assert.ok(run);
    run.click();
    run.click();
    await waitFor(() => refreshed);
    assert.deepEqual(calls, ["/api/personal-skills/assistant/preview", "/api/personal-skills/assistant/prepare", `/api/personal-skills/${ready.id}/run`]);

    const [done] = await getJobs("alice");
    assert.equal(done.status, "completed");
    assert.equal(done.result.executionPath, "interactive");
    assert.equal(done.result.aiProviderCalled, false);
    assert.equal(done.history.length, 1);
    assert.ok(validPersonalResult(done));
    assert.deepEqual(done.result.artifacts.map(file => file.id), ["csv", "xlsx", "evidence"]);
    const repeated = (await write(api, "post", `/api/personal-skills/${ready.id}/run`, "alice").expect(200)).body.job;
    assert.equal(repeated.result.occurrenceId, done.result.occurrenceId);
    assert.equal(repeated.history.length, 1);
    const [reloaded] = await getJobs("alice");
    assert.deepEqual(reloaded.result, done.result);
    const card = taskCard(reloaded, true, () => {});
    assert.match(card.textContent, /Завършена/u);
    assert.match(card.textContent, /ръчно стартиране/u);
    assert.equal([...card.querySelectorAll("button")].some(button => button.textContent === "Изпълни"), false);
    const links = [...card.querySelectorAll("a[download]")];
    assert.equal(links.length, 3);
    const contents = {};
    for (const [index, file] of done.result.artifacts.entries()) {
      const link = links[index];
      const path = link.getAttribute("href");
      assert.equal(path, `/api/personal-skills/${ready.id}/artifacts/${file.id}?occurrenceId=${done.result.occurrenceId}&sha256=${file.sha256}`);
      assert.equal(link.download, file.filename);
      await download(path, "bob").expect(404);
      const response = await download(path, "alice").expect(200);
      const again = await download(path, "alice").expect(200);
      assert.equal(response.headers["content-type"], file.contentType);
      assert.equal(response.headers["content-disposition"], `attachment; filename="${file.filename}"`);
      assert.equal(response.headers["x-artifact-sha256"], file.sha256);
      assert.equal(response.headers["cache-control"], "no-store");
      assert.equal(response.body.length, file.bytes);
      assert.equal(createHash("sha256").update(response.body).digest("hex"), file.sha256);
      assert.equal(createHash("sha256").update(again.body).digest("hex"), file.sha256);
      contents[file.id] = response.body;
    }
    assert.equal(done.result.artifacts[0].contentType, "text/csv; charset=utf-8");
    assert.equal(done.result.artifacts[1].contentType, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    assert.match(done.result.artifacts[2].contentType, /^application\/json/u);
    assert.match(contents.csv.toString(), /"ARTIFACT-TEST",47\.31,46\.31,EUR,-1\.00/u);
    assert.match(contents.csv.toString(), /TOTAL,47\.31,46\.31,EUR,-1\.00/u);
    const evidence = JSON.parse(contents.evidence);
    assert.deepEqual([evidence.expected, evidence.actual, evidence.difference, evidence.currency, evidence.mismatches], ["47.31", "46.31", "-1.00", "EUR", 1]);
    assert.equal(evidence.sourceSha256, createHash("sha256").update(csv).digest("hex"));

    const entries = {};
    const xlsx = contents.xlsx;
    let offset = 0;
    while (xlsx.readUInt32LE(offset) === 0x04034b50) {
      const method = xlsx.readUInt16LE(offset + 8);
      const size = xlsx.readUInt32LE(offset + 18);
      const nameSize = xlsx.readUInt16LE(offset + 26);
      const start = offset + 30 + nameSize + xlsx.readUInt16LE(offset + 28);
      const name = xlsx.subarray(offset + 30, offset + 30 + nameSize).toString();
      const bytes = xlsx.subarray(start, start + size);
      entries[name] = (method === 8 ? inflateRawSync(bytes) : bytes).toString();
      offset = start + size;
    }
    assert.ok(entries["[Content_Types].xml"]);
    const sheet = entries["xl/worksheets/sheet1.xml"];
    assert.match(sheet, /ARTIFACT-TEST/u);
    assert.match(sheet, /<c r="B2"><v>47\.31<\/v><\/c>/u);
    assert.match(sheet, /<c r="C2"><v>46\.31<\/v><\/c>/u);
    assert.match(sheet, /<c r="D2"[^>]*>.*?EUR/u);
    assert.match(sheet, /<f>ROUND\(C2-B2,2\)<\/f><v>-1\.00<\/v>/u);
  } finally {
    globalThis.document = previousDocument;
    globalThis.fetch = previousFetch;
    dom.window.close();
  }
});

test("owner and member marketing preview from existing avatar is manual, exact, and returns a real local draft only after run",async t=>{
  const {app,service}=fixture({ownerProfile:"alice"});const api=request(app);
  const external=t.mock.method(globalThis,"fetch",async()=>{throw Error("No external calls");});
  const previewPath="/api/personal-skills/assistant/preview",preparePath="/api/personal-skills/assistant/prepare";
  const send=(host,who,path,body)=>api.post(path).set("X-Test-Profile",who).set("Host",host).set("X-Forwarded-Proto","https").set("Origin","https://"+host).set("Sec-Fetch-Site","same-origin").send(body);
  const base={workflow:"marketing/campaign-file",input:{product:"Synthetic product",audience:"Fixture audience",benefit:"Unverified fixture claim",goal:"Draft only",callToAction:"Read more"},permissions:[],timezone:"Europe/Sofia",idempotencyKey:"marketing-preview-fixture-001"};
  await api.post(previewPath).send(base).expect(401);
  for(const [host,who] of [["cloudaicore.com","alice"],["novariumai.com","bob"]]) {
    const other=who==="alice"?"bob":"alice";
    await send(host,who,previewPath,{...base,permissions:["calendar.read"]}).expect(400);
    await send(host,who,previewPath,{...base,schedule:"daily"}).expect(400);
    const response=await send(host,who,previewPath,base).expect(200);
    const p=response.body.proposal;
    assert.equal(response.headers["cache-control"],"no-store");
    assert.equal(p.workflow,base.workflow); assert.equal(p.artifactType,"text/plain"); assert.equal(p.schedule,"manual");
    assert.equal(p.requiresConfirmation,true); assert.equal(p.status,"awaiting-confirmation");
    assert.equal(p.costUnits,0); assert.equal(p.maximumUnits,0); assert.deepEqual(p.permissions,[]);
    assert.match(p.previewDigest,/^[a-f0-9]{64}$/u);
    assert.doesNotMatch(response.text,/Synthetic product|Unverified fixture claim|Fixture audience/u);
    assert.deepEqual(await service.list(who),[]);
    const prepared={...base,confirmed:true,previewDigest:p.previewDigest};
    await send(host,who,preparePath,{...prepared,confirmed:false}).expect(400);
    for(const [profile,payload] of [[other,prepared],[who,{...prepared,idempotencyKey:"marketing-preview-fixture-002"}],[who,{...prepared,input:{...base.input,benefit:"Changed after preview"}}],[who,{...prepared,previewDigest:"f".repeat(64)}]]) {
      const denied=await send(host,profile,preparePath,payload).expect(400);
      assert.equal(denied.body.code,"CONSUMER_ASSISTANT_PREVIEW_MISMATCH");
    }
    assert.deepEqual(await service.list(who),[]);
    const job=(await send(host,who,preparePath,prepared).expect(201)).body.job;
    assert.equal(job.status,"ready");assert.equal(job.schedule,"manual");assert.equal(job.nextRunAt,null);assert.equal(job.result,null);
    assert.equal((await send(host,who,preparePath,prepared).expect(201)).body.job.id,job.id);
    assert.equal((await service.list(who)).length,1);assert.equal((await service.runDue()).claimed,0);
    const runPath=`/api/personal-skills/${job.id}/run`;
    await send(host,other,runPath,{}).expect(404);
    const done=(await send(host,who,runPath,{}).expect(200)).body.job;
    assert.equal(done.status,"completed");assert.equal(done.result.costUnits,0);assert.equal(done.result.aiProviderCalled,false);
    assert.equal(done.result.artifacts.length,1);
    const file=done.result.artifacts[0];assert.equal(file.id,"campaign");assert.equal(file.filename,"campaign-calendar.txt");
    const path=`/api/personal-skills/${job.id}/artifacts/campaign?occurrenceId=${done.result.occurrenceId}&sha256=${file.sha256}`;
    const get=profile=>api.get(path).set("Host",host).set("X-Test-Profile",profile);
    await get(other).expect(404);
    const downloaded=await get(who).expect(200);
    assert.equal(downloaded.headers["x-artifact-sha256"],file.sha256);
    assert.equal(createHash("sha256").update(downloaded.text,"utf8").digest("hex"),file.sha256);
    assert.match(downloaded.text,/Заявена полза \(вход от потребителя, непроверена\): Unverified fixture claim/u);
    assert.match(downloaded.text,/Цел \(не постигнат резултат\): Draft only/u);
    assert.equal(downloaded.text.split("\n").filter(line=>/^[123]\. /u.test(line)).length,3);
    const calendar=downloaded.text.split("\n").filter(line=>/^\d{4}-\d{2}-\d{2} \| /u.test(line));
    assert.equal(calendar.length,7);assert.match(calendar[0],/^2026-12-27 \| Представяне/u);assert.match(calendar[6],/^2027-01-02 \| Седмичен преглед/u);
    assert.match(downloaded.text,/Визуален бриф/u);assert.match(downloaded.text,/Няма публикуване, покупка или изразходван рекламен бюджет/u);
    assert.ok(done.result.evidence.some(e=>e.facts.includes("not published; spend=0")));
  }
  assert.equal(external.mock.callCount(),0);
});
