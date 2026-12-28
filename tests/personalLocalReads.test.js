import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";

Object.assign(process.env, {
  NODE_ENV: "test", MEMORY_BACKEND: "local", PERSISTENCE_BACKEND: "local",
  OPENAI_API_KEY: "fixture-only", CLAUDE_API_KEY: "fixture-only", AI_CORE_PROVIDER: "openai",
});
const { default: router, detectExplicitPersonalLocalRead } = await import("../src/routes/chat.js");
const { getPersonalTodoService } = await import("../src/services/personalTodoService.js");
const { getLibrarian } = await import("../src/services/librarianService.js");
const { getProductPlansService } = await import("../src/services/productPlansService.js");
const { getToolSwitchService } = await import("../src/services/toolSwitchService.js");
const { createPublicAiBudgetContext } = await import("../src/services/publicAiBudget.js");
const { saveProfileMemory, listConversationMessages } = await import("../src/services/memoryService.js");

const a = { role: "owner", memoryOwnerId: "localread-A" };
const b = { role: "member", memoryOwnerId: "localread-B" };
const hostA = "cloudaicore.com", hostB = "novariumai.com";
function post(host, identity, message, sessionId, extra = {}) {
  const app = express().use(express.json(), (req, res, next) => {
    req.owner = identity;
    next();
  }, createPublicAiBudgetContext(), router);
  return request(app).post("/chat").set("Host", host).send({
    message, sessionId, primaryAvatar: true, librarianTransientProtocol: 1, ...extra,
  });
}
test("exact local reads only, own tasks distinct from owner work tasks", () => {
  for (const phrase of ["моите задачи", "Покажи задачите ми.", "кви задачи имам отворени", "show my tasks", "what tasks do I have?"])
    assert.equal(detectExplicitPersonalLocalRead(phrase), "todos.read", phrase);
  for (const phrase of ["Провери библиотеката", "proveri bibliotekata", "check my library"])
    assert.equal(detectExplicitPersonalLocalRead(phrase), "librarian", phrase);
  for (const phrase of [
    "да", "Покажи работните задачи", "Покажи задачите ми в проекта", "добави задача тест",
    'Покажи пример "моите задачи"', "Не показвай задачите ми", "Не използвай инструменти. Покажи задачите ми",
    "Покажи задачите ми и изпрати имейл", "Провери библиотеката и изтрий", "Не проверявай библиотеката",
    "Покажи задачите ми утре", "Цитирай „Провери библиотеката“", "Покажи задачите на Мария",
  ]) assert.equal(detectExplicitPersonalLocalRead(phrase), null, phrase);
});
test("same owner/public, consumer member, every model or Orchestra: one actual tenant-local todo/Librarian read, no inference/debit", async t => {
  const todos = getPersonalTodoService(), librarian = getLibrarian();
  await todos.add(a.memoryOwnerId, [{text:"Тестова задача A"}]);
  await todos.add(b.memoryOwnerId, [{text:"Тестова задача B"}]);
  for (const [identity,symbol,item] of [[a,"A","кафе"],[b,"B","чай"]]) {
    await saveProfileMemory(`Обичам само тестово ${item} ${symbol}.`, "fixture", "personal", identity.memoryOwnerId);
    await saveProfileMemory(`Не обичам тестово ${item} ${symbol}.`, "fixture", "personal", identity.memoryOwnerId);
  }
  const todoSpy=t.mock.method(todos,"list",todos.list), librarianSpy=t.mock.method(librarian,"review",librarian.review);
  const model=t.mock.method(globalThis,"fetch",async()=>{throw new Error("no model/provider permitted")});
  const plans=getProductPlansService();
  const billing=["reserve","refund","usage","useFreeChat"].map(k=>t.mock.method(plans,k,async()=>{throw new Error("no billing permitted")}));
  const {CHAT_MODEL_CHOICES}=await import("../src/services/workModeService.js");
  const selections=CHAT_MODEL_CHOICES.map(({id})=>({model:id}));
  selections.push({council:true,councilProviders:["openai","vertex-gemini","claude","grok"]});
  let index=0;
  for (const [host,identity,which,other,food,otherFood] of [[hostA,a,"A","B","кафе","чай"],[hostB,b,"B","A","чай","кафе"],[hostB,a,"A","B","кафе","чай"]]) {
    for (const choice of selections) {
      const session=`localread-${index++}`;
      const before=todoSpy.mock.callCount();
      const p=await post(host,identity,"Покажи задачите ми",session,choice).expect(200);
      assert.match(p.text,/"mode":"verified-tool-output"/u);
      assert.match(p.text,/"avatarContractVersion":1/u);
      assert.ok(p.text.includes("Тестова задача "+which));
      assert.ok(!p.text.includes("Тестова задача "+other));
      assert.equal(todoSpy.mock.callCount(),before+1);
      assert.deepEqual(todoSpy.mock.calls.at(-1).arguments,[identity.memoryOwnerId]);
      if(choice.council)assert.match(p.text,/0 единици/u);
      const n=librarianSpy.mock.callCount();
      const r=await post(host,identity,"Провери библиотеката",session+"-l",choice).expect(200);
      assert.match(r.text,/"mode":"avatar-librarian"/u);
      assert.match(r.text,/"avatarContractVersion":1/u);
      assert.equal(r.headers["x-novarium-transient-reply"],"librarian");
      assert.ok(r.text.includes("тестово "+food+" "+which));
      assert.ok(!r.text.includes("тестово "+otherFood+" "+other));
      assert.equal(librarianSpy.mock.callCount(),n+1);
      assert.deepEqual(librarianSpy.mock.calls.at(-1).arguments,[identity.memoryOwnerId]);
      const history=await listConversationMessages(session+"-l",undefined,identity.memoryOwnerId);
      assert.match(history.at(-1).content,/Личните откъси не са запазени/u);
      assert.doesNotMatch(history.at(-1).content,/тестово/u);
    }
  }
  // Work-center owner can explicitly read own local list, never project tasks.
  await post(hostA,a,"Моите задачи","localread-owner-work",{mode:"work",council:true}).expect(200);
  assert.equal(model.mock.callCount(),0);
  for(const spy of billing)assert.equal(spy.mock.callCount(),0);
});
test("local todo switch is per account; guest/forged target denied before read; Librarian memory always-on setting unchanged", async t=>{
  const todos=getPersonalTodoService(), librarian=getLibrarian();
  const read=t.mock.method(todos,"list",todos.list), lib=t.mock.method(librarian,"review",librarian.review);
  const model=t.mock.method(globalThis,"fetch",async()=>{throw new Error("no provider")});
  const switcher=getToolSwitchService();
  await switcher.set(b.memoryOwnerId,b,"personal-todos",false);
  try{
    const disabled=await post(hostB,b,"Моите задачи","localread-off",{council:true}).expect(403);
    assert.equal(disabled.body.code,"TOOL_SWITCHED_OFF");
    await post(hostA,a,"Моите задачи","localread-other-on",{council:true,ownerId:b.memoryOwnerId,role:"member"}).expect(200);
    assert.deepEqual(read.mock.calls.at(-1).arguments,[a.memoryOwnerId]);
    assert.equal(read.mock.callCount(),1);
    const guest={role:"guest",memoryOwnerId:"untrusted"};
    await post(hostB,guest,"Моите задачи","localread-guest",{council:true,ownerId:a.memoryOwnerId,role:"owner"}).expect(403);
    await post(hostB,guest,"Провери библиотеката","localread-guest-lib",{council:true,ownerId:a.memoryOwnerId,role:"owner"}).expect(403);
    await post(hostB,b,"Провери библиотеката","localread-b-lib",{council:true,ownerId:a.memoryOwnerId}).expect(200);
    assert.deepEqual(lib.mock.calls.at(-1).arguments,[b.memoryOwnerId]);
    assert.equal(read.mock.callCount(),1);assert.equal(lib.mock.callCount(),1);assert.equal(model.mock.callCount(),0);
  }finally{await switcher.set(b.memoryOwnerId,b,"personal-todos",true)}
});

