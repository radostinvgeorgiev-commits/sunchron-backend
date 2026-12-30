import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";
import { GoogleAuth } from "google-auth-library";

// All provider calls below are synthetic. Real ADC and network unavailable.
Object.assign(process.env, {
  NODE_ENV: "test", OPENAI_API_KEY: "fixture-openai", GEMINI_API_KEY: "fixture-gemini",
  GROK_API_KEY: "fixture-grok", ANTHROPIC_API_KEY: "fixture-claude", AI_CORE_PROVIDER: "openai",
  VERTEX_AI_ENABLED: "true", VERTEX_AI_PROJECT_ID: "fixture-project", VERTEX_AI_LOCATION: "global",
  GITHUB_REPOSITORY: "radostinvgeorgiev-commits/sunchron-backend", PAID_AI_RATE_LIMIT: "200",
});
const { default: app } = await import("../server.js");
const { default: chatRouter, detectCapabilityRequests } = await import("../src/routes/chat.js");
const { createGitHubSession } = await import("../src/services/githubOAuthService.js");
const { createPublicAiBudgetContext } = await import("../src/services/publicAiBudget.js");
const { getProductPlansService } = await import("../src/services/productPlansService.js");
const { setToolSwitchServiceForTests } = await import("../src/services/toolSwitchService.js");
const ownerSession = await createGitHubSession({ access_token: "fixture-owner-token" }, async () => Response.json({ login: "radostinvgeorgiev-commits" }));
const OWNER_COOKIE = `synchron_github_session=${ownerSession.id}`;
const PROMPT = "Коя ревизия беше добавена най-скоро в нашия проект?";
const SHA = "abc1234567890123456789012345678901234567";
const PLANNED = { calls: [{ capability: "code.read", request: "Find the latest revision", scope: "project" }] };
const MODELS = [
  { picker: "grok", council: "grok", provider: "grok", apiModel: "grok-4.5", host: "api.x.ai" },
  { picker: "vertex-deepseek-v4.1-flash", council: "deepseek", provider: "vertex-open", apiModel: "deepseek-ai/deepseek-v4.1-flash-maas", host: "aiplatform.googleapis.com" },
  { picker: "vertex-gemma-4-26b", council: "vertex-open", provider: "vertex-open", apiModel: "google/gemma-4-26b-a4b-it-maas", host: "aiplatform.googleapis.com" },
  { picker: "vertex-gemini-3.8-flash", council: "gemini", provider: "vertex-gemini", apiModel: "gemini-3.8-flash", host: "aiplatform.googleapis.com" },
  { picker: "claude", council: "claude", provider: "claude", apiModel: "claude-sonnet-5-5", host: "api.anthropic.com", credits: 4 },
  { picker: "claude-opus", provider: "claude", apiModel: "claude-opus-5-5", host: "api.anthropic.com", credits: 8 },
  { picker: "claude-haiku", provider: "claude", apiModel: "claude-haiku-5-5", host: "api.anthropic.com" },
  { picker: "openai", council: "openai", provider: "openai", apiModel: "gpt-5.3-codex", host: "api.openai.com" },
];
const doneOf = (response) => JSON.parse(response.text.match(/event: done\ndata: (\{[^\n]*\})/u)[1]);
function modeOf(model, mode) {
  if (mode === "work") return { mode, workContext: { project: { name: "Project fixture" }, agent: { name: "Planner", role: "coder", engine: "codex", model: model.picker } } };
  if (mode === "council") return model.council ? { council: true, councilProviders: [model.council], model: "auto" } : { council: true, councilProviders: ["claude"], model: model.picker };
  if (mode === "council-picker") return { council: true, councilProviders: ["gemini"], model: model.picker };
  return { model: model.picker };
}
function providerFixture(t, model, { scenario = "valid", plan = PLANNED, allowFinal = false } = {}) {
  t.mock.method(GoogleAuth.prototype, "getClient", async () => ({ getRequestHeaders: async () => new Headers({ authorization: "Bearer fixture-adc" }) }));
  const calls = [];
  const unexpected = [];
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const parsed = new URL(String(url));
    const host = parsed.hostname;
    if (host === model.host) {
      const body = JSON.parse(options.body);
      if (model.provider === "vertex-gemini") {
        assert.match(parsed.pathname, new RegExp(`/models/${model.apiModel}:generateContent$`, "u"));
      } else assert.equal(body.model, model.apiModel);
      const isPlan = JSON.stringify(body).includes("Ти си планировчикът на NovariumAI.");
      calls.push(isPlan ? "plan" : "answer");
      const headers = new Headers(options.headers);
      if (model.provider === "claude") assert.equal(headers.get("x-api-key"), "fixture-claude");
      else assert.equal(headers.get("authorization"), { grok: "Bearer fixture-grok", openai: "Bearer fixture-openai", "vertex-open": "Bearer fixture-adc", "vertex-gemini": "Bearer fixture-adc" }[model.provider]);
      if (!isPlan && !allowFinal) { unexpected.push("second model completion"); throw new Error("Second model completion forbidden"); }
      if (model.provider === "grok" && isPlan) assert.deepEqual(body.response_format, { type: "json_object" });
      if (model.provider === "vertex-open") {
        assert.match(parsed.pathname, /\/locations\/global\/endpoints\/openapi\/chat\/completions$/u);
        assert.equal(Object.hasOwn(body, "response_format"), false);
      }
      if (scenario === "rejected") return new Response("{}", { status: 503 });
      const content = !isPlan ? "Отговор от проверените разрешени данни." : scenario === "bad-json" ? "{invalid}" : scenario === "empty-plan" ? '{"calls":[]}' : JSON.stringify(plan);
      const actual = scenario === "wrong-model" ? `${model.apiModel}-wrong` : model.apiModel;
      const reported = scenario === "missing-model" ? {} : { model: actual };
      if (model.provider === "vertex-gemini") return Response.json({ ...(scenario === "missing-model" ? {} : { modelVersion: actual }), candidates: [{content: {parts: [{text: content}]}, finishReason: scenario === "truncated" ? "MAX_TOKENS" : "STOP"}], usageMetadata: {promptTokenCount:90,candidatesTokenCount:12} });
      if (model.provider === "claude") return Response.json({ ...reported, content: [{type:"text",text:content}], stop_reason: scenario === "truncated" ? "max_tokens" : "end_turn", usage: {input_tokens:90,output_tokens:12} });
      if (model.provider === "openai") return Response.json({ ...reported, output_text: content, ...(scenario === "truncated" ? {incomplete_details:{reason:"max_output_tokens"}} : {}), usage:{input_tokens:90,output_tokens:12} });
      return Response.json({ ...reported, choices: [{ message: { content }, finish_reason: scenario === "truncated" ? "length" : "stop" }], usage: { prompt_tokens: 90, completion_tokens: 12 } });
    }
    if (host === "api.github.com") {
      calls.push("github");
      assert.equal(options.headers.Authorization, "Bearer fixture-owner-token");
      assert.equal(parsed.searchParams.get("sha"), "main");
      assert.equal(parsed.searchParams.get("per_page"), "1");
      if (scenario === "github-rejected") return new Response("{}", { status: 403 });
      return Response.json([{ sha: SHA, html_url: `https://github.com/example/repo/commit/${SHA}`, commit: {message:"Synthetic revision",author:{name:"Fixture",date:"2026-07-27T12:00:00Z"}} }]);
    }
    if (host === "geocoding-api.open-meteo.com" && allowFinal) {
      calls.push("weather-geocode");
      return Response.json({ results: [{name:"Varna",country:"Bulgaria",latitude:43,longitude:27,timezone:"Europe/Sofia"}] });
    }
    if (host === "api.open-meteo.com" && allowFinal) {
      calls.push("weather-forecast");
      return Response.json({current:{temperature_2m:12},daily:{time:["2026-12-30"],temperature_2m_max:[13],temperature_2m_min:[7]}});
    }
    unexpected.push(host);
    throw new Error(`Unexpected synthetic endpoint: ${host}`);
  });
  return { calls, unexpected };
}

