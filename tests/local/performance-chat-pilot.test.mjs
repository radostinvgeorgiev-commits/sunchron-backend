// Real mounted /chat, local stores, fake identities/providers. Only loopback
// transport; every upstream fetch is exact allowlisted and synthesized.
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { performance } from 'node:perf_hooks';
import express from 'express';
import { GoogleAuth } from 'google-auth-library';

// Refuse any inherited real provider credentials before importing the app.
for (const name of Object.keys(process.env)) {
  if (/^(?:OPENAI|GEMINI|ANTHROPIC|CLAUDE|GROK|XAI|DEEPSEEK|GOOGLE|GITHUB|AZURE|VERTEX|FIRESTORE|PERSISTENCE|MEMORY|AI_CORE)_/u.test(name)) delete process.env[name];
}
Object.assign(process.env, { NODE_ENV:'test', MEMORY_BACKEND:'local', PERSISTENCE_BACKEND:'local', AI_CORE_PROVIDER:'vertex-gemini', VERTEX_AI_ENABLED:'true', VERTEX_AI_PROJECT_ID:'fixture-latency', VERTEX_AI_LOCATION:'global', VERTEX_AI_MODEL:'gemini-3.8-flash', GOOGLE_CLIENT_ID:'fixture-client', GOOGLE_CLIENT_SECRET:'fixture-not-secret', GOOGLE_REDIRECT_URI:'https://fixture.invalid/callback' });
let importAttempt = false;
globalThis.fetch = async () => { importAttempt = true; throw Error('network prohibited during import'); };
const { default: router } = await import('../../src/routes/chat.js');
const { createPublicAiBudgetContext } = await import('../../src/services/publicAiBudget.js');
const { getProductPlansService } = await import('../../src/services/productPlansService.js');
const { createSession, GOOGLE_MEMBER_SCOPES, resetGoogleSessionsForTests } = await import('../../src/services/googleDriveService.js');
const { setFirestoreTaskRunStoreForTests } = await import('../../src/services/taskRunService.js');
const { setMemorySuggestionStoreForTests } = await import('../../src/services/memorySuggestionService.js');
const { createLocalDocumentStore } = await import('../../src/services/localDocumentStore.js');
assert.equal(importAttempt, false);
const roles = ['member', 'owner'];
const identity = role => ({ id:role, role, authProvider:'identity-platform', memoryOwnerId:`identity-platform:fixture-latency-${role}` });
const geminiPath = '/v1/projects/fixture-latency/locations/global/publishers/google/models/gemini-3.8-flash:generateContent';
const percentile = (xs,p) => [...xs].sort((a,b)=>a-b)[Math.ceil(xs.length*p)-1];

function post(port, role, cookie, message, sessionId, extra={}) {
  const body = JSON.stringify({ message, sessionId, primaryAvatar:true, model:'vertex-gemini-3.8-flash', ...extra });
  const start = performance.now();
  return new Promise((resolve,reject) => {
    const req=http.request({ hostname:'127.0.0.1', port, path:'/chat', method:'POST', headers:{ 'Content-Type':'application/json', 'Content-Length':Buffer.byteLength(body), Host:role==='owner'?'cloudaicore.com':'novariumai.com', Cookie:`synchron_google_session=${cookie}` } }, res=>{
      let pending='', firstText=null, terminal=null, done=null;
      res.setEncoding('utf8');
      res.on('data', chunk=>{
        pending+=chunk;
        let at;
        while ((at=pending.indexOf('\n\n'))>=0) {
          const frame=pending.slice(0,at); pending=pending.slice(at+2);
          const name=frame.match(/^event: ([^\n]+)$/mu)?.[1];
          const value=frame.match(/^data: (.+)$/mu)?.[1];
          if (!name || !value) continue;
          const data=JSON.parse(value);
          if (name==='token' && typeof data.token==='string' && data.token.trim() && firstText===null) firstText=performance.now()-start;
          if (name==='done'||name==='error') { terminal=name; done=data; }
        }
      });
      res.on('end',()=>resolve({ status:res.statusCode, firstTextMs:firstText, elapsedMs:performance.now()-start, terminal, done }));
      res.on('error',reject);
    });
    req.on('error',reject);
    req.setTimeout(8000,()=>req.destroy(new Error('local fixture timeout')));
    req.end(body);
  });
}