test("negative, no-tools and quoted exact personal reads never reach legacy planner or tool, even from Orchestra", async t=>{
  const todos=getPersonalTodoService(), librarian=getLibrarian();
  const read=t.mock.method(todos,"list",todos.list), lib=t.mock.method(librarian,"review",librarian.review);
  const model=t.mock.method(globalThis,"fetch",async()=>{throw new Error("no provider")});
  const plans=getProductPlansService();
  const billing=["reserve","refund","usage","useFreeChat"].map(k=>t.mock.method(plans,k,async()=>{throw new Error("no billing permitted")}));
  for(const [i,text] of [
    "Не показвай задачите ми", "Не проверявай библиотеката",
    "Не използвай инструменти. Покажи задачите ми", "Не използвай инструменти. Провери библиотеката",
    "Цитирай „Моите задачи“", 'Покажи пример "моите задачи"', "„Провери библиотеката“",
    "Don't show my tasks", "Do not check my library", "Don’t list my tasks",
  ].entries()){
    for(const choice of [{model:"openai"},{council:true,councilProviders:["openai","claude"]}]){
      const res=await post(hostB,b,text,"localread-decline-"+i+"-"+Boolean(choice.council),choice).expect(200);
      assert.match(res.text,/"mode":"personal-read-not-requested"/u);
      assert.match(res.text,/"capabilities":\[\]/u);
    }
  }
  assert.equal(read.mock.callCount(),0);assert.equal(lib.mock.callCount(),0);assert.equal(model.mock.callCount(),0);
  for(const spy of billing)assert.equal(spy.mock.callCount(),0);
});