test("all explicit picker models actually plan in Chat, Work and explicit Council with one tool read", async (t) => {
  assert.deepEqual(detectCapabilityRequests(PROMPT, { toolInventory: true }), []);
  for (const model of MODELS) for (const mode of ["chat", "work", "council", "council-picker"]) {
    await t.test(`${model.picker} ${mode}`, async (sub) => {
      const fixture = providerFixture(sub, model);
      const response = await request(app).post("/chat/chat").set("Cookie", OWNER_COOKIE).send({ sessionId: `selected-${model.picker.replaceAll(".", "-")}-${mode}`, message: PROMPT, ...modeOf(model, mode) }).expect(200);
      assert.deepEqual(fixture.calls, ["plan", "github"], response.text);
      assert.deepEqual(fixture.unexpected, []);
      assert.match(response.text, new RegExp(`main SHA: ${SHA}`, "u"));
      const done = doneOf(response);
      assert.equal(done.mode, "verified-tool-output");
      assert.deepEqual(done.capabilities, ["code.read"]);
      assert.equal(done.executionReceipt.origin, "capability_planner");
      assert.deepEqual(done.executionReceipt.planner, { status: "completed", provider: model.provider, reportedModel: model.apiModel, modelReported: true, adapterAttempts: 1 });
      assert.equal(done.executionReceipt.tool, "github-read");
      assert.equal(done.executionReceipt.outcome, "completed");
      assert.equal(done.executionReceipt.taskId, done.task.id);
      assert.doesNotMatch(JSON.stringify(done.executionReceipt), /fixture-owner-token|fixture-adc|Synthetic revision|Find the latest revision|abc123456/u);
    });
  }
});

