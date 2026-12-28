import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { createVoiceRouter } from "../src/routes/voiceRouter.js";
import { createRequireOwnerSession } from "../src/middleware/ownerAuth.js";
import { createPublicAiBudgetContext, reservePublicAiVoice } from "../src/services/publicAiBudget.js";
import { voiceRequestBinding } from "../src/utils/voiceBinding.js";
const a={id:"a",memoryOwnerId:"identity-platform:a",authProvider:"google",role:"owner"};
const b={id:"b",memoryOwnerId:"identity-platform:b",authProvider:"google",role:"member"};
test("opaque voice binding changes with account, auth alias and role; stale submit never reaches paid adapter",async()=>{
  const binding=voiceRequestBinding(a);
  assert.match(binding,/^[a-f0-9]{64}$/u);
  assert.notEqual(binding,voiceRequestBinding(b));
  assert.notEqual(binding,voiceRequestBinding({...a,role:"member"}));
  assert.notEqual(binding,voiceRequestBinding({...a,authProvider:"github"}));
  assert.equal(voiceRequestBinding({role:"owner"}),null);
  const reserves=[],calls=[];
  let current=b;
  const app=express();app.use(express.json(),createRequireOwnerSession({
    getUserSession:async()=>({user:current}),getSession:async()=>null,
  }),createPublicAiBudgetContext({reserve:async(id,units)=>reserves.push({id:id.memoryOwnerId,units})}));
  app.use("/api/voice",createVoiceRouter({transcribe:async()=>{calls.push(current.memoryOwnerId);await reservePublicAiVoice("fixture","fixture");return {text:"fixture",provider:"vertex-gemini"};}}));
  const api=request(app);
  const submit=expectedVoiceBinding=>api.post("/api/voice/transcribe").send({audio:"synthetic",mimeType:"audio/mp4",voiceClient:"plain-dictation-v1",expectedVoiceBinding});
  await submit(binding).expect(409);
  await submit(voiceRequestBinding({...b,role:"owner"})).expect(409);
  await submit(undefined).expect(409);
  assert.deepEqual([reserves,calls],[[],[]]);
  await submit(voiceRequestBinding(b)).expect(200);
  assert.deepEqual(reserves,[{id:b.memoryOwnerId,units:1}]);
  current=a;
  await submit(binding).expect(200);
  assert.equal(reserves.length,1);
  // The pre-existing My Day request contract is deliberately retained.
  await api.post("/api/voice/transcribe").send({audio:"legacy"}).expect(200);
  assert.deepEqual(calls,[b.memoryOwnerId,a.memoryOwnerId,a.memoryOwnerId]);
});
