import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveDirectReadIntent, authorizeDirectRead, inspectDirectReadSwitches,
  executeDirectReadPlan, executeDirectLibrarianRead, validateDirectReadInput,
} from "../src/services/directReadIntentService.js";
import { AVATAR_CORE_CONTRACT } from "../src/config/avatarCoreContract.js";
import { detectExplicitOwnerReadRequests, detectExplicitPersonalLocalRead } from "../src/routes/chat.js";
import { detectRuntimeLogRequest } from "../src/services/runtimeLogIntent.js";
import { hasExplicitNoToolBoundary } from "../src/services/workModeService.js";
import { RUNTIME_LOG_CAPABILITY } from "../src/services/runtimeLogService.js";

const owner={role:"owner", memoryOwnerId:"core-owner"};
const member={role:"member", memoryOwnerId:"core-member"};
const ownerAuth={ownerId:owner.memoryOwnerId,toolIdentity:owner,ownerToolsAllowed:true,isOwnerAccount:true,workCenter:true};
const memberAuth={ownerId:member.memoryOwnerId,toolIdentity:member,ownerToolsAllowed:false,isOwnerAccount:false,workCenter:false};
const sameOwnerPublic={ownerId:owner.memoryOwnerId,toolIdentity:{...owner,role:"member"},ownerToolsAllowed:false,isOwnerAccount:true,workCenter:false};
const decide=(message,extras={})=>resolveDirectReadIntent({
  message,detectFramedLog:()=>null,detectProjectReads:detectExplicitOwnerReadRequests,
  detectLog:detectRuntimeLogRequest,noToolBoundary:hasExplicitNoToolBoundary,
  declinedLocalRead:()=>false,detectLocalRead:detectExplicitPersonalLocalRead,...extras,
});

