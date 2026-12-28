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
