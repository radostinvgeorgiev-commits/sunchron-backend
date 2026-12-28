// Inventory only: scoped Cloud Run v2 list calls with an explicit response
// field mask (never request templates, environment, URLs, IAM or secrets).
const REGION = 'europe-west1';
const MAX_PAGES = 2;
const PAGE_SIZE = 20;
const MAX_READ_MS = 8_000;
const CONDITION_STATES = new Set(['CONDITION_PENDING','CONDITION_RECONCILING','CONDITION_FAILED','CONDITION_SUCCEEDED']);
const EXECUTION_STATES = new Set(['EXECUTION_SUCCEEDED','EXECUTION_FAILED','EXECUTION_RUNNING','EXECUTION_PENDING','EXECUTION_CANCELLED']);
const FIELDS = Object.freeze({
  services:'services(name,createTime,updateTime,terminalCondition(state,lastTransitionTime),reconciling,generation,observedGeneration,latestReadyRevision,latestCreatedRevision,trafficStatuses(revision,percent)),nextPageToken,unreachable',
  jobs:'jobs(name,createTime,updateTime,terminalCondition(state,lastTransitionTime),reconciling,latestCreatedExecution(name,createTime,completionTime,completionStatus)),nextPageToken,unreachable',
});
function object(v) { return v && typeof v === 'object' && !Array.isArray(v); }
function id(v) { return typeof v === 'string' && /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(v) ? v : null; }
function projectNumber(v) { return typeof v === 'string' && /^[0-9]{1,20}$/u.test(v) ? v : null; }
function generation(v) { return typeof v === 'string' && /^[1-9][0-9]{0,18}$/u.test(v) ? v : null; }
function utc(v) {
  const match=typeof v==='string' && /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/u.exec(v);
  if(!match)return null;
  const normalized=`${match[1]}.${(match[2]||'').padEnd(3,'0').slice(0,3)}Z`;
  const ms=Date.parse(normalized);
  return Number.isFinite(ms)&&new Date(ms).toISOString()===normalized?v:null;
}
function resourceId(name, kind, projects) {
  const match=typeof name==='string' && /^projects\/([^/]+)\/locations\/([^/]+)\/(services|jobs)\/([^/]+)$/u.exec(name);
  return match && projects.has(match[1]) && match[2]===REGION && match[3]===kind ? id(match[4]):null;
}
function childId(value,parent,kind,childType,projects) {
  const short = id(value);
  if(short && short.startsWith(`${parent}-`)) return short;
  const match=typeof value==='string' && /^projects\/([^/]+)\/locations\/([^/]+)\/(services|jobs)\/([^/]+)\/(revisions|executions)\/([^/]+)$/u.exec(value);
  return match && projects.has(match[1]) && match[2]===REGION && match[3]===kind && match[4]===parent && match[5]===childType && id(match[6]) && match[6].startsWith(`${parent}-`) ? match[6]:null;
}
function condition(row) {
  const terminal = CONDITION_STATES.has(row.terminalCondition?.state) ? row.terminalCondition.state : 'UNKNOWN';
  return {condition:terminal,conditionAt:utc(row.terminalCondition?.lastTransitionTime),reconciling:typeof row.reconciling==='boolean'?row.reconciling:null};
}
function traffic(row,name,projects,base) {
  // No fallback to desired traffic or an inferred 100%. Protobuf may omit a
  // zero percent; it makes no contribution and cannot establish allocation.
  if (base.reconciling===true || ['CONDITION_PENDING','CONDITION_RECONCILING'].includes(base.condition)) return {trafficStatus:'transient',traffic:null};
  if (!Array.isArray(row.trafficStatuses) || !row.trafficStatuses.length || row.trafficStatuses.length>50) return {trafficStatus:'unknown',traffic:null};
  const totals=new Map();let sum=0;
  for(const entry of row.trafficStatuses){
    const revision=childId(entry?.revision,name,'services','revisions',projects);
    const percent=entry?.percent===undefined?0:entry.percent;
    if(!revision||!Number.isInteger(percent)||percent<0||percent>100)return {trafficStatus:'unknown',traffic:null};
    totals.set(revision,(totals.get(revision)||0)+percent);sum+=percent;
    if(sum>100)return {trafficStatus:'unknown',traffic:null};
  }
  if(sum!==100)return {trafficStatus:'unknown',traffic:null};
  const observed= generation(row.observedGeneration), desired=generation(row.generation);
  // A failed deployment may still report the last serving allocation, not
  // new revision health or cross-service shares. Missing generation/state is
  // conservatively labelled unknown rather than asserted live.
  const state=base.condition==='CONDITION_FAILED' ? 'last-reconciled' : base.condition==='CONDITION_SUCCEEDED'&&observed&&desired===observed ? 'reported-allocation' : 'unknown';
  if(state==='unknown')return {trafficStatus:state,traffic:null};
  return {trafficStatus:state,traffic:[...totals].map(([revision,percent])=>({revision,percent}))};
}
function projectRow(row,kind,projects,canonicalService){
  if(!object(row))return null;
  const name=resourceId(row.name,kind,projects);
  if(!name)return null;
  const base={name,type:kind==='services'?'service':'job',canonical:kind==='services'&&name===canonicalService,createTime:utc(row.createTime),updateTime:utc(row.updateTime),...condition(row)};
  if(kind==='services')return {...base,latestReadyRevision:childId(row.latestReadyRevision,name,kind,'revisions',projects),latestCreatedRevision:childId(row.latestCreatedRevision,name,kind,'revisions',projects),...traffic(row,name,projects,base)};
  const execution=row.latestCreatedExecution;
  const executionName=childId(execution?.name,name,kind,'executions',projects);
  return {...base,latestExecution:executionName?{name:executionName,completionStatus:EXECUTION_STATES.has(execution.completionStatus)?execution.completionStatus:'UNKNOWN',createTime:utc(execution.createTime),completionTime:utc(execution.completionTime)}:null};
}
async function listKind({check,projectId,projects,kind,canonicalService,deadline}){
  const unavailable=errorCode=>({status:'unavailable',errorCode});
  const query=new URLSearchParams({pageSize:String(PAGE_SIZE),fields:FIELDS[kind]});
  const rows=[];const names=new Set(),tokens=new Set();
  for(let page=0;page<MAX_PAGES;page++){
    const remaining=Math.floor(deadline-performance.now());
    if(remaining<=0)return unavailable('CLOUD_RUN_INVENTORY_TIMEOUT');
    let nextToken='';
    const result=await check(`https://run.googleapis.com/v2/projects/${projectId}/locations/${REGION}/${kind}?${query}`,payload=>{
      if(!object(payload) || Object.keys(payload).some(k=>![kind,'nextPageToken','unreachable'].includes(k)))return {status:'unavailable',errorCode:'CLOUD_RUN_INVENTORY_INVALID'};
      if(payload.unreachable!==undefined&&(!Array.isArray(payload.unreachable)||payload.unreachable.length))return {status:'unavailable',errorCode:'CLOUD_RUN_INVENTORY_INCOMPLETE'};
      // Protobuf JSON omits an empty repeated field. Only a genuine list
      // envelope (allowlisted keys above), not a resource GET, can be empty.
      const entries=payload[kind]===undefined?[]:payload[kind];
      if(!Array.isArray(entries)||entries.length>PAGE_SIZE)return {status:'unavailable',errorCode:'CLOUD_RUN_INVENTORY_INVALID'};
      for(const entry of entries){
        const projected=projectRow(entry,kind,projects,canonicalService);
        if(!projected||names.has(projected.name))return {status:'unavailable',errorCode:'CLOUD_RUN_INVENTORY_SCOPE_OR_DUPLICATE'};
        names.add(projected.name);rows.push(projected);
      }
      if(payload.nextPageToken!==undefined&&(typeof payload.nextPageToken!=='string'||payload.nextPageToken.length>4096))return {status:'unavailable',errorCode:'CLOUD_RUN_INVENTORY_PAGE_INVALID'};
      nextToken=payload.nextPageToken||'';return {};
    },{timeoutMs:remaining});
    if(performance.now()>deadline)return unavailable('CLOUD_RUN_INVENTORY_TIMEOUT');
    if(result?.status!=='pass')return {...unavailable(result?.errorCode||'CLOUD_RUN_INVENTORY_READ_FAILED'),...(result?.httpStatus?{httpStatus:result.httpStatus}:{})};
    if(!nextToken)return {status:'pass',count:rows.length,resources:rows.sort((a,b)=>a.name.localeCompare(b.name))};
    if(tokens.has(nextToken))return unavailable('CLOUD_RUN_INVENTORY_PAGE_REPEATED');
    tokens.add(nextToken);query.set('pageToken',nextToken);
  }
  return unavailable('CLOUD_RUN_INVENTORY_PAGE_LIMIT');
}
export async function checkCloudRunInventory({check,projectId,projectNumber:verifiedNumber,service,region,timeoutMs=MAX_READ_MS,readDeadline}){
  if(!id(projectId)||region!==REGION||!id(service))return {status:'unavailable',errorCode:'CLOUD_RUN_INVENTORY_SCOPE_UNVERIFIED'};
  const projects=new Set([projectId]);if(projectNumber(verifiedNumber))projects.add(verifiedNumber);
  const deadline=Math.min(Number.isFinite(readDeadline)?readDeadline:Infinity,performance.now()+Math.min(MAX_READ_MS,Number.isFinite(timeoutMs)&&timeoutMs>0?timeoutMs:MAX_READ_MS));
  const scope={check,projectId,projects,canonicalService:service,deadline};
  const [services,jobs]=await Promise.all([listKind({...scope,kind:'services'}),listKind({...scope,kind:'jobs'})]);
  const complete=services.status==='pass'&&jobs.status==='pass';
  return {status:complete?'pass':services.status==='pass'||jobs.status==='pass'?'partial':'unavailable',region:REGION,configuredCanonicalService:service,services,jobs};
}
