import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";
import { DirectMessageService, userHandleFor } from "../src/services/directMessageService.js";
import { createDirectMessageRouter } from "../src/routes/directMessageRouter.js";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
const COLLECTION="synchron-direct-messages-v1", ID="messages";
const users={a:{email:"a@fixture.invalid",displayName:"A"},b:{email:"b@fixture.invalid",displayName:"B"},c:{email:"c@fixture.invalid",displayName:"C"}};
const h=who=>userHandleFor(users[who].email);
const clash=()=>Object.assign(new Error("synthetic clash"),{upstreamStatus:400,upstreamErrorStatus:"FAILED_PRECONDITION"});
const rows=async store=>(await store.get(COLLECTION,ID))?.data?.items||[];
function makeApp(service,pushCalls){return request(express().use(express.json(),(req,res,next)=>{ req.owner=users[req.get("x-synthetic-profile")];if(!req.owner)return res.sendStatus(401);next(); },createDirectMessageRouter({service,env:{},pushService:{notifyUser:async to=>pushCalls.push(to)},fetchImpl:async()=>{throw Error("no external provider");}})));}
const send=(api,who,body)=>api.post("/").set("x-synthetic-profile",who).send({to:h(who==="a"?"b":"a"),body});
const react=(api,who,id,emoji="❤️")=>api.post(`/${id}/react`).set("x-synthetic-profile",who).send({emoji});
const isMessage=ops=>ops.some(op=>op.collection===COLLECTION&&op.id===ID);

// The actual local Firestore contract snapshots metadata and enforces CAS.
// Force a deterministic interleave on two real mounted router/service instances.
test("concurrent first appends and reaction-vs-append preserve all durable rows",async()=>{
  const store=createLocalDocumentStore(),pushCalls=[],writes=[];
  let interleave=null;
  const one=new DirectMessageService({store:{...store,commitOperations:async ops=>{
    if(isMessage(ops)){writes.push(ops[0]);if(interleave){const doIt=interleave;interleave=null;await doIt();}}
    return store.commitOperations(ops);
  }}});
  const two=new DirectMessageService({store});const a=makeApp(one,pushCalls),b=makeApp(two,pushCalls);
  interleave=async()=>{await send(b,"a","second").expect(201);};
  const first=(await send(a,"a","first").expect(201)).body.message;
  assert.equal(writes.length,2);assert.equal(writes[0].createOnly,true);assert.ok(writes[1].updateTime);assert.deepEqual((await rows(store)).map(m=>m.body),["second","first"]);assert.equal(pushCalls.length,2);
  interleave=async()=>{await send(b,"a","third").expect(201);};
  await react(a,"b",first.id).expect(200);
  const persisted=await rows(store);assert.deepEqual(persisted.map(m=>m.body),["second","first","third"]);assert.deepEqual(persisted.find(m=>m.id===first.id).reactions["❤️"],[h("b")]);
  await react(b,"c",first.id).expect(404);assert.equal(pushCalls.length,3);
});

test("known conflicts bounded; unavailable or unversioned read never writes or returns empty fallback",async()=>{
  const store=createLocalDocumentStore(),pushCalls=[];let attempts=0;
  const service=new DirectMessageService({store:{...store,commitOperations:async ops=>{if(isMessage(ops)){attempts++;throw clash();}return store.commitOperations(ops);}}});
  const api=makeApp(service,pushCalls);const response=await send(api,"a","busy").expect(503);assert.equal(response.body.code,"DM_WRITE_BUSY");assert.equal(attempts,5);assert.deepEqual(await rows(store),[]);assert.deepEqual(pushCalls,[]);
  for(const broken of [async()=>{throw Error("private fixture");},async()=>({data:{items:[]}}),async()=>({data:{items:[]},updateTime:"   "}),async()=>({data:{items:[]},updateTime:"2026-02-30T00:00:00Z"}),async()=>({data:{items:null},updateTime:"2026-01-01T00:00:00Z"})]){
    let writes=0;const failure=new DirectMessageService({store:{...store,get:async(c,id,opts)=>id===ID?broken():store.get(c,id,opts),commitOperations:async ops=>{if(isMessage(ops))writes++;return store.commitOperations(ops);}}});const mounted=makeApp(failure,pushCalls);
    const result=await send(mounted,"a","not sent").expect(503);assert.equal(result.body.code,"DM_STORAGE_UNAVAILABLE");assert.doesNotMatch(JSON.stringify(result.body),/private fixture/u);assert.equal(writes,0);await mounted.get("/").set("x-synthetic-profile","a").expect(503);await assert.rejects(failure.exportPerson(users.a),{code:"DM_STORAGE_UNAVAILABLE"});
  }
});