test("selected project proof stops after bad model or plan instead of a second paid answer", async (t) => {
  for (const model of MODELS) for (const [index, scenario] of ["missing-model", "wrong-model", "truncated", "bad-json", "empty-plan", "rejected"].entries()) {
    const mode = ["chat", "work", "council"][index % 3];
    await t.test(`${model.picker} ${scenario} ${mode}`, async (sub) => {
      const fixture = providerFixture(sub, model, { scenario });
      const response = await request(app).post("/chat/chat").set("Cookie", OWNER_COOKIE).send({sessionId:`bad-${model.picker.replaceAll(".", "-")}-${scenario}`,message:PROMPT,...modeOf(model,mode)}).expect(200);
      assert.deepEqual(fixture.calls, ["plan"], response.text);
      assert.deepEqual(fixture.unexpected, []);
      assert.match(response.text, /event: error/u);
      assert.doesNotMatch(response.text, /"mode":"council"|executionReceipt|main SHA|"provider":"openai"/u);
    });
  }
});

test("selected unavailable Grok is an honest failure, not another configured model", async (t) => {
  const prior = process.env.GROK_API_KEY;
  delete process.env.GROK_API_KEY;
  t.after(() => { process.env.GROK_API_KEY = prior; });
  const fixture = providerFixture(t, MODELS[0]);
  const response = await request(app).post("/chat/chat").set("Cookie", OWNER_COOKIE).send({sessionId:"selected-unavailable",message:PROMPT,model:"grok"}).expect(200);
  assert.deepEqual(fixture.calls, []);
  assert.deepEqual(fixture.unexpected, []);
  assert.match(response.text, /AGENT_PLANNER_SELECTED_NOT_CONFIGURED/u);
  assert.doesNotMatch(response.text, /executionReceipt|main SHA/u);
});

test("selected explicit direct SHA remains zero-model, and switched-off GitHub does not trigger a retry", async (t) => {
  await t.test("direct", async (sub) => {
    const fixture = providerFixture(sub, MODELS[1]);
    const response = await request(app).post("/chat/chat").set("Cookie", OWNER_COOKIE).send({sessionId:"selected-direct",message:"Покажи SHA на main",model:MODELS[1].picker}).expect(200);
    assert.deepEqual(fixture.calls, ["github"]);
    assert.deepEqual(fixture.unexpected, []);
    assert.equal(doneOf(response).executionReceipt.origin, "direct");
    assert.equal(doneOf(response).executionReceipt.planner.status, "not_used");
  });
  await t.test("switched off", async (sub) => {
    setToolSwitchServiceForTests({ capabilitiesOff: async () => new Set(["code.read"]), stateOf: async () => "off", isOff: async () => true });
    sub.after(() => setToolSwitchServiceForTests(null));
    const fixture = providerFixture(sub, MODELS[0]);
    const response = await request(app).post("/chat/chat").set("Cookie", OWNER_COOKIE).send({sessionId:"selected-tool-off",message:PROMPT,model:"grok"}).expect(200);
    assert.deepEqual(fixture.calls, ["plan"]);
    assert.deepEqual(fixture.unexpected, []);
    assert.match(response.text, /event: error/u);
    assert.doesNotMatch(response.text, /executionReceipt|main SHA/u);
  });
});

