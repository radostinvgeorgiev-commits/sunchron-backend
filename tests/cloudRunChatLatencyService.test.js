import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCloudRunChatLatency } from '../src/services/cloudRunChatLatencyService.js';
const args={projectId:'fixture-project',service:'fixture-service',region:'europe-west1',revision:'fixture-service-00001-x',checkedAt:'2026-12-29T00:02:35Z'};
const logName='projects/fixture-project/logs/run.googleapis.com%2Frequests';
const labels={project_id:args.projectId,service_name:args.service,location:args.region,revision_name:args.revision};
function row(id,latency,status=200,extra={}){return {logName,resource:{type:'cloud_run_revision',labels},timestamp:'2026-12-28T23:59:30.123456789Z',insertId:id,httpRequest:{requestMethod:'POST',requestUrl:'https://novariumai.com/chat/chat?fixture-secret=query',status,latency,remoteIp:'fixture-private-ip'},textPayload:'fixture-private-message',...extra};}
function runner(...pages){const calls=[];const check=async(raw,pick,options)=>{calls.push({url:new URL(raw),options});const payload=pages[calls.length-1];assert.ok(payload);return payload.failure||{status:'pass',...pick(payload)}};return {calls,run:overrides=>checkCloudRunChatLatency({...args,...overrides,check})};}
test('canonical requests only: actual durations nearest ranks, separate HTTP 2xx, complete pages and privacy',async()=>{
  const a=row('private-id-1','1.25s');const b=row('private-id-2','0.005000001s',200,{httpRequest:{requestMethod:'POST',requestUrl:'https://cloudaicore.com/chat/chat',status:200,latency:'0.005000001s'}});
  const c=row('private-id-3','8s',503);const d=row('private-id-4','2s',200);
  const f=runner({entries:[a,b],nextPageToken:'opaque-1'},{entries:[],nextPageToken:'opaque-2'},{entries:[c,d]});
  const report=await f.run();assert.equal(report.status,'pass');assert.equal(report.windowStart,'2026-12-28T23:30:00.000Z');assert.equal(report.windowEnd,'2026-12-29T00:00:00.000Z');
  assert.deepEqual(report.allHttp,{sampleCount:4,p50Ms:1250,p95Ms:8000,sampleAdequacy:'small-sample'});assert.deepEqual(report.http2xx,{sampleCount:3,p50Ms:1250,p95Ms:2000,sampleAdequacy:'small-sample'});
  assert.equal(report.observedStartMinute,'2026-12-28T23:59:00Z');assert.equal(report.coverage,'all-returned-pages-not-ingestion-completeness');assert.doesNotMatch(JSON.stringify(report),/fixture-private|fixture-secret|private-id|123456789|opaque|https:\/\//u);
  for(const {url,options} of f.calls){assert.equal(url.origin,'https://logging.googleapis.com');assert.equal(url.pathname,'/v2/entries:list');assert.equal(options.method,'POST');assert.ok(options.timeoutMs>0&&options.timeoutMs<=8000);assert.equal(url.searchParams.get('fields'),'entries(logName,resource(type,labels),timestamp,insertId,httpRequest(requestMethod,requestUrl,status,latency)),nextPageToken');assert.deepEqual(options.body.resourceNames,['projects/fixture-project']);assert.match(options.body.filter,/resource.labels.revision_name = "fixture-service-00001-x"/u);assert.match(options.body.filter,/httpRequest.requestMethod = "POST"/u);assert.ok(options.body.filter.includes('^https://(novariumai[.]com|cloudaicore[.]com)/chat/chat([?][^#]*)?$'));assert.equal(options.body.pageSize,100);}
  assert.equal(f.calls[1].options.body.pageToken,'opaque-1');assert.equal(f.calls[2].options.body.pageToken,'opaque-2');
});
test('foreign, deceptive or noncanonical URL paths never become chat timing samples',async()=>{
  const invalid=['https://novariumai.com.evil.test/chat/chat','https://novariumai.com@evil.test/chat/chat','https://evil.test/?https://novariumai.com/chat/chat','https://novariumai.com:443/chat/chat','http://novariumai.com/chat/chat','https://novariumai.com/chat/chat/','https://novariumai.com/chat/chatty','https://novariumai.com/chat/../chat/chat','https://novariumai.com/%63hat/chat','https://novariumai.com/chat/chat#fixture','https://novariumai.com/chat/chat\n','https://novariumai.com/chat/chat?query=hello world','https://fixture.run.app/chat/chat'];
  for(const requestUrl of invalid){const entry=row('x','1s');entry.httpRequest.requestUrl=requestUrl;const result=await runner({entries:[entry]}).run();assert.equal(result.errorCode,'CHAT_HTTP_SCOPE_MISMATCH',requestUrl);assert.equal(result.allHttp,undefined);}
  for(const entry of [row('x','1s',200,{logName:'projects/other/logs/run.googleapis.com%2Frequests'}),row('x','1s',200,{resource:{type:'cloud_run_revision',labels:{...labels,revision_name:'wrong'}}}),row('x','1s',200,{httpRequest:{requestMethod:'GET',requestUrl:'https://novariumai.com/chat/chat',status:200,latency:'1s'}})])assert.equal((await runner({entries:[entry]}).run()).errorCode,'CHAT_HTTP_SCOPE_MISMATCH');
});
test('malformed dates, missing or invalid duration, stale row, duplicate and incomplete pages fail closed',async()=>{
  const good=row('x','1s');
  const cases=[
    [[{entries:[row('x','-1s')]}],'CHAT_HTTP_LATENCY_INVALID'],[[{entries:[row('x',undefined)]}],'CHAT_HTTP_LATENCY_INVALID'],[[{entries:[row('x','1.1234567890s')]}],'CHAT_HTTP_LATENCY_INVALID'],[[{entries:[row('x','1s\n')]}],'CHAT_HTTP_LATENCY_INVALID'],
    [[{entries:[row('x','1s',200,{timestamp:'2026-12-29T00:00:00Z'})]}],'CHAT_HTTP_ENTRY_INVALID'],[[{entries:[row('x','1s',200,{timestamp:'2026-11-31T23:59:00Z'})]}],'CHAT_HTTP_ENTRY_INVALID'],[[{entries:[row('x','1s',200,{timestamp:'2026-12-28T23:59:30Z\n'})]}],'CHAT_HTTP_ENTRY_INVALID'],
    [[{entries:[good],nextPageToken:'a'},{entries:[{...good,timestamp:'2026-12-28T23:59:30.123456789Z'}]}],'CHAT_HTTP_DUPLICATE_ENTRY'],
    [[{entries:[good],nextPageToken:'a'},{nextPageToken:'a'}],'CHAT_HTTP_PAGE_REPEATED'],[[{nextPageToken:'a'},{nextPageToken:'b'},{nextPageToken:'c'},{nextPageToken:'d'}],'CHAT_HTTP_PAGE_LIMIT'],
    [[{entries:[good],nextPageToken:'a'},{failure:{status:'fail',errorCode:'GOOGLE_CLOUD_PERMISSION_DENIED'}}],'GOOGLE_CLOUD_PERMISSION_DENIED'],[[{entries:[good],nextPageToken:9}],'CHAT_HTTP_PAGE_INVALID'],[[{entries:[good],partial:true}],'CHAT_HTTP_RESPONSE_INVALID'],[[{}],'CHAT_HTTP_NO_SAMPLE']
  ];
  for(const [pages,code] of cases){const result=await runner(...pages).run();assert.equal(result.status,'unavailable',code);assert.equal(result.errorCode,code);assert.equal(result.allHttp,undefined);assert.equal(result.http2xx,undefined);}
  for(const overrides of [{revision:null},{revision:'other-rev'},{checkedAt:'2026-02-30T00:00:00Z'},{readDeadline:performance.now()-1}]){const f=runner();assert.equal((await f.run(overrides)).status,'unavailable');assert.equal(f.calls.length,0);}
});
test('zero 2xx count does not fabricate percentiles; zero duration and exact fractional sample supported',async()=>{
  const result=await runner({entries:[row('x','0s',429),row('y','0.000000001s',500)]}).run();assert.equal(result.status,'pass');assert.equal(result.allHttp.p50Ms,0);assert.equal(result.allHttp.p95Ms,0.000001);assert.deepEqual(result.http2xx,{sampleCount:0});
});