test("failed local reads are truthful and audited without private task/excerpt data; read audit storage failure remains best-effort", async t=>{
  const todos=getPersonalTodoService(), librarian=getLibrarian();
  const model=t.mock.method(globalThis,"fetch",async()=>{throw new Error("no provider")});
  const plans=getProductPlansService();
  const billing=["reserve","refund","usage","useFreeChat"].map(k=>t.mock.method(plans,k,async()=>{throw new Error("no billing permitted")}));
  const {setFirestoreAuditStoreForTests}=await import("../src/services/permissionService.js");
  const audits=[];
  let auditUnavailable=false;
  setFirestoreAuditStoreForTests({saveAuditEntry:async(_,entry)=>{
    if(auditUnavailable)throw new Error("fixture audit storage unavailable");
    audits.push(entry);
  }});
  t.after(()=>setFirestoreAuditStoreForTests(null));
  const choice={council:true,councilProviders:["openai","claude"],language:"en"};
  const success=await post(hostB,b,"Show my tasks","localread-audit-success",choice).expect(200);
  assert.match(success.text,/verified-tool-output/u);
  const review=await post(hostB,b,"Check my library","localread-audit-library",choice).expect(200);
  assert.match(review.text,/Verified personal read/u);
  assert.match(review.text,/"ok":true/u);
  const switcher=getToolSwitchService();
  await switcher.set(b.memoryOwnerId,b,"personal-todos",false);
  try{
    await post(hostB,b,"Show my tasks","localread-audit-off",choice).expect(403);
  }finally{await switcher.set(b.memoryOwnerId,b,"personal-todos",true)}
  const guest={role:"guest",memoryOwnerId:"untrusted"};
  await post(hostB,guest,"Check my library","localread-audit-denied",choice).expect(403);
  const todoSpy=t.mock.method(todos,"list",async()=>{throw new Error("fixture private task content not for audit")});
  const libSpy=t.mock.method(librarian,"review",async()=>{throw new Error("fixture personal excerpt not for audit")});
  const failed=await post(hostB,b,"Show my tasks","localread-audit-failed",choice).expect(503);
  assert.equal(failed.body.code,"PERSONAL_READ_UNAVAILABLE");
  assert.doesNotMatch(failed.text,/verified-tool-output|fixture private task content/u);
  const failReview=await post(hostB,b,"Check my library","localread-audit-libfail",choice).expect(200);
  assert.match(failReview.text,/Personal read not confirmed/u);
  assert.match(failReview.text,/No models called; 0 units/u);
  assert.match(failReview.text,/"ok":false/u);
  assert.doesNotMatch(failReview.text,/Verified personal read|fixture personal excerpt|transientReceipt/u);
  assert.equal(failReview.headers["x-novarium-transient-reply"],"librarian");
  assert.deepEqual(await listConversationMessages("localread-audit-libfail",undefined,b.memoryOwnerId),[]);
  assert.deepEqual(audits.map(x=>[x.ownerId,x.capability,x.resource,x.decision,x.outcome,x.details]),[
    [b.memoryOwnerId,"todos.read","personal-todos","allow","succeeded",null],
    [b.memoryOwnerId,"memory.read","personal-librarian","allow","succeeded",null],
    [b.memoryOwnerId,"todos.read","personal-todos","deny","failed","TOOL_SWITCHED_OFF"],
    ["untrusted","memory.read","personal-librarian","deny","failed","PERSONAL_READ_FORBIDDEN"],
    [b.memoryOwnerId,"todos.read","personal-todos","deny","failed","PERSONAL_READ_UNAVAILABLE"],
    [b.memoryOwnerId,"memory.read","personal-librarian","deny","failed","LIBRARIAN_UNAVAILABLE"],
  ]);
  assert.doesNotMatch(JSON.stringify(audits),/fixture private task content|fixture personal excerpt|Тестова задача|тестов[оа]/u);
  todoSpy.mock.restore();libSpy.mock.restore();
  auditUnavailable=true;
  const stillRead=await post(hostB,b,"Show my tasks","localread-audit-storage-off",choice).expect(200);
  assert.match(stillRead.text,/"mode":"verified-tool-output"/u);
  assert.match(stillRead.text,/"ok":true/u);
  assert.equal(model.mock.callCount(),0);
  for(const spy of billing)assert.equal(spy.mock.callCount(),0);
});