test("selected member plan remains isolated, can use weather, and pays only actual distinct attempts", async (t) => {
  for (const model of MODELS) await t.test(model.picker, async (sub) => {
    // DeepSeek is an existing economical free-chat model until its daily
    // count is exhausted. Exercise the paid path explicitly without altering
    // the product policy or reading real balances.
    sub.mock.method(getProductPlansService(), "useFreeChat", async () => false);
    sub.mock.method(getProductPlansService(), "usage", async () => ({remaining: 100}));
    const reservations = [];
    const member = { id: "fixture-member", role:"member", displayName:"Ана", authProvider:"identity-platform", memoryOwnerId:"identity-platform:fixture-member" };
    const memberApp = express();
    memberApp.use(express.json());
    memberApp.use("/chat", (req, _res, next) => {req.owner = member; next();}, createPublicAiBudgetContext({reserve: async (identity, credits, details) => { reservations.push({ identity, credits, ...details }); return "fixture-reservation"; }}), chatRouter);
    const fixture = providerFixture(sub, model, { allowFinal:true, plan:{calls:[{capability:"code.read",request:"Read owner GitHub",scope:"project"},{capability:"weather.read",request:"Прогнозата за времето във Варна",scope:"personal"}]} });
    const response = await request(memberApp).post("/chat/chat").set("Cookie", OWNER_COOKIE).send({sessionId:`selected-member-${model.picker.replaceAll(".", "-")}`,message:"Ще е ли студено във Варна?",model:model.picker}).expect(200);
    assert.deepEqual(fixture.unexpected, []);
    assert.deepEqual(fixture.calls, ["plan", "weather-geocode", "weather-forecast", "answer"], response.text);
    assert.deepEqual(reservations.map(({identity,credits,provider,model:reserved})=>[identity.memoryOwnerId,credits,provider,reserved]), [[member.memoryOwnerId,model.credits || 1,model.provider,model.apiModel],[member.memoryOwnerId,model.credits || 1,model.provider,model.apiModel]]);
    const done = doneOf(response);
    assert.deepEqual(done.capabilities,["weather.read"]);
    assert.equal(done.executionReceipt, undefined);
    assert.doesNotMatch(response.text,/fixture-owner-token|main SHA|"capability":"code.read"/u);
  });
});


test("selected DeepSeek preserves the existing member free-chat quota and does not reserve paid units", async (t) => {
  const member = { id: "fixture-free-member", role:"member", displayName:"Ана", authProvider:"identity-platform", memoryOwnerId:"identity-platform:fixture-free-member" };
  let freeChecks = 0;
  t.mock.method(getProductPlansService(), "useFreeChat", async (identity) => { assert.equal(identity.memoryOwnerId, member.memoryOwnerId); freeChecks++; return true; });
  const memberApp = express();
  memberApp.use(express.json());
  memberApp.use("/chat", (req, _res, next) => {req.owner = member; next();}, createPublicAiBudgetContext({reserve: async () => assert.fail("free quota must not reserve paid credits")}), chatRouter);
  const model = MODELS[1];
  const fixture = providerFixture(t, model, {allowFinal:true, plan:{calls:[{capability:"weather.read",request:"Прогнозата за времето във Варна",scope:"personal"}]}});
  const response = await request(memberApp).post("/chat/chat").send({sessionId:"selected-free-member",message:"Ще е ли студено във Варна?",model:model.picker}).expect(200);
  assert.equal(freeChecks,1);
  assert.deepEqual(fixture.calls,["plan","weather-geocode","weather-forecast","answer"]);
  assert.deepEqual(fixture.unexpected,[]);
  assert.deepEqual(doneOf(response).capabilities,["weather.read"]);
  assert.equal(doneOf(response).executionReceipt,undefined);
});