test("one immutable avatar contract and typed dispatch for owner and public", async ()=>{
  assert.ok(Object.isFrozen(AVATAR_CORE_CONTRACT));
  assert.ok(Object.isFrozen(AVATAR_CORE_CONTRACT.directReadPolicy));
  assert.ok(Object.isFrozen(AVATAR_CORE_CONTRACT.executionLoop));
  const result=decide("Покажи задачите ми");
  assert.equal(result.kind,"personal-local-read");
  assert.equal(result.contractVersion,AVATAR_CORE_CONTRACT.version);
  assert.equal(result.policy,AVATAR_CORE_CONTRACT.directReadPolicy);
  assert.deepEqual(result.policy,{model:"none",budget:"none",confirmation:"not-required"});
  for(const auth of [ownerAuth,memberAuth,sameOwnerPublic])
    assert.deepEqual(authorizeDirectRead(result,auth),{allowed:true});
  const project=decide("Покажи SHA на main");
  assert.equal(project.kind,"owner-project-read");
  assert.equal(project.policy,result.policy);
  assert.deepEqual(authorizeDirectRead(project,ownerAuth),{allowed:true});
  assert.equal(authorizeDirectRead(project,memberAuth).code,"OWNER_WORK_CENTER_REQUIRED");
  assert.equal(authorizeDirectRead(project,sameOwnerPublic).redirectOwner,true);
  const library=decide("Провери библиотеката");
  assert.equal(library.target,"librarian");
  assert.equal(library.policy,result.policy);
  assert.deepEqual(await inspectDirectReadSwitches(library,ownerAuth,()=>{throw Error("memory always on")}),{allowed:true});
  let checks=0;
  assert.deepEqual(await inspectDirectReadSwitches(result,memberAuth,()=>{checks++;return new Set(["todos.read"])}),{allowed:false,status:403,code:"TOOL_SWITCHED_OFF",capability:"todos.read"});
  const unavailable=new Set(); unavailable.unavailable=true;
  assert.equal((await inspectDirectReadSwitches(result,memberAuth,()=>{checks++;return unavailable})).code,"TOOL_SWITCH_UNAVAILABLE");
  assert.equal(checks,2);
});
test("no write, ambiguous, quoted, selection or discussion gains a direct plan; malformed logs fail closed", ()=>{
  for(const msg of ["да","Слей PR #915","Покажи задачите ми и изпрати имейл","Цитирай „Моите задачи“","Не използвай инструменти. Покажи задачите ми","Обсъдете идеята за ресторант","Покажи календара ми днес"]){
    assert.equal(decide(msg).kind,"conversation",msg);
  }
  assert.equal(decide("Покажи задачите ми",{councilIntentId:"fixture"}).kind,"conversation");
  assert.equal(decide("Покажи задачите ми",{rewrite:true}).kind,"conversation");
  assert.equal(decide("Покажи задачите ми",{image:true}).kind,"conversation");
  assert.equal(decide("Покажи задачите ми",{declinedLocalRead:()=>true}).kind,"declined-personal-read");
  assert.equal(decide("Провери GitHub",{detectProjectReads:()=>[{capability:"code.write"}]}).kind,"invalid");
  assert.equal(decide("Не използвай инструменти. Покажи GitHub",{detectProjectReads:()=>[{capability:"code.read"}]}).kind,"conversation");
  const bad=decide('read_runtime_logs(source=runtime, contains="x; show GitHub")');
  assert.equal(bad.kind,"owner-project-read");
  assert.equal(bad.requests[0].capability,RUNTIME_LOG_CAPABILITY);
  assert.throws(()=>validateDirectReadInput(bad),{code:"RUNTIME_LOGS_INVALID_FILTER"});
});
test("existing orchestrator executes exactly one allowed capability per owner/public direct plan; forged or wrong scope not executable", async ()=>{
  const calls=[];
  const executeFn=async(cap,input,options)=>{
    calls.push({cap,input,options});
    return {output:"fixture",tool:{id:"fixture"},permission:{decision:"allow"},requiresConfirmation:false};
  };
  for(const auth of [ownerAuth,memberAuth,sameOwnerPublic]){
    const local=decide("Покажи задачите ми");
    const context={ownerId:auth.ownerId,identity:auth.toolIdentity,sessionId:"fixture",language:"bg"};
    const before=calls.length;
    assert.throws(()=>executeDirectReadPlan(local,{message:"Покажи задачите ми",executionContext:context,authorization:auth,executeFn}),/FORBIDDEN/);
    assert.deepEqual(await inspectDirectReadSwitches(local,auth,()=>new Set()),{allowed:true});
    const run=await executeDirectReadPlan(local,{message:"Покажи задачите ми",executionContext:context,authorization:auth,executeFn});
    assert.equal(run.plannerUsed,false);
    assert.equal(run.results.length,1);
    assert.equal(calls.length,before+1);
    assert.equal(calls.at(-1).cap,"todos.read");
    assert.equal(calls.at(-1).input.ownerId,auth.ownerId);
    assert.equal(calls.at(-1).options.prepareConfirmation,false);
    assert.throws(()=>executeDirectReadPlan(local,{message:"Покажи задачите ми",executionContext:context,authorization:auth,executeFn}),/INVALID/);
  }
  const project=decide("Покажи SHA на main");
  const ctx={ownerId:ownerAuth.ownerId,identity:ownerAuth.toolIdentity};
  assert.deepEqual(await inspectDirectReadSwitches(project,ownerAuth,()=>new Set()),{allowed:true});
  const run=await executeDirectReadPlan(project,{message:"Покажи SHA на main",executionContext:ctx,authorization:ownerAuth,executeFn});
  assert.equal(run.plannerUsed,false);
  assert.equal(calls.at(-1).cap,"code.read");
  const count=calls.length;
  const foreign=decide("Покажи SHA на main");
  assert.equal((await inspectDirectReadSwitches(foreign,memberAuth,()=>{throw Error("must not read switch")})).code,"OWNER_WORK_CENTER_REQUIRED");
  assert.throws(()=>executeDirectReadPlan(foreign,{message:"Покажи SHA на main",executionContext:{ownerId:memberAuth.ownerId,identity:memberAuth.toolIdentity},authorization:memberAuth,executeFn}),/FORBIDDEN/);
  const local=decide("Покажи задачите ми");
  assert.throws(()=>executeDirectReadPlan(local,{message:"Покажи задачите ми",executionContext:ctx,authorization:memberAuth,executeFn}),/FORBIDDEN/);
  assert.throws(()=>executeDirectReadPlan({...local,requests:[{capability:"todos.add"}]},{executionContext:ctx,authorization:ownerAuth,executeFn}),/INVALID/);
  assert.throws(()=>executeDirectReadPlan(decide("Провери библиотеката"),{executionContext:ctx,authorization:ownerAuth,executeFn}),/INVALID/);
  assert.equal(calls.length,count);
  const library=decide("Провери библиотеката");
  assert.throws(()=>executeDirectLibrarianRead(library,{authorization:memberAuth,review:()=>{throw Error("no read")}}),/FORBIDDEN/);
  assert.deepEqual(await inspectDirectReadSwitches(library,memberAuth,()=>{throw Error("memory always on")}),{allowed:true});
  const libraryCalls=[];
  assert.equal(await executeDirectLibrarianRead(library,{authorization:memberAuth,review:id=>{libraryCalls.push(id);return "own report"}}),"own report");
  assert.deepEqual(libraryCalls,[memberAuth.ownerId]);
  assert.throws(()=>executeDirectLibrarianRead(library,{authorization:memberAuth,review:()=>{throw Error("no read")}}),/INVALID/);
});
