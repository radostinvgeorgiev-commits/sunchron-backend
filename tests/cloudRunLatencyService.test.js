import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCloudRunLatency } from '../src/services/cloudRunLatencyService.js';

const scope = { projectId:'fixture-project', service:'fixture-service', region:'europe-west1', revision:'fixture-service-00001-abc', checkedAt:'2026-12-29T00:00:35.000Z' };
const metric = 'run.googleapis.com/request_latencies';
const labels = {project_id:scope.projectId,service_name:scope.service,location:scope.region,revision_name:scope.revision};
const options = {explicitBuckets:{bounds:[0,10,20,50,100]}};
function row(counts,{tag='200',start='2026-12-28T23:30:00Z',end='2026-12-28T23:31:00Z',buckets=options,count=counts.reduce((a,b)=>a+b,0),changes={}}={}){
  return {metric:{type:metric,labels:{response_code:tag,private:'fixture-no-export'}},resource:{type:'cloud_run_revision',labels},metricKind:'DELTA',valueType:'DISTRIBUTION',points:[{interval:{startTime:start,endTime:end},value:{distributionValue:{count:String(count),bucketCounts:counts.map(String),bucketOptions:buckets,exemplars:[{private:'fixture-no-export'}]}}}],...changes};
}
function runner(...pages){
  const requests=[];
  const check=async(url,pick,opts)=>{
    const index=requests.length;requests.push({url,opts});
    assert.ok(index<pages.length,'no unexpected page');
    const page=pages[index];
    if(page?.failure)return page.failure;
    return {status:'pass',httpStatus:200,...pick(page)};
  };
  return {requests,run:params=>checkCloudRunLatency({...scope,...params,check})};
}

test('exact fixed revision/window and merge count-weighted histogram across pages/shards, trailing zero counts',async()=>{
  const f=runner({unit:'ms',timeSeries:[row([0,5,0,0,0])],nextPageToken:'fixture+/=token'}, {unit:'ms',timeSeries:[row([0,0,0,90,5],{tag:'500'}),row([0,0,5],{start:'2026-12-28T23:31:00Z',end:'2026-12-28T23:32:00Z'})]});
  const result=await f.run();
  assert.equal(result.status,'pass');assert.equal(result.sampleCount,105);assert.equal(result.pointCount,3);
  assert.equal(result.p50.lowerMs,20);assert.equal(result.p50.upperMsExclusive,50);assert.equal(result.p95.lowerMs,20);assert.equal(result.p95.upperMsExclusive,50);
  assert.equal(result.p50.approxMs,20+30*(53-10-.5)/90);
  assert.equal(result.p95.approxMs,20+30*(100-10-.5)/90);
  assert.equal(result.windowStart,'2026-12-28T23:28:00.000Z');assert.equal(result.windowEnd,'2026-12-28T23:58:00.000Z');
  assert.equal(result.coverage,'all-returned-pages-not-per-minute-coverage');assert.doesNotMatch(JSON.stringify(result),/fixture-no-export|fixture\+\/|response_code/u);
  assert.equal(f.requests.length,2);
  for(const [index,{url,opts}] of f.requests.entries()){
    const parsed=new URL(url);assert.equal(parsed.origin,'https://monitoring.googleapis.com');assert.equal(parsed.pathname,'/v3/projects/fixture-project/timeSeries');
    assert.equal(parsed.searchParams.get('filter'),`metric.type = "${metric}" AND resource.type = "cloud_run_revision" AND resource.labels.project_id = "fixture-project" AND resource.labels.service_name = "fixture-service" AND resource.labels.location = "europe-west1" AND resource.labels.revision_name = "fixture-service-00001-abc"`);
    assert.equal(parsed.searchParams.get('view'),'FULL');assert.equal(parsed.searchParams.get('pageSize'),'250');assert.equal(parsed.searchParams.get('interval.startTime'),result.windowStart);assert.equal(parsed.searchParams.get('interval.endTime'),result.windowEnd);
    assert.equal(parsed.searchParams.get('pageToken'),index?'fixture+/=token':null);assert.ok(opts.timeoutMs>0&&opts.timeoutMs<=8000);
  }
});

test('linear/exponential and underflow finite latency estimates, no open overflow false values',async()=>{
  for(const [buckets,expected] of [[{linearBuckets:{numFiniteBuckets:2,offset:10,width:10}},[0,10]],[{exponentialBuckets:{numFiniteBuckets:2,scale:10,growthFactor:2}},[0,10]]]){
    const result=await runner({timeSeries:[row([100],{buckets})]}).run();
    assert.equal(result.status,'pass');assert.deepEqual([result.p95.lowerMs,result.p95.upperMsExclusive],expected);
  }
  const result=await runner({timeSeries:[row([0,0,0,0,0,100])]}).run();
  assert.equal(result.errorCode,'LATENCY_PERCENTILE_UNBOUNDED');assert.equal(result.sampleCount,100);assert.equal(result.p95,undefined);
});

