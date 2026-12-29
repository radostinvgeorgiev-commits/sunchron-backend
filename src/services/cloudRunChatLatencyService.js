// Read-only bounded aggregate of existing Cloud Run HTTP request logs.
// This is HTTP completion latency, not time-to-first-text or model success.
const WINDOW_MINUTES = 30;
const LAG_MS = 120_000;
const MAX_READ_MS = 8_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 4;
const ROUTE_PATTERN = '^https://(novariumai[.]com|cloudaicore[.]com)/chat/chat([?][^#]*)?$';
const ROUTE = new RegExp(ROUTE_PATTERN, 'u');
const FIELDS = 'entries(logName,resource(type,labels),timestamp,insertId,httpRequest(requestMethod,requestUrl,status,latency)),nextPageToken';
function segment(value) { return typeof value === 'string' && /^[a-z][a-z0-9-]{0,119}$/u.test(value); }
function object(value) { return value && typeof value === 'object' && !Array.isArray(value); }
function timestamp(value) {
  const match=typeof value==='string' && /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/u.exec(value);
  if(!match||match[0]!==value)return null;
  const fraction=(match[2]||'').padEnd(9,'0');
  const normalized=`${match[1]}.${fraction.slice(0,3)}Z`;
  const ms=Date.parse(normalized);
  if(!Number.isFinite(ms)||new Date(ms).toISOString()!==normalized)return null;
  return {ms,canonical:`${match[1]}.${fraction}Z`};
}
function latencyNanos(value) {
  const match=typeof value==='string' && /^(0|[1-9]\d{0,4})(?:\.(\d{1,9}))?s$/u.exec(value);
  if(!match||match[0]!==value)return null;
  const seconds=Number(match[1]);
  if(seconds>86400)return null;
  const nanos=seconds*1e9+Number((match[2]||'').padEnd(9,'0'));
  return Number.isSafeInteger(nanos)&&nanos<=86400e9?nanos:null;
}
function exactRoute(value) {
  // Match raw URL, rather than URL normalization accepting dot segments,
  // credentials, port aliases or encoded paths. Query bytes never leave here.
  return typeof value==='string' && value.length<=8192 && !/[\u0000-\u0020\u007f]/u.test(value) && ROUTE.test(value);
}
function summarize(samples) {
  if(!samples.length)return {sampleCount:0};
  const sorted=[...samples].sort((a,b)=>a-b);
  const rank=p=>sorted[Math.ceil(sorted.length*p)-1]/1e6;
  return {sampleCount:sorted.length,p50Ms:rank(.50),p95Ms:rank(.95),sampleAdequacy:sorted.length<100?'small-sample':'at-least-100-returned'};
}
export async function checkCloudRunChatLatency({check,projectId,service,region,revision,checkedAt,timeoutMs=MAX_READ_MS,readDeadline}) {
  const at=timestamp(checkedAt);
  const end=at?Math.floor((at.ms-LAG_MS)/60000)*60000:NaN;
  const start=end-WINDOW_MINUTES*60000;
  const scope={unit:'ms',route:'POST /chat/chat',scope:'canonical-sites-current-revision-http-requests',windowMinutes:WINDOW_MINUTES,...(Number.isFinite(end)?{windowStart:new Date(start).toISOString(),windowEnd:new Date(end).toISOString()}:{})};
  const unavailable=errorCode=>({...scope,status:'unavailable',errorCode});
  if(![projectId,service,region,revision].every(segment)||!revision.startsWith(`${service}-`)||!Number.isFinite(end))return unavailable('CHAT_HTTP_SCOPE_UNVERIFIED');
  scope.revision=revision;
  const logName=`projects/${projectId}/logs/run.googleapis.com%2Frequests`;
  const labels={project_id:projectId,service_name:service,location:region,revision_name:revision};
  const filter=[`logName = ${JSON.stringify(logName)}`,'resource.type = "cloud_run_revision"',...Object.entries(labels).map(([k,v])=>`resource.labels.${k} = ${JSON.stringify(v)}`),'httpRequest.requestMethod = "POST"',`httpRequest.requestUrl =~ ${JSON.stringify(ROUTE_PATTERN)}`,`timestamp >= ${JSON.stringify(scope.windowStart)}`,`timestamp < ${JSON.stringify(scope.windowEnd)}`].join(' AND ');
  const deadline=Math.min(Number.isFinite(readDeadline)?readDeadline:Infinity,performance.now()+Math.min(MAX_READ_MS,Number.isFinite(timeoutMs)&&timeoutMs>0?timeoutMs:MAX_READ_MS));
  const url=`https://logging.googleapis.com/v2/entries:list?${new URLSearchParams({fields:FIELDS})}`;
  const all=[], ok=[]; const seen=new Set(), tokens=new Set();
  let earliest=null,latest=null,pageToken;
  for(let page=0;page<MAX_PAGES;page++){
    const remaining=Math.floor(deadline-performance.now());
    if(remaining<=0)return unavailable('CHAT_HTTP_READ_TIMEOUT');
    let nextToken='';
    const result=await check(url,payload=>{
      if(!object(payload)||Object.keys(payload).some(key=>!['entries','nextPageToken'].includes(key)))return {status:'unavailable',errorCode:'CHAT_HTTP_RESPONSE_INVALID'};
      const entries=payload.entries===undefined?[]:payload.entries;
      if(!Array.isArray(entries)||entries.length>PAGE_SIZE)return {status:'unavailable',errorCode:'CHAT_HTTP_RESPONSE_INVALID'};
      for(const row of entries){
        const http=row?.httpRequest, ts=timestamp(row?.timestamp);
        if(row?.logName!==logName||row?.resource?.type!=='cloud_run_revision'||Object.entries(labels).some(([k,v])=>row.resource.labels?.[k]!==v)||http?.requestMethod!=='POST'||!exactRoute(http.requestUrl))return {status:'unavailable',errorCode:'CHAT_HTTP_SCOPE_MISMATCH'};
        if(!ts||ts.ms<start||ts.ms>=end||typeof row.insertId!=='string'||row.insertId.length<1||row.insertId.length>256||!Number.isInteger(http.status)||http.status<100||http.status>599)return {status:'unavailable',errorCode:'CHAT_HTTP_ENTRY_INVALID'};
        const key=JSON.stringify([ts.canonical,row.insertId]);
        if(seen.has(key))return {status:'unavailable',errorCode:'CHAT_HTTP_DUPLICATE_ENTRY'};
        seen.add(key);
        const nanos=latencyNanos(http.latency);
        if(nanos===null)return {status:'unavailable',errorCode:'CHAT_HTTP_LATENCY_INVALID'};
        all.push(nanos);if(http.status>=200&&http.status<300)ok.push(nanos);
        if(earliest===null||ts.canonical<earliest)earliest=ts.canonical;
        if(latest===null||ts.canonical>latest)latest=ts.canonical;
      }
      if(payload.nextPageToken!==undefined&&(typeof payload.nextPageToken!=='string'||payload.nextPageToken.length>4096))return {status:'unavailable',errorCode:'CHAT_HTTP_PAGE_INVALID'};
      nextToken=payload.nextPageToken||'';return {};
    },{method:'POST',timeoutMs:remaining,body:{resourceNames:[`projects/${projectId}`],filter,orderBy:'timestamp desc',pageSize:PAGE_SIZE,...(pageToken?{pageToken}:{})}});
    if(performance.now()>deadline)return unavailable('CHAT_HTTP_READ_TIMEOUT');
    if(result?.status!=='pass')return unavailable(result?.errorCode||'CHAT_HTTP_READ_FAILED');
    if(!nextToken){
      if(!all.length)return unavailable('CHAT_HTTP_NO_SAMPLE');
      return {...scope,status:'pass',coverage:'all-returned-pages-not-ingestion-completeness',method:'exact-nearest-rank-on-returned-samples',observedStartMinute:`${earliest.slice(0,16)}:00Z`,observedEndMinute:`${latest.slice(0,16)}:00Z`,allHttp:summarize(all),http2xx:summarize(ok)};
    }
    if(tokens.has(nextToken))return unavailable('CHAT_HTTP_PAGE_REPEATED');
    tokens.add(nextToken);pageToken=nextToken;
  }
  return unavailable('CHAT_HTTP_PAGE_LIMIT');
}
