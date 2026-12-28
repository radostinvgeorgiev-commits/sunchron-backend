import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCloudRunInventory } from '../src/services/cloudRunInventoryService.js';
const args={projectId:'fixture-project',projectNumber:'123456789',service:'synchron-backend-google',region:'europe-west1'};
const base=kind=>`projects/123456789/locations/europe-west1/${kind}`;
function service(name,changes={}){
  return {name:`${base('services')}/${name}`,terminalCondition:{state:'CONDITION_SUCCEEDED',lastTransitionTime:'2026-12-29T00:02:03.123456789Z',message:'fixture-private-message'},createTime:'2026-12-27T00:00:00Z',updateTime:'2026-12-29T00:00:00Z',generation:'2',observedGeneration:'2',latestReadyRevision:`${base('services')}/${name}/revisions/${name}-00001-a`,latestCreatedRevision:`${name}-00001-a`,trafficStatuses:[{revision:`${name}-00001-a`,percent:100,uri:'https://fixture-private-url.invalid'}],template:{serviceAccount:'fixture-private-account',containers:[{env:[{value:'fixture-private-env'}]}]},...changes};
}
function job(name,changes={}){
  return {name:`${base('jobs')}/${name}`,terminalCondition:{state:'CONDITION_SUCCEEDED'},latestCreatedExecution:{name:`${base('jobs')}/${name}/executions/${name}-abc`,completionStatus:'EXECUTION_FAILED',createTime:'2026-12-27T00:00:00Z',completionTime:'2026-12-27T00:01:00Z'},...changes};
}
function runner(servicePages,jobPages){
  const calls=[];const indices={services:0,jobs:0};
  const check=async(raw,pick,opts)=>{
    const url=new URL(raw);const kind=url.pathname.split('/').at(-1);
    const index=indices[kind]++;calls.push({url,opts});
    const page=(kind==='services'?servicePages:jobPages)[index];assert.ok(page,'unexpected page');
    return page.failure||{status:'pass',httpStatus:200,...pick(page)};
  };
  return {calls,run:overrides=>checkCloudRunInventory({...args,...overrides,check})};
}
test('exact configured project/region, four-resource inventory and bounded field mask, no raw template/URL/condition prose',async()=>{
  const f=runner([{services:[service('synchron-backend-google')],nextPageToken:'next+/='},{services:[service('synchron-backend',{terminalCondition:{state:'CONDITION_FAILED'},latestCreatedRevision:'synchron-backend-00002-b',observedGeneration:'1'}),service('synchron-backend-staging',{reconciling:true})]}],[{jobs:[job('synchron-supabase-users-migration')]}]);
  const result=await f.run();assert.equal(result.status,'pass');assert.equal(result.services.count,3);assert.equal(result.jobs.count,1);
  const canonical=result.services.resources.find(x=>x.canonical);assert.equal(canonical.name,args.service);assert.equal(canonical.trafficStatus,'reported-allocation');assert.deepEqual(canonical.traffic,[{revision:'synchron-backend-google-00001-a',percent:100}]);assert.equal(canonical.latestReadyRevision,'synchron-backend-google-00001-a');
  const legacy=result.services.resources.find(x=>x.name==='synchron-backend');assert.equal(legacy.condition,'CONDITION_FAILED');assert.equal(legacy.trafficStatus,'last-reconciled');assert.equal(legacy.latestCreatedRevision,'synchron-backend-00002-b');
  const staging=result.services.resources.find(x=>x.name==='synchron-backend-staging');assert.equal(staging.trafficStatus,'transient');assert.equal(staging.traffic,null);
  const migration=result.jobs.resources[0];assert.equal(migration.condition,'CONDITION_SUCCEEDED');assert.equal(migration.latestExecution.completionStatus,'EXECUTION_FAILED');assert.equal(migration.canonical,false);
  assert.doesNotMatch(JSON.stringify(result),/fixture-private|projects\/123456789|next\+\//u);
  assert.equal(f.calls.length,3);
  for(const {url,opts} of f.calls){assert.equal(url.origin,'https://run.googleapis.com');assert.match(url.pathname,/^\/v2\/projects\/fixture-project\/locations\/europe-west1\/(services|jobs)$/u);assert.equal(url.searchParams.get('pageSize'),'20');assert.ok(opts.timeoutMs>0&&opts.timeoutMs<=8000);assert.doesNotMatch(url.searchParams.get('fields'),/template|serviceAccount|env|uri|message|iam/i);assert.equal(url.searchParams.get('fields'),url.pathname.endsWith('/services')?'services(name,createTime,updateTime,terminalCondition(state,lastTransitionTime),reconciling,generation,observedGeneration,latestReadyRevision,latestCreatedRevision,trafficStatuses(revision,percent)),nextPageToken,unreachable':'jobs(name,createTime,updateTime,terminalCondition(state,lastTransitionTime),reconciling,latestCreatedExecution(name,createTime,completionTime,completionStatus)),nextPageToken');}
  assert.equal(f.calls.find(x=>x.url.searchParams.has('pageToken')).url.searchParams.get('pageToken'),'next+/=');
});
test('desired allocation, unknown/invalid statuses or incomplete traffic never become observed percentages',async()=>{
  const n='fixture-service';
  for(const changes of [{trafficStatuses:undefined,traffic:[{percent:100}]},{generation:'3',observedGeneration:'2'},{terminalCondition:{state:'fixture-private-message'}},{trafficStatuses:[{revision:`${n}-1`,percent:80}]},{trafficStatuses:[{revision:'other-service-1',percent:100}]},{reconciling:true},{terminalCondition:{state:'CONDITION_RECONCILING'}}]){
    const result=await runner([{services:[service(n,changes)]}],[{}]).run();assert.equal(result.status,'pass');const r=result.services.resources[0];assert.equal(r.traffic,null);assert.doesNotMatch(JSON.stringify(r),/fixture-private/u);
  }
  const result=await runner([{services:[service(n,{trafficStatuses:[{revision:`${n}-1`,percent:60},{revision:`${n}-2`,percent:40},{revision:`${n}-3`}]})]}],[{jobs:[job('fixture-job',{latestCreatedExecution:undefined})]}]).run();
  assert.deepEqual(result.services.resources[0].traffic.map(x=>x.percent),[60,40,0]);assert.equal(result.jobs.resources[0].latestExecution,null);
});
test('missing scope triggers no reads; denied/truncated/duplicate/malformed or foreign list never becomes zero or partial count',async()=>{
  for(const overrides of [{region:'us-central1'},{projectId:'https://bad'},{service:null}]){const f=runner([],[]);assert.equal((await f.run(overrides)).errorCode,'CLOUD_RUN_INVENTORY_SCOPE_UNVERIFIED');assert.equal(f.calls.length,0);}
  const cases=[
    [ [{failure:{status:'fail',httpStatus:403,errorCode:'GOOGLE_CLOUD_PERMISSION_DENIED'}}], 'GOOGLE_CLOUD_PERMISSION_DENIED'],
    [ [{services:[service('fixture-service')],nextPageToken:'a'},{services:[],nextPageToken:'b'}], 'CLOUD_RUN_INVENTORY_PAGE_LIMIT'],
    [ [{services:[service('fixture-service')],nextPageToken:'a'},{services:[],nextPageToken:'a'}], 'CLOUD_RUN_INVENTORY_PAGE_REPEATED'],
    [ [{services:[service('fixture-service')],nextPageToken:'a'},{services:[service('fixture-service')]}], 'CLOUD_RUN_INVENTORY_SCOPE_OR_DUPLICATE'],
    [ [{services:[service('fixture-service',{name:'projects/other-project/locations/europe-west1/services/fixture-service'})]}], 'CLOUD_RUN_INVENTORY_SCOPE_OR_DUPLICATE'],
    [ [{services:[service('fixture-service',{name:'projects/123456789/locations/us-central1/services/fixture-service'})]}], 'CLOUD_RUN_INVENTORY_SCOPE_OR_DUPLICATE'],
    [ [{services:null}], 'CLOUD_RUN_INVENTORY_INVALID'],
    [ [{name:'not-a-list'}], 'CLOUD_RUN_INVENTORY_INVALID'],
    [ [{services:[],unreachable:['europe-west1']}], 'CLOUD_RUN_INVENTORY_INCOMPLETE'],
    [ [{services:[],nextPageToken:123}], 'CLOUD_RUN_INVENTORY_PAGE_INVALID'],
  ];
  for(const [pages,code] of cases){const result=await runner(pages,[{}]).run();assert.equal(result.status,'partial');assert.equal(result.services.errorCode,code);assert.equal(result.services.count,undefined);assert.equal(result.services.resources,undefined);assert.equal(result.jobs.count,0);}
  const both=await runner([{failure:{status:'fail',errorCode:'GOOGLE_CLOUD_PERMISSION_DENIED'}}],[{failure:{status:'fail',errorCode:'GOOGLE_CLOUD_PERMISSION_DENIED'}}]).run();assert.equal(both.status,'unavailable');
});
test('same project numeric alias must be verified, malformed timestamps and foreign child IDs are not exported',async()=>{
  const f=runner([{services:[service('fixture-service')]}],[{}]);assert.equal((await f.run({projectNumber:null})).services.errorCode,'CLOUD_RUN_INVENTORY_SCOPE_OR_DUPLICATE');
  const result=await runner([{services:[service('fixture-service',{updateTime:'2026-02-30T00:00:00Z',latestReadyRevision:'projects/other/locations/europe-west1/services/fixture-service/revisions/fixture-service-1'})]}],[{jobs:[job('fixture-job',{latestCreatedExecution:{name:'projects/wrong/locations/europe-west1/jobs/fixture-job/executions/fixture-job-1',completionStatus:'EXECUTION_SUCCEEDED'}})]}]).run();
  assert.equal(result.services.resources[0].updateTime,null);assert.equal(result.services.resources[0].latestReadyRevision,null);assert.equal(result.jobs.resources[0].latestExecution,null);
});

test('expired shared owner-read deadline prevents both regional list calls',async()=>{
  const f=runner([],[]);const result=await f.run({readDeadline:performance.now()-1});
  assert.equal(result.status,'unavailable');assert.equal(result.services.errorCode,'CLOUD_RUN_INVENTORY_TIMEOUT');assert.equal(result.jobs.errorCode,'CLOUD_RUN_INVENTORY_TIMEOUT');assert.equal(f.calls.length,0);
});


test('jobs mask uses only documented jobs.list response fields; services retain unreachable guard', async()=>{
  const check=async(raw,pick)=>{
    const url=new URL(raw), mask=url.searchParams.get('fields');
    if(url.pathname.endsWith('/jobs')){
      // Google's list response has only jobs and nextPageToken. A mask
      // requesting unreachable would cause a real INVALID_ARGUMENT/400.
      if(mask.includes('unreachable')) return {status:'fail',httpStatus:400,errorCode:'GOOGLE_CLOUD_API_FAILED'};
      assert.match(mask,/\),nextPageToken$/u);
      return {status:'pass',...pick({jobs:[job('fixture-job')]})};
    }
    assert.match(mask,/\),nextPageToken,unreachable$/u);
    return {status:'pass',...pick({services:[service('fixture-service')],unreachable:['europe-west1']})};
  };
  const result=await checkCloudRunInventory({...args,check});
  assert.equal(result.status,'partial');
  assert.equal(result.jobs.status,'pass');assert.equal(result.jobs.count,1);
  assert.equal(result.services.status,'unavailable');assert.equal(result.services.errorCode,'CLOUD_RUN_INVENTORY_INCOMPLETE');
  assert.equal(result.services.resources,undefined);
});