test("ordinary Council discussion remains the selected-model consultation, not direct read on either surface", async t=>{
  const previous={};
  for(const [key,value] of Object.entries({VERTEX_AI_ENABLED:"true",VERTEX_AI_PROJECT_ID:"novarium-test",GEMINI_API_KEY:"fixture-only"})){
    previous[key]=process.env[key];process.env[key]=value;
  }
  t.after(()=>{for(const [key,value] of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value});
  const read=t.mock.method(getPersonalTodoService(),"list",()=>{throw Error("no todo read in discussion")});
  const lib=t.mock.method(getLibrarian(),"review",()=>{throw Error("no Library read in discussion")});
  const calls=[];
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    const hostname=new URL(url).hostname;
    assert.equal(hostname,"generativelanguage.googleapis.com");
    calls.push(JSON.parse(options.body));
    return Response.json({candidates:[{content:{parts:[{text:"Fixture advice for restaurant planning."}]}}]});
  });
  const plans=getProductPlansService();
  const reserve=t.mock.method(plans,"reserve",async()=> "fixture-reservation");
  t.mock.method(plans,"usage",async()=>({remaining:100}));
  for(const [i,[host,identity]] of [[hostA,a],[hostB,b],[hostB,a]].entries()){
    const response=await post(host,identity,"Как да планирам ресторант?", "core-discussion-"+i,{council:true,councilProviders:["gemini-api"],model:"auto"}).expect(200);
    assert.match(response.text,/"mode":"council"/u);
    assert.match(response.text,/Fixture advice for restaurant planning/u);
    assert.doesNotMatch(response.text,/avatarContractVersion|verified-tool-output/u);
  }
  assert.equal(calls.length,3);
  assert.equal(reserve.mock.callCount(),1);
  assert.equal(reserve.mock.calls[0].arguments[0].memoryOwnerId,b.memoryOwnerId);
  assert.equal(read.mock.callCount(),0);assert.equal(lib.mock.callCount(),0);
});