test('mounted chat synthetic baseline: first visible text, completion and actual adapter counts', async t=>{
  const counts=[]; let reservations=0, blocked=0, currentRole=null; const runs=new Map();
  resetGoogleSessionsForTests();
  setMemorySuggestionStoreForTests(createLocalDocumentStore());
  setFirestoreTaskRunStoreForTests({get:async id=>runs.has(id)?{id,data:structuredClone(runs.get(id))}:null,set:async(id,data)=>void runs.set(id,structuredClone(data)),listByOwner:async(hash,limit=100)=>[...runs].filter(([,data])=>data.ownerHash===hash).slice(0,limit).map(([id,data])=>({id,data:structuredClone(data)}))});
  t.after(()=>{resetGoogleSessionsForTests();setFirestoreTaskRunStoreForTests(null);setMemorySuggestionStoreForTests(null)});
  t.mock.method(GoogleAuth.prototype,'getClient',async()=>({getRequestHeaders:async()=>({Authorization:'Bearer fixture'})}));
  t.mock.method(getProductPlansService(),'usage',async()=>({remaining:100}));
  t.mock.method(getProductPlansService(),'useFreeChat',async()=>false);
  t.mock.method(globalThis,'fetch',async(raw,opts={})=>{
    const url=new URL(String(raw));
    if(url.origin==='https://aiplatform.googleapis.com' && url.pathname===geminiPath && !url.search && !url.hash && !url.username && !url.password){
      const body=JSON.parse(opts.body||'{}');
      let type='model-final', content='Synthetic answer';
      if (JSON.stringify(body).includes('Ти си планировчикът на NovariumAI')) { type='model-planner';content='{"calls":[]}'; }
      else if(body.generationConfig?.responseMimeType==='application/json'){type='model-intent';content='{"action":"none","calls":[]}';}
      if(body.tools?.some(x=>x.googleSearch)){type='tool-web-model';content='Synthetic web result';}
      counts.push(type);
      return Response.json({modelVersion:'gemini-3.8-flash',candidates:[{content:{parts:[{text:content}]},finishReason:'STOP'}]});
    }
    if(url.origin==='https://www.googleapis.com' && url.pathname==='/calendar/v3/calendars/primary/events' && !url.username&&!url.password&&!url.hash){
      const marker=new Headers(opts.headers).get('authorization');
      assert.ok(roles.includes(currentRole), 'calendar call must belong to the current measured turn');
      assert.equal(marker, `Bearer fixture-${currentRole}`, 'exact current role, never another profile credential');
      counts.push('tool-calendar');
      return Response.json({items:[{id:'fixture-event',summary:'Synthetic calendar',start:{dateTime:'2026-09-01T10:00:00+03:00'},end:{dateTime:'2026-09-01T11:00:00+03:00'}}]});
    }
    blocked++; throw Error('blocked non-fixture endpoint');
  });
  const app=express().use(express.json(),(req,_res,next)=>{ req.owner=identity(req.headers.host==='cloudaicore.com'?'owner':'member');next(); }, createPublicAiBudgetContext({reserve:async()=>{reservations++;return 'fixture';}}),router);
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const port=server.address().port;
  const cookies={};
  for(const role of roles){
    const claims=Buffer.from(JSON.stringify({sub:role+'-fixture',email:role+'@example.invalid',email_verified:true,aud:process.env.GOOGLE_CLIENT_ID,iss:'accounts.google.com'})).toString('base64url');
    cookies[role]=await createSession({access_token:'fixture-'+role,expires_in:3600,scope:GOOGLE_MEMBER_SCOPES.join(' '),id_token:`e30.${claims}.signature`},identity(role));
  }
  const cases=[
    {name:'greeting',message:'Здравей', expected:['model-final']},
    {name:'semantic-question',message:'Как се определя площта на кръг?', expected:['model-planner','model-final']},
    {name:'no-tools',message:'Обясни какво е кръг, без инструменти.',expected:['model-final']},
    {name:'direct-calendar',message:'Покажи календара ми', expected:['tool-calendar']},
  ];
  const results=[];
  for(const role of roles) for(const fixture of cases){
    const samples=[], first=[];let firstObserved;
    for(let i=0;i<21;i++){
      const before=counts.length;
      currentRole=role;
      let answer;
      try { answer=await post(port,role,cookies[role],fixture.message,`fixture-latency-${role}-${fixture.name}-${i}`); }
      finally { currentRole=null; }
      assert.equal(answer.status,200);assert.equal(answer.terminal,'done');assert.equal(answer.done.ok,true);
      assert.deepEqual(counts.slice(before),fixture.expected,`${role}:${fixture.name}`);
      assert.ok(answer.firstTextMs!==null && answer.firstTextMs>=0 && answer.elapsedMs>=answer.firstTextMs);
      if(fixture.name==='direct-calendar'){ assert.equal(answer.done.mode,'verified-tool-output');assert.equal(answer.done.task.verified,true); }
      if(i===0){firstObserved={elapsedMs:answer.elapsedMs,firstVisibleMs:answer.firstTextMs};}else{samples.push(answer.elapsedMs);first.push(answer.firstTextMs);}
    }
    results.push({role,case:fixture.name,context:'fresh-conversation/warm-local-process',firstObserved, samples:samples.length,adapterCallsPerTurn:fixture.expected,p50Ms:percentile(samples,.5),p95Ms:percentile(samples,.95),firstVisibleP50Ms:percentile(first,.5),firstVisibleP95Ms:percentile(first,.95)});
  }
  assert.equal(blocked,0);
  assert.equal(importAttempt,false);
  assert.equal(reservations,84); // member final + planner reservations, no calendar or owner reservation
  t.diagnostic(JSON.stringify({kind:'synthetic-local-mounted-chat-not-production',blocked,reservations,results}));
});