test("lost append ACK verifies exact generated ID and immutable payload; never retries uncertain missing or changed records",async()=>{
  for(const scenario of ["applied-throw","applied-malformed-receipt","not-applied","changed-payload"]){
    const store=createLocalDocumentStore(),pushCalls=[];let commitAttempts=0;
    const service=new DirectMessageService({store:{...store,commitOperations:async ops=>{
      if(!isMessage(ops))return store.commitOperations(ops);commitAttempts++;
      if(scenario==="not-applied")throw Error("synthetic lost response");
      if(scenario==="changed-payload"){const mutated=structuredClone(ops);mutated[0].data.items.at(-1).body="mismatch";await store.commitOperations(mutated);throw Error("synthetic lost response");}
      await store.commitOperations(ops);if(scenario==="applied-malformed-receipt")return {};throw Error("synthetic lost response");
    }}});
    const api=makeApp(service,pushCalls);const result=await send(api,"a","exact message");const accepted=scenario.startsWith("applied-");assert.equal(result.status,accepted?201:503);assert.equal(commitAttempts,1);assert.equal(pushCalls.length,accepted?1:0);
    if(accepted){assert.equal((await rows(store)).length,1);assert.equal(result.body.message.id,(await rows(store))[0].id);assert.equal(result.body.message.durableCommitConfirmed,undefined);}
    else{assert.equal(result.body.code,"DM_COMMIT_UNCERTAIN");assert.equal(result.body.message,undefined);assert.equal(result.body.push,undefined);}
  }
});

test("lost reaction ACK never toggles twice or claims success by matching current emoji",async()=>{
  const store=createLocalDocumentStore(),pushCalls=[];const first=makeApp(new DirectMessageService({store}),pushCalls);const message=(await send(first,"a","reaction target").expect(201)).body.message;let attempts=0;
  const uncertain=makeApp(new DirectMessageService({store:{...store,commitOperations:async ops=>{if(!isMessage(ops))return store.commitOperations(ops);attempts++;await store.commitOperations(ops);throw Error("synthetic lost ACK");}}}),pushCalls);
  const response=await react(uncertain,"b",message.id).expect(503);assert.equal(response.body.code,"DM_COMMIT_UNCERTAIN");assert.equal(attempts,1);assert.deepEqual((await rows(store))[0].reactions["❤️"],[h("b")]);assert.equal(pushCalls.length,1);
});

test("contradictory or missing conflict HTTP status after durable toggle is uncertain and never retried",async()=>{
  for(const [status,label] of [[503,"ABORTED"],[undefined,"ABORTED"],[409,"FAILED_PRECONDITION"],[400,"ALREADY_EXISTS"]]){
    const store=createLocalDocumentStore(),pushCalls=[];const first=makeApp(new DirectMessageService({store}),pushCalls);const message=(await send(first,"a","reaction target").expect(201)).body.message;let attempts=0;
    const uncertain=makeApp(new DirectMessageService({store:{...store,commitOperations:async ops=>{if(!isMessage(ops))return store.commitOperations(ops);attempts++;await store.commitOperations(ops);throw Object.assign(Error("synthetic inconsistent ACK"),{upstreamStatus:status,upstreamErrorStatus:label});}}}),pushCalls);
    const response=await react(uncertain,"b",message.id).expect(503);assert.equal(response.body.code,"DM_COMMIT_UNCERTAIN");assert.equal(attempts,1);assert.deepEqual((await rows(store))[0].reactions["❤️"],[h("b")]);assert.equal(pushCalls.length,1);
  }
});

test("legacy shared 400-row retention and message response shape remain; no new identifiers/collection",async()=>{
  const store=createLocalDocumentStore(),pushCalls=[];const api=makeApp(new DirectMessageService({store}),pushCalls);const first=(await send(api,"a","legacy original").expect(201)).body.message;
  const [record]=await rows(store);const legacy=Array.from({length:400},(_,i)=>({...record,id:`legacy-${i}`,body:`fixture${i}`}));await store.set(COLLECTION,ID,{items:legacy,updatedAt:record.createdAt});
  const second=(await send(api,"a","new").expect(201)).body.message;const persisted=await rows(store);assert.equal(persisted.length,400);assert.equal(persisted[0].id,"legacy-1");assert.equal(persisted.at(-1).id,second.id);assert.deepEqual(Object.keys(second).sort(),Object.keys(first).sort());assert.equal(pushCalls.length,2);
});

test("router refuses legacy/custom service without verified receipt even if it returns a message",async()=>{
  const pushes=[];const api=makeApp({sendMessage:async()=>({id:"unverified",to:h("b")})},pushes);const result=await send(api,"a","not verified").expect(503);assert.equal(result.body.code,"DM_COMMIT_UNCERTAIN");assert.deepEqual(pushes,[]);
});