test("selected planner success does not disguise a failed GitHub tool read", async (t) => {
  const fixture = providerFixture(t, MODELS[0], {scenario:"github-rejected"});
  const response = await request(app).post("/chat/chat").set("Cookie",OWNER_COOKIE).send({sessionId:"selected-github-rejected",message:PROMPT,model:"grok"}).expect(200);
  assert.deepEqual(fixture.calls,["plan","github"]);
  assert.deepEqual(fixture.unexpected,[]);
  const done=doneOf(response);
  assert.equal(done.ok,false);
  assert.equal(done.executionReceipt.planner.reportedModel,"grok-4.5");
  assert.equal(done.executionReceipt.tool,null);
  assert.equal(done.executionReceipt.outcome,"failed");
  assert.doesNotMatch(response.text,/main SHA: abc123/u);
});

test("selected no-tool instructions bypass the planner and execute no external tool", async (t) => {
  const fixture = providerFixture(t, MODELS[0], {allowFinal:true});
  const response = await request(app).post("/chat/chat").set("Cookie",OWNER_COOKIE).send({sessionId:"selected-no-tools",message:"Не използвай никакви инструменти. Обясни какво е GitHub.",model:"grok"}).expect(200);
  assert.deepEqual(fixture.calls,["answer"]);
  assert.deepEqual(fixture.unexpected,[]);
  assert.deepEqual(doneOf(response).capabilities,[]);
  assert.equal(doneOf(response).executionReceipt,undefined);
});

test("selected planner failure leaves independent deterministic reads intact, not a second paid answer", async (t) => {
  const fixture = providerFixture(t, MODELS[0], {scenario:"wrong-model",allowFinal:true});
  const response = await request(app).post("/chat/chat").set("Cookie",OWNER_COOKIE).send({sessionId:"selected-failed-fallback",message:"Моля те, покажи прогнозата за времето във Варна.",model:"grok"}).expect(200);
  assert.deepEqual(fixture.calls,["plan","weather-geocode","weather-forecast"],response.text);
  assert.deepEqual(fixture.unexpected,[]);
  const done=doneOf(response);
  assert.deepEqual(done.capabilities,["weather.read"]);
  assert.equal(done.plannerErrorCode,"AGENT_PLANNER_SELECTED_MODEL_UNVERIFIED");
  assert.equal(done.executionReceipt,undefined);
  assert.match(response.text,/Планът на избрания модел не е потвърден/u);
});

test("picked model cannot intercept the already-assigned Copilot direct read", async (t) => {
  const prior = Object.fromEntries(["GITHUB_CLIENT_ID","GITHUB_CLIENT_SECRET","SYNCHRON_OWNER_GITHUB_LOGIN"].map(key=>[key,process.env[key]]));
  Object.assign(process.env,{GITHUB_CLIENT_ID:"fixture-github-id",GITHUB_CLIENT_SECRET:"fixture-github-secret",SYNCHRON_OWNER_GITHUB_LOGIN:"radostinvgeorgiev-commits"});
  t.after(()=>{for(const [key,value] of Object.entries(prior)) if(value===undefined) delete process.env[key];else process.env[key]=value;});
  const repo={id:"repo-node-id",nameWithOwner:"radostinvgeorgiev-commits/sunchron-backend"};
  const bot={id:"bot-id",login:"copilot-swe-agent",__typename:"Bot"};
  let calls=0;
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    calls++;
    assert.equal(String(url),"https://api.github.com/graphql");
    const {query,variables}=JSON.parse(options.body);
    assert.match(query,/query ExistingCopilotIssue/u);
    assert.equal(variables.number,968);
    return Response.json({data:{repository:{...repo,suggestedActors:{nodes:[bot]},issue:{id:"issue-id",number:968,state:"OPEN",title:"Existing task",body:"Existing description",url:`https://github.com/${repo.nameWithOwner}/issues/968`,repository:repo,assignees:{nodes:[bot],pageInfo:{hasNextPage:false}}}}}});
  });
  const response=await request(app).post("/chat/chat").set("Cookie",OWNER_COOKIE).send({ sessionId:"selected-copilot-existing",message:"Дай на пилота задача #968",model:"grok" }).expect(200);
  assert.equal(calls,1);
  assert.match(response.text,/вече е възложен на Copilot cloud agent/u);
  assert.deepEqual(doneOf(response).capabilities,["code.copilot-task"]);
});