test('bad or missing runtime scope yields no read',async()=>{
  for(const revision of [null,'different-service-1','fixture-service-"injection']){
    const f=runner();const result=await f.run({revision});assert.equal(result.errorCode,'LATENCY_SCOPE_UNVERIFIED');assert.equal(f.requests.length,0);
  }
});

test('missing, zero, incomplete, duplicate, malformed and incompatible data never fabricate a percentile',async()=>{
  const cases=[
    ['LATENCY_NO_SAMPLE',[{}]],
    ['LATENCY_NO_SAMPLE',[{timeSeries:[row([0])]}]],
    ['LATENCY_RESPONSE_INCOMPLETE',[{unit:'s',timeSeries:[row([0,1])]}]],
    ['LATENCY_RESPONSE_INCOMPLETE',[{executionErrors:[{}],timeSeries:[row([0,1])]}]],
    ['LATENCY_HISTOGRAM_INCOMPATIBLE',[{timeSeries:[row([0,1],{count:2})]}]],
    ['LATENCY_HISTOGRAM_INCOMPATIBLE',[{timeSeries:[row([1])]}]], // populated <=0 underflow
    ['LATENCY_HISTOGRAM_INCOMPATIBLE',[{timeSeries:[row([0,1]),row([0,1],{tag:'500',buckets:{explicitBuckets:{bounds:[0,11,20,50,100]}}})]}]],
    ['LATENCY_INTERVAL_INVALID',[{timeSeries:[row([0,1])],nextPageToken:'one'},{timeSeries:[row([0,1])]}]],
    ['LATENCY_INTERVAL_INVALID',[{timeSeries:[row([0,1],{start:'2026-12-28T23:27:00Z'})]}]],
    ['LATENCY_SCOPE_MISMATCH',[{timeSeries:[row([0,1],{changes:{metricKind:'CUMULATIVE'}})]}]],
    ['LATENCY_SCOPE_MISMATCH',[{timeSeries:[row([0,1],{changes:{resource:{type:'cloud_run_revision',labels:{...labels,revision_name:'other'}}}})]}]],
    ['LATENCY_PAGE_REPEATED',[{timeSeries:[row([0,1])],nextPageToken:'repeat'},{timeSeries:[],nextPageToken:'repeat'}]],
    ['LATENCY_PAGE_LIMIT',Array.from({length:4},(_,i)=>({timeSeries:[],nextPageToken:`page-${i}`}))],
    ['GOOGLE_CLOUD_PERMISSION_DENIED',[{failure:{status:'fail',httpStatus:403,errorCode:'GOOGLE_CLOUD_PERMISSION_DENIED'}}]],
    ['GOOGLE_CLOUD_API_FAILED',[{timeSeries:[row([0,1])],nextPageToken:'one'},{failure:{status:'fail',httpStatus:429,errorCode:'GOOGLE_CLOUD_API_FAILED'}}]],
  ];
  for(const [code,pages] of cases){const result=await runner(...pages).run();assert.equal(result.status,'unavailable',code);assert.equal(result.errorCode,code);assert.equal(result.p50,undefined);assert.equal(result.p95,undefined);assert.equal(result.sampleCount,undefined);}
});

test('impossible normalized dates are rejected, but valid UTC fraction normalization is accepted',async()=>{
  const impossible=await runner({timeSeries:[row([0,5],{start:'2026-02-30T23:30:00Z',end:'2026-03-02T23:31:00Z'})]}).run({checkedAt:'2026-03-03T00:00:35.000Z'});
  assert.equal(impossible.errorCode,'LATENCY_INTERVAL_INVALID');assert.equal(impossible.p50,undefined);
  const malformed=runner();assert.equal((await malformed.run({checkedAt:'2026-02-30T23:59:00Z'})).errorCode,'LATENCY_SCOPE_UNVERIFIED');assert.equal(malformed.requests.length,0);
  const valid=await runner({timeSeries:[row([0,5],{start:'2028-02-29T23:30:00.000000000Z',end:'2028-02-29T23:31:00.0Z'})]}).run({checkedAt:'2028-03-01T00:00:35.000Z'});
  assert.equal(valid.status,'pass');assert.equal(valid.observedStart,'2028-02-29T23:30:00.000Z');assert.equal(valid.sampleCount,5);
});

test('unrepresentable estimate at adjacent float exclusive upper boundary is unavailable',async()=>{
  const result=await runner({timeSeries:[row([0,100],{buckets:{explicitBuckets:{bounds:[1,1+Number.EPSILON]}}})]}).run();
  assert.equal(result.errorCode,'LATENCY_PERCENTILE_UNBOUNDED');assert.equal(result.sampleCount,100);assert.equal(result.p50,undefined);assert.equal(result.p95,undefined);
});

test('expired shared owner-read deadline prevents even the first metric page',async()=>{
  const f=runner();const result=await f.run({readDeadline:performance.now()-1});
  assert.equal(result.errorCode,'LATENCY_READ_TIMEOUT');assert.equal(f.requests.length,0);
});
