import assert from "node:assert/strict";
import test from "node:test";

import {
  formatProjectDiagnostics,
  getProjectDiagnostics,
} from "../src/services/projectDiagnosticsService.js";

function response(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
  };
}

const inspectHealthyStorage = async () => ({
  checks: { firestore: { status: "healthy", readOnlyCheck: true } },
});

test("project diagnostics checks public runtime, MCP, Cloud Run and trigger without secrets", async () => {
  const requests = [];
  const fetchImpl = async (url, options = {}) => {
    requests.push({ url, options });
    if (url.endsWith("/health")) {
      return response({ status: "ok", commit: "commit-1" });
    }
    if (url.endsWith("/health/ready")) {
      return response({
        status: "ready",
        commit: "commit-1",
        reachable: true,
        responding: true,
        tools: 48,
      });
    }
    if (url.endsWith("/mcp")) {
      return response({
        result: {
          tools: [
            { name: "get_google_cloud_project_diagnostics" },
            { name: "confirm_google_cloud_action" },
          ],
        },
      });
    }
    if (new URL(url).hostname === "run.googleapis.com") {
      return response({
        name: "projects/project-1/locations/europe-west1/services/synchron-backend-google",
        latestReadyRevision:
          "projects/project-1/locations/europe-west1/services/synchron-backend-google/revisions/synchron-backend-google-00055-85g",
        latestCreatedRevision:
          "projects/project-1/locations/europe-west1/services/synchron-backend-google/revisions/synchron-backend-google-00056-abc",
        template: {
          containers: [
            {
              image: "image@sha256:redacted",
              env: [
                {
                  valueSource: {
                    secretKeyRef: {
                      secret: "projects/123456789/secrets/private-name",
                      version: "latest",
                    },
                  },
                },
              ],
            },
          ],
        },
        annotations: { "synchron-x/app-commit-sha": "commit-1" },
      });
    }
    if (url.includes("cloudbuild.googleapis.com")) {
      if (url.includes("/builds?")) {
        return response({
          builds: [
            {
              id: "build-older",
              status: "FAILURE",
              createTime: "2026-08-22T23:00:00.000Z",
              substitutions: { COMMIT_SHA: "old-commit" },
            },
            {
              id: "build-newer",
              status: "SUCCESS",
              createTime: "2026-08-23T00:00:00.000Z",
              substitutions: { COMMIT_SHA: "commit-1" },
            },
          ],
        });
      }
      return response({
        name: "projects/project-1/locations/global/triggers/trigger-1",
        github: { push: { branch: "^main$" } },
        serviceAccount: "novarium-admin@project-1.iam.gserviceaccount.com",
      });
    }
    if (url.includes("cloudresourcemanager.googleapis.com")) {
      return response({ name: "projects/123456789", state: "ACTIVE" });
    }
    if (url.includes("monitoring.googleapis.com")) {
      const query = new URL(url).searchParams;
      assert.match(query.get("filter"), /run.googleapis.com\/request_count/u);
      assert.match(query.get("filter"), /synchron-backend-google/u);
      assert.equal(query.get("interval.startTime"), "2026-08-22T23:30:00.000Z");
      assert.equal(query.get("view"), "HEADERS");
      return response({ timeSeries: [{ private: "unreported-raw-metric" }] });
    }
    if (url.includes("logging.googleapis.com")) {
      assert.equal(options.method, "POST");
      const body = JSON.parse(options.body);
      assert.deepEqual(body.resourceNames, ["projects/project-1"]);
      assert.equal(body.pageSize, 1);
      assert.match(body.filter, /severity >= ERROR/u);
      return response({ entries: [{ textPayload: "unreported-raw-log" }] });
    }
    if (url.includes("secretmanager.googleapis.com")) {
      assert.equal(options.method, "GET");
      assert.equal(
        url,
        "https://secretmanager.googleapis.com/v1/projects/project-1/secrets/private-name/versions/latest",
      );
      return response({
        state: "ENABLED",
        payload: { data: "unreported-raw-secret" },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const report = await getProjectDiagnostics({
    env: {
      GOOGLE_CLOUD_PROJECT: "project-1",
      CLOUD_RUN_SERVICE: "synchron-backend-google",
      GOOGLE_CLOUD_REGION: "europe-west1",
      CLOUD_BUILD_TRIGGER_ID: "trigger-1",
      APP_COMMIT_SHA: "commit-1",
      PUBLIC_ORIGIN: "https://cloudaicore.com",
    },
    fetchImpl,
    accessTokenProvider: async () => "secret-token-must-not-appear",
    inspectStorage: inspectHealthyStorage,
    now: () => "2026-08-23T00:00:00.000Z",
  });

  assert.equal(report.status, "pass");
  assert.equal(report.commit.matchesExpected, true);
  assert.equal(
    report.checks.cloudRun.latestReadyRevision,
    "synchron-backend-google-00055-85g",
  );
  assert.equal(
    report.checks.cloudRun.latestCreatedRevision,
    "synchron-backend-google-00056-abc",
  );
  assert.equal(report.checks.cloudRun.service, "synchron-backend-google");
  assert.equal(report.checks.cloudRun.image, "image@sha256:redacted");
  assert.equal(report.checks.cloudRun.appCommit, "commit-1");
  assert.equal(report.checks.cloudBuildTrigger.branch, "^main$");
  assert.equal(report.checks.cloudBuildLatest.build.id, "build-newer");
  assert.equal(report.checks.cloudBuildLatest.build.status, "SUCCESS");
  assert.equal(report.checks.firestore.status, "pass");
  assert.equal(report.checks.cloudProject.status, "pass");
  assert.equal(report.checks.monitoring.samplePresent, true);
  assert.equal(report.checks.logging.recentErrorFound, true);
  assert.equal(report.checks.secretManager.enabledVersions, 1);
  assert.equal(
    requests.find(({ url }) => new URL(url).hostname === "run.googleapis.com")
      ?.url,
    "https://run.googleapis.com/v2/projects/project-1/locations/europe-west1/services/synchron-backend-google",
  );
  const cloudBuildListUrl = requests.find(({ url }) =>
    url.includes("/builds?"),
  )?.url;
  assert.equal(
    cloudBuildListUrl,
    "https://cloudbuild.googleapis.com/v1/projects/project-1/builds?pageSize=10",
  );
  assert.equal(cloudBuildListUrl.includes("orderBy"), false);
  assert.equal(report.safety.secretsDisplayed, false);
  assert.equal(
    formatProjectDiagnostics(report).includes("secret-token"),
    false,
  );
  assert.equal(JSON.stringify(report).includes("secret-token"), false);
  assert.doesNotMatch(JSON.stringify(report), /unreported-raw|private-name/u);
});

test("project diagnostics is partial and safe when Cloud identity is unavailable", async () => {
  const fetchImpl = async (url) => {
    if (url.endsWith("/health"))
      return response({ status: "ok", commit: "commit-1" });
    if (url.endsWith("/health/ready"))
      return response({ status: "ready", commit: "commit-1" });
    if (url.endsWith("/mcp"))
      return response({ result: { tools: [{ name: "safe_tool" }] } });
    throw new Error("Cloud API should not be called when token is unavailable");
  };
  const report = await getProjectDiagnostics({
    env: { GOOGLE_CLOUD_PROJECT: "project-1" },
    fetchImpl,
    inspectStorage: inspectHealthyStorage,
    accessTokenProvider: async () => {
      const error = new Error("no identity");
      error.code = "GOOGLE_CLOUD_TOKEN_UNAVAILABLE";
      throw error;
    },
  });
  assert.equal(report.status, "partial");
  assert.equal(report.checks.cloudRun.status, "unavailable");
  assert.equal(
    report.checks.cloudBuildTrigger.errorCode,
    "GOOGLE_CLOUD_TOKEN_UNAVAILABLE",
  );
  assert.equal(report.safety.arbitraryCommands, false);
});

test("diagnostics reports disabled APIs, missing access, and blocked secret references safely", async () => {
  const fetchedSecrets = [];
  const report = await getProjectDiagnostics({
    env: { GOOGLE_CLOUD_PROJECT: "project-1" },
    accessTokenProvider: async () => "test-token",
    inspectStorage: async () => ({
      checks: { firestore: { status: "unavailable" } },
    }),
    fetchImpl: async (url) => {
      if (url.endsWith("/mcp"))
        return response({ result: { tools: [{ name: "safe_tool" }] } });
      if (url.startsWith("https://cloudaicore.com/"))
        return response({ status: "ok" });
      if (url.startsWith("https://monitoring.googleapis.com/")) {
        return response(
          { error: { details: [{ reason: "SERVICE_DISABLED" }] } },
          403,
        );
      }
      if (url.startsWith("https://logging.googleapis.com/")) {
        return response({ error: { message: "unreported-iam-error" } }, 403);
      }
      if (url.startsWith("https://run.googleapis.com/")) {
        return response({
          template: {
            containers: [
              {
                env: [
                  {
                    valueSource: {
                      secretKeyRef: {
                        secret: "projects/other-project/secrets/external",
                        version: "latest",
                      },
                    },
                  },
                  {
                    valueSource: {
                      secretKeyRef: { secret: "local", version: "1" },
                    },
                  },
                ],
              },
            ],
          },
        });
      }
      if (url.startsWith("https://secretmanager.googleapis.com/")) {
        fetchedSecrets.push(url);
        return response({ state: "DISABLED" });
      }
      return response({});
    },
  });

  assert.equal(report.status, "partial");
  assert.equal(report.checks.firestore.status, "fail");
  assert.equal(report.checks.monitoring.errorCode, "GOOGLE_CLOUD_API_DISABLED");
  assert.equal(
    report.checks.logging.errorCode,
    "GOOGLE_CLOUD_PERMISSION_DENIED",
  );
  assert.equal(report.checks.secretManager.failedVersions, 1);
  assert.equal(report.checks.secretManager.unverifiedVersions, 1);
  assert.deepEqual(fetchedSecrets, [
    "https://secretmanager.googleapis.com/v1/projects/project-1/secrets/local/versions/1",
  ]);
  assert.doesNotMatch(JSON.stringify(report), /unreported-iam-error/u);
});

test('existing diagnostics adds fixed runtime latency projection without changing request count or exposing raw metrics',async()=>{
  const calls=[];
  const revision='synchron-backend-google-00055-85g';
  const env={GOOGLE_CLOUD_PROJECT:'fixture-project',K_SERVICE:'synchron-backend-google',K_REVISION:revision,GOOGLE_CLOUD_REGION:'europe-west1'};
  const report=await getProjectDiagnostics({env,accessTokenProvider:async()=> 'fixture-token',inspectStorage:inspectHealthyStorage,now:()=> '2026-08-23T00:00:00.000Z',fetchImpl:async(url,opts={})=>{
    const parsed=new URL(url);
    if(parsed.hostname==='monitoring.googleapis.com'){
      calls.push({url:parsed,opts});
      if(parsed.searchParams.get('view')==='HEADERS') return response({timeSeries:[{}]});
      return response({unit:'ms',timeSeries:[{metric:{type:'run.googleapis.com/request_latencies',labels:{private:'fixture-private-label'}},resource:{type:'cloud_run_revision',labels:{project_id:'fixture-project',service_name:env.K_SERVICE,location:env.GOOGLE_CLOUD_REGION,revision_name:revision}},metricKind:'DELTA',valueType:'DISTRIBUTION',points:[{interval:{startTime:'2026-08-22T23:30:00Z',endTime:'2026-08-22T23:31:00Z'},value:{distributionValue:{count:'10',bucketOptions:{explicitBuckets:{bounds:[0,100,200]}},bucketCounts:['0','5','5']}}}]}]});
    }
    if(parsed.pathname==='/health'||parsed.pathname==='/health/ready')return response({status:'ok'});
    if(parsed.pathname==='/mcp')return response({result:{tools:[{name:'safe_tool'}]}});
    if(parsed.hostname==='run.googleapis.com')return response({name:env.K_SERVICE,latestReadyRevision:revision});
    if(parsed.hostname==='cloudbuild.googleapis.com')return response({});
    if(parsed.hostname==='cloudresourcemanager.googleapis.com')return response({state:'ACTIVE'});
    if(parsed.hostname==='logging.googleapis.com')return response({});
    throw Error('unexpected fixture URL');
  }});
  assert.equal(calls.length,2);assert.equal(calls[0].url.searchParams.get('view'),'HEADERS');
  assert.equal(calls[1].opts.method,'GET');assert.equal(calls[1].opts.redirect,'error');assert.equal(calls[1].opts.headers.Authorization,'Bearer fixture-token');
  assert.equal(report.checks.monitoring.samplePresent,true);assert.equal(report.checks.monitoring.status,'pass');
  assert.equal(report.checks.monitoring.latency.status,'pass');assert.equal(report.checks.monitoring.latency.sampleCount,10);
  assert.match(formatProjectDiagnostics(report),/n=10: p50≈90\.0 ms.*p95≈190\.0 ms/u);
  assert.doesNotMatch(JSON.stringify(report),/fixture-private-label|fixture-token/u);
});

test('formatted decimal rounding never displays an exclusive bucket boundary',()=>{
  const report={status:'pass',checks:{monitoring:{status:'pass',latency:{status:'pass',revision:'fixture-revision',windowStart:'start',windowEnd:'end',sampleCount:10,pointCount:1,observedStart:'start',observedEnd:'end',p50:{approxMs:1.04,lowerMs:1.03,upperMsExclusive:1.05},p95:{approxMs:1.049,lowerMs:1.03,upperMsExclusive:1.05}}}}};
  const text=formatProjectDiagnostics(report);
  assert.match(text,/p50≈1\.04 ms \[1\.03, 1\.05\)/u);
  assert.match(text,/p95≈1\.049 ms \[1\.03, 1\.05\)/u);
});

test('existing diagnostics projects regional inventory without raw service/job templates, keeps canonical check',async()=>{
  const requests=[];const service='synchron-backend-google';const env={GOOGLE_CLOUD_PROJECT:'fixture-project',CLOUD_RUN_SERVICE:service,GOOGLE_CLOUD_REGION:'europe-west1'};
  const report=await getProjectDiagnostics({env,accessTokenProvider:async()=> 'fixture-token',inspectStorage:inspectHealthyStorage,now:()=> '2026-08-23T00:00:00.000Z',fetchImpl:async(url,opts={})=>{
    const parsed=new URL(url);requests.push({parsed,opts});
    if(parsed.hostname==='run.googleapis.com'){
      if(parsed.pathname.endsWith('/services'))return response({services:[{name:`projects/123456789/locations/europe-west1/services/${service}`,terminalCondition:{state:'CONDITION_SUCCEEDED'},generation:'1',observedGeneration:'1',trafficStatuses:[{revision:`${service}-1`,percent:100}],template:{private:'fixture-private-env'}}]});
      if(parsed.pathname.endsWith('/jobs'))return response({jobs:[{name:'projects/fixture-project/locations/europe-west1/jobs/fixture-job',terminalCondition:{state:'CONDITION_FAILED'},template:{private:'fixture-private-secret'}}]});
      return response({name:service,terminalCondition:{state:'CONDITION_SUCCEEDED'}});
    }
    if(parsed.pathname==='/health'||parsed.pathname==='/health/ready')return response({status:'ok'});
    if(parsed.pathname==='/mcp')return response({result:{tools:[{name:'safe_tool'}]}});
    if(parsed.hostname==='cloudbuild.googleapis.com'||parsed.hostname==='logging.googleapis.com'||parsed.hostname==='monitoring.googleapis.com')return response({});
    if(parsed.hostname==='cloudresourcemanager.googleapis.com')return response({name:'projects/123456789',projectId:'fixture-project',state:'ACTIVE'});
    throw Error('unexpected fixture URL');
  }});
  const inventory=report.checks.cloudRun.inventory;assert.equal(report.checks.cloudRun.status,'pass');assert.equal(inventory.status,'pass');assert.equal(inventory.services.count,1);assert.equal(inventory.jobs.count,1);
  assert.match(formatProjectDiagnostics(report),/fixture-job \(job\): CONDITION_FAILED/u);assert.match(formatProjectDiagnostics(report),/synchron-backend-google \(service; configured canonical\)/u);
  assert.doesNotMatch(JSON.stringify(report),/fixture-private|fixture-token/u);
  const lists=requests.filter(x=>x.parsed.hostname==='run.googleapis.com'&&x.parsed.searchParams.has('fields'));assert.equal(lists.length,2);
  for(const {opts} of lists){assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');assert.equal(opts.headers.Authorization,'Bearer fixture-token');}
});

test('same owner diagnostic starts inventory during latency read and refuses mismatched numeric alias independently', async()=>{
  const service='synchron-backend-google', revision=`${service}-0001-a`;
  const env={GOOGLE_CLOUD_PROJECT:'fixture-project',K_SERVICE:service,K_REVISION:revision,GOOGLE_CLOUD_REGION:'europe-west1'};
  for(const echoedId of ['fixture-project','other-project',undefined]){
    let releaseLatency, latencyStarted=false, overlap=false, inventoryCalls=0;
    const latch=new Promise(resolve=>{releaseLatency=resolve});
    const report=await getProjectDiagnostics({env,timeoutMs:1000,accessTokenProvider:async()=> 'fixture-token',inspectStorage:inspectHealthyStorage,now:()=> '2026-08-23T00:00:00.000Z',fetchImpl:async(url)=>{
      const parsed=new URL(url);
      if(parsed.hostname==='monitoring.googleapis.com'){
        if(parsed.searchParams.get('view')==='HEADERS')return response({timeSeries:[{}]});
        latencyStarted=true;
        await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>reject(new Error('inventory not started concurrently')),500);
          latch.then(()=>{clearTimeout(timer);resolve()});
        });
        return response({unit:'ms',timeSeries:[{metric:{type:'run.googleapis.com/request_latencies'},resource:{type:'cloud_run_revision',labels:{project_id:'fixture-project',service_name:service,location:'europe-west1',revision_name:revision}},metricKind:'DELTA',valueType:'DISTRIBUTION',points:[{interval:{startTime:'2026-08-22T23:30:00Z',endTime:'2026-08-22T23:31:00Z'},value:{distributionValue:{count:'10',bucketOptions:{explicitBuckets:{bounds:[0,100,200]}},bucketCounts:['0','5','5']}}}]}]});
      }
      if(parsed.hostname==='run.googleapis.com'){
        if(parsed.pathname.endsWith('/services')){inventoryCalls++;overlap=latencyStarted;releaseLatency();return response({services:[{name:`projects/123456789/locations/europe-west1/services/${service}`}]});}
        if(parsed.pathname.endsWith('/jobs')){inventoryCalls++;return response({});}
        return response({name:service,latestReadyRevision:revision});
      }
      if(parsed.pathname==='/health'||parsed.pathname==='/health/ready')return response({status:'ok'});
      if(parsed.pathname==='/mcp')return response({result:{tools:[{name:'safe_tool'}]}});
      if(parsed.hostname==='cloudbuild.googleapis.com'||parsed.hostname==='logging.googleapis.com')return response({});
      if(parsed.hostname==='cloudresourcemanager.googleapis.com')return response({name:'projects/123456789',projectId:echoedId,state:'ACTIVE'});
      throw Error('unexpected fixture URL');
    }});
    assert.equal(inventoryCalls,2);assert.equal(overlap,true);assert.equal(report.checks.monitoring.latency.status,'pass');assert.equal(report.checks.cloudProject.status,'pass');
    const inv=report.checks.cloudRun.inventory;
    assert.equal(inv.services.status,echoedId==='fixture-project'?'pass':'unavailable');
    if(echoedId!=='fixture-project'){assert.equal(inv.services.resources,undefined);assert.equal(inv.services.errorCode,'CLOUD_RUN_INVENTORY_SCOPE_OR_DUPLICATE');}
    assert.equal(inv.jobs.status,'pass');assert.equal(inv.jobs.count,0);
  }
});

test('owner diagnostic reads chat HTTP aggregate concurrently and keeps existing error/monitoring checks separate',async()=>{
  const service='synchron-backend-google',revision=`${service}-0001-a`;
  const env={GOOGLE_CLOUD_PROJECT:'fixture-project',K_SERVICE:service,K_REVISION:revision,GOOGLE_CLOUD_REGION:'europe-west1'};
  const calls=[];let releaseMonitor;const chatStarted=new Promise(resolve=>{releaseMonitor=resolve});
  const report=await getProjectDiagnostics({env,timeoutMs:1000,accessTokenProvider:async()=> 'fixture-token',inspectStorage:inspectHealthyStorage,now:()=> '2026-08-23T00:00:00.000Z',fetchImpl:async(url,opts={})=>{
    const parsed=new URL(url);
    if(parsed.hostname==='logging.googleapis.com'){
      const body=JSON.parse(opts.body);calls.push({parsed,opts,body});
      if(!parsed.searchParams.has('fields'))return response({entries:[{}]});
      releaseMonitor();
      return response({entries:[{logName:'projects/fixture-project/logs/run.googleapis.com%2Frequests',resource:{type:'cloud_run_revision',labels:{project_id:'fixture-project',service_name:service,location:'europe-west1',revision_name:revision}},timestamp:'2026-08-22T23:30:01.123456789Z',insertId:'fixture-private-id',httpRequest:{requestMethod:'POST',requestUrl:'https://cloudaicore.com/chat/chat?fixture-private-query',status:200,latency:'1.234s',remoteIp:'fixture-private-ip'},textPayload:'fixture-private-text'}]});
    }
    if(parsed.hostname==='monitoring.googleapis.com'){
      if(parsed.searchParams.get('view')==='HEADERS')return response({timeSeries:[{}]});
      await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('chat not concurrent')),500);chatStarted.then(()=>{clearTimeout(timer);resolve()});});
      return response({unit:'ms',timeSeries:[{metric:{type:'run.googleapis.com/request_latencies'},resource:{type:'cloud_run_revision',labels:{project_id:'fixture-project',service_name:service,location:'europe-west1',revision_name:revision}},metricKind:'DELTA',valueType:'DISTRIBUTION',points:[{interval:{startTime:'2026-08-22T23:30:00Z',endTime:'2026-08-22T23:31:00Z'},value:{distributionValue:{count:'10',bucketOptions:{explicitBuckets:{bounds:[0,100,200]}},bucketCounts:['0','5','5']}}}]}]});
    }
    if(parsed.hostname==='run.googleapis.com')return response(parsed.pathname.endsWith('/services')||parsed.pathname.endsWith('/jobs')?{}:{name:service,latestReadyRevision:revision});
    if(parsed.pathname==='/health'||parsed.pathname==='/health/ready')return response({status:'ok'});
    if(parsed.pathname==='/mcp')return response({result:{tools:[{name:'safe_tool'}]}});
    if(parsed.hostname==='cloudbuild.googleapis.com')return response({});
    if(parsed.hostname==='cloudresourcemanager.googleapis.com')return response({name:'projects/123456789',projectId:'fixture-project',state:'ACTIVE'});
    throw Error('unexpected fixture URL');
  }});
  assert.equal(calls.length,2);const chat=calls.find(x=>x.parsed.searchParams.has('fields'));assert.equal(chat.opts.method,'POST');assert.equal(chat.opts.redirect,'error');assert.equal(chat.opts.headers.Authorization,'Bearer fixture-token');
  assert.equal(report.checks.logging.recentErrorFound,true);assert.equal(report.checks.monitoring.latency.status,'pass');assert.equal(report.checks.cloudRun.inventory.status,'pass');
  assert.equal(report.checks.logging.chatLatency.status,'pass');assert.equal(report.checks.logging.chatLatency.http2xx.p95Ms,1234);assert.match(formatProjectDiagnostics(report),/HTTP 2xx n=1, p50=1234 ms, p95=1234 ms/u);
  assert.doesNotMatch(JSON.stringify(report),/fixture-private|fixture-token/u);assert.doesNotMatch(formatProjectDiagnostics(report),/fixture-private|fixture-token/u);
});

test('chat HTTP formatter marks a small 2xx subset even when overall sample is adequate',()=>{
  const report={status:'pass',checks:{logging:{status:'pass',chatLatency:{status:'pass',revision:'fixture-revision',windowStart:'start',windowEnd:'end',allHttp:{sampleCount:100,p50Ms:1,p95Ms:10,sampleAdequacy:'at-least-100-returned'},http2xx:{sampleCount:1,p50Ms:1234,p95Ms:1234,sampleAdequacy:'small-sample'},observedStartMinute:'start',observedEndMinute:'end'}}}};
  assert.match(formatProjectDiagnostics(report),/HTTP 2xx n=1, p50=1234 ms, p95=1234 ms \(малка извадка 2xx\)/u);
  report.checks.logging.chatLatency.http2xx={sampleCount:0};
  const noSuccess=formatProjectDiagnostics(report);
  assert.match(noSuccess,/HTTP 2xx n=0;/u);assert.doesNotMatch(noSuccess,/малка извадка 2xx|HTTP 2xx n=0, p50/u);
});
