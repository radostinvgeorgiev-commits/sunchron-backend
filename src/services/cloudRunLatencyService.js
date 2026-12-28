// Cloud Monitoring's built-in DELTA histogram, read only. Fixed scope and
// bounded pages; no raw series labels, tokens or exemplars leave this module.
const METRIC = 'run.googleapis.com/request_latencies';
const WINDOW_MINUTES = 30;
const LAG_MS = 120_000;
const PAGE_SIZE = 250;
const MAX_PAGES = 4;
const MAX_BUCKETS = 256;
const MAX_LABELS = 32;
const MAX_READ_MS = 8_000;

function nonnegativeInteger(value) {
  if (typeof value === 'string' && !/^(?:0|[1-9]\d{0,15})$/u.test(value)) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}
function validSegment(value) {
  return typeof value === 'string' && /^[a-z][a-z0-9-]{0,119}$/u.test(value);
}
function object(value) { return value && typeof value === 'object' && !Array.isArray(value); }
function numeric(value) { return typeof value === 'number' && Number.isFinite(value); }

function bucketSchema(options) {
  if (!object(options) || Object.keys(options).length !== 1) return null;
  let bounds;
  if (object(options.explicitBuckets)) {
    bounds = options.explicitBuckets.bounds;
    if (!Array.isArray(bounds) || bounds.length < 1 || bounds.length >= MAX_BUCKETS) return null;
  } else {
    const linear = options.linearBuckets, exponential = options.exponentialBuckets;
    const model = linear || exponential;
    if (!object(model) || !Number.isInteger(model.numFiniteBuckets) || model.numFiniteBuckets < 1 || model.numFiniteBuckets > MAX_BUCKETS - 2) return null;
    if (linear && numeric(linear.offset) && numeric(linear.width) && linear.width > 0) {
      bounds = Array.from({length: linear.numFiniteBuckets + 1}, (_, i) => linear.offset + linear.width * i);
    } else if (exponential && numeric(exponential.scale) && exponential.scale > 0 && numeric(exponential.growthFactor) && exponential.growthFactor > 1) {
      bounds = Array.from({length: exponential.numFiniteBuckets + 1}, (_, i) => exponential.scale * exponential.growthFactor ** i);
    } else return null;
  }
  if (bounds.length >= MAX_BUCKETS || bounds.some((v, i) => !numeric(v) || (i > 0 && v <= bounds[i-1]))) return null;
  // Deliberately compare the actual schema, not merely an equal bucket count.
  const schema = JSON.stringify([Object.keys(options)[0], bounds]);
  return {schema, bounds};
}

function parseDistribution(distribution) {
  if (!object(distribution)) return null;
  const count = nonnegativeInteger(distribution.count);
  const schema = bucketSchema(distribution.bucketOptions);
  if (count === null || !schema || !Array.isArray(distribution.bucketCounts) || distribution.bucketCounts.length > schema.bounds.length + 1) return null;
  const counts = Array.from({length: schema.bounds.length + 1}, (_, i) => i >= distribution.bucketCounts.length ? 0 : nonnegativeInteger(distribution.bucketCounts[i]));
  if (counts.some(c => c === null)) return null;
  const sum = counts.reduce((total,c) => total + BigInt(c), 0n);
  if (sum !== BigInt(count)) return null;
  // A request latency cannot be negative. Reject buckets wholly below zero
  // if populated, rather than producing a negative or silently clamped rank.
  if (counts.some((c,i) => c > 0 && i < schema.bounds.length && schema.bounds[i] <= 0)) return null;
  return {...schema, counts, count};
}

function canonicalLabels(labels) {
  if (!object(labels)) return null;
  const entries = Object.entries(labels);
  if (entries.length > MAX_LABELS || entries.some(([key,value]) => key.length > 200 || !/^[a-zA-Z_][a-zA-Z0-9_.-]*$/u.test(key) || typeof value !== 'string' || value.length > 500)) return null;
  return entries.sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
}
function timestamp(value) {
  // Cloud Run samples are minute-aligned; reject arbitrary malformed or
  // sub-ms timestamps before checking exact interval overlap and scope.
  const match = typeof value === 'string' && /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,3}0{0,6}))?Z$/u.exec(value);
  if (!match) return NaN;
  const normalized = `${match[1]}.${(match[2] || '').padEnd(3,'0').slice(0,3)}Z`;
  const ms = Date.parse(normalized);
  // Date.parse normalizes some impossible calendar dates instead of failing.
  return Number.isFinite(ms) && new Date(ms).toISOString() === normalized ? ms : NaN;
}

function percentile(bounds, counts, count, fraction) {
  const rank = Math.ceil(count * fraction);
  let before = 0;
  for (let i=0; i<counts.length; i++) {
    const c = counts[i];
    if (c && before+c >= rank) {
      const lower = i === 0 ? 0 : Math.max(0,bounds[i-1]);
      const upper = bounds[i];
      if (!numeric(upper) || !(upper > lower)) return null; // open overflow, no fabricated estimate
      // Midpoint of this rank's equal-width subinterval is an approximate
      // uniform-within-bucket estimate. The real percentile is in the range.
      const estimate = lower + (upper-lower) * (rank-before-0.5)/c;
      // Floating-point rounding can hit an exclusive boundary even when
      // the mathematical rank lies inside the bucket. Do not invent a value.
      if (!numeric(estimate) || estimate < lower || estimate >= upper) return null;
      return {approxMs: estimate, lowerMs: lower, upperMsExclusive: upper};
    }
    before += c;
  }
  return null;
}

export async function checkCloudRunLatency({ check, projectId, service, region, revision, checkedAt, timeoutMs = MAX_READ_MS, readDeadline }) {
  const end = Math.floor((timestamp(checkedAt)-LAG_MS)/60_000)*60_000;
  const start = end-WINDOW_MINUTES*60_000;
  const scope = {windowMinutes:WINDOW_MINUTES, unit:'ms', scope:'all-request-statuses-for-runtime-revision', ...(Number.isFinite(end) ? {windowStart:new Date(start).toISOString(),windowEnd:new Date(end).toISOString()} : {})};
  const unavailable = (errorCode, extra={}) => ({...scope,status:'unavailable',errorCode,...extra});
  if (![projectId,service,region,revision].every(validSegment) || !revision.startsWith(`${service}-`) || !Number.isFinite(end)) return unavailable('LATENCY_SCOPE_UNVERIFIED');
  scope.revision = revision;
  const labels = {project_id:projectId,service_name:service,location:region,revision_name:revision};
  const query = new URLSearchParams({filter:[`metric.type = ${JSON.stringify(METRIC)}`,'resource.type = "cloud_run_revision"',...Object.entries(labels).map(([k,v])=>`resource.labels.${k} = ${JSON.stringify(v)}`)].join(' AND '),'interval.startTime':scope.windowStart,'interval.endTime':scope.windowEnd,view:'FULL',pageSize:String(PAGE_SIZE)});
  let merged = null, n = 0, points = 0, earliest = Infinity, latest = -Infinity;
  const seenIntervals = new Map(), tokens = new Set();
  const deadline = Math.min(Number.isFinite(readDeadline) ? readDeadline : Infinity, performance.now() + Math.min(MAX_READ_MS, Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : MAX_READ_MS));
  for (let page=0; page<MAX_PAGES; page++) {
    const remaining = Math.floor(deadline-performance.now());
    if (remaining <= 0) return unavailable('LATENCY_READ_TIMEOUT');
    let nextToken = '';
    const result = await check(`https://monitoring.googleapis.com/v3/projects/${projectId}/timeSeries?${query}`, payload => {
      if (!object(payload) || (payload.unit !== undefined && payload.unit !== 'ms') || (payload.executionErrors !== undefined && (!Array.isArray(payload.executionErrors) || payload.executionErrors.length))) return {status:'unavailable',errorCode:'LATENCY_RESPONSE_INCOMPLETE'};
      const series = payload.timeSeries ?? [];
      if (!Array.isArray(series) || series.length > PAGE_SIZE) return {status:'unavailable',errorCode:'LATENCY_RESPONSE_INVALID'};
      let pagePoints = 0;
      for (const row of series) {
        if (row?.metric?.type !== METRIC || row?.resource?.type !== 'cloud_run_revision' || row.metricKind !== 'DELTA' || row.valueType !== 'DISTRIBUTION' || Object.entries(labels).some(([k,v])=>row.resource.labels?.[k]!==v) || (row.unit !== undefined && row.unit !== 'ms')) return {status:'unavailable',errorCode:'LATENCY_SCOPE_MISMATCH'};
        const metricLabels = canonicalLabels(row.metric.labels ?? {}), resourceLabels = canonicalLabels(row.resource.labels);
        if (!metricLabels || !resourceLabels || !Array.isArray(row.points) || row.points.length === 0 || (pagePoints += row.points.length)>PAGE_SIZE) return {status:'unavailable',errorCode:'LATENCY_RESPONSE_INVALID'};
        const key = JSON.stringify([metricLabels,resourceLabels]);
        const intervals = seenIntervals.get(key) || [];
        seenIntervals.set(key,intervals);
        for (const point of row.points) {
          const a=timestamp(point?.interval?.startTime), b=timestamp(point?.interval?.endTime);
          if (!Number.isFinite(a)||!Number.isFinite(b)||a<start||b>end||b<=a||intervals.some(([x,y])=>a<y&&b>x)) return {status:'unavailable',errorCode:'LATENCY_INTERVAL_INVALID'};
          intervals.push([a,b]);
          const parsed = parseDistribution(point?.value?.distributionValue);
          if (!parsed || (merged && parsed.schema!==merged.schema)) return {status:'unavailable',errorCode:'LATENCY_HISTOGRAM_INCOMPATIBLE'};
          if (!Number.isSafeInteger(n+parsed.count)) return {status:'unavailable',errorCode:'LATENCY_COUNT_OVERFLOW'};
          if (!merged) merged = {...parsed, counts:[...parsed.counts]};
          else merged.counts = merged.counts.map((c,i)=>c+parsed.counts[i]);
          n+=parsed.count; points++; earliest=Math.min(earliest,a); latest=Math.max(latest,b);
        }
      }
      if (payload.nextPageToken !== undefined && (typeof payload.nextPageToken !== 'string' || payload.nextPageToken.length>4096)) return {status:'unavailable',errorCode:'LATENCY_PAGE_INVALID'};
      nextToken=payload.nextPageToken || '';
      return {};
    }, {timeoutMs: remaining});
    if (performance.now() > deadline) return unavailable('LATENCY_READ_TIMEOUT');
    if (result?.status !== 'pass') return unavailable(result?.errorCode || 'LATENCY_READ_FAILED', result?.httpStatus ? {httpStatus:result.httpStatus}:{});
    if (!nextToken) {
      if (!merged || !n) return unavailable('LATENCY_NO_SAMPLE');
      const coverage = {sampleCount:n,sampleAdequacy:n<100?'small-sample':'at-least-100-returned',pointCount:points,observedStart:new Date(earliest).toISOString(),observedEnd:new Date(latest).toISOString(),coverage:'all-returned-pages-not-per-minute-coverage',approximation:'histogram-nearest-rank-uniform-within-bucket'};
      const p50 = percentile(merged.bounds,merged.counts,n,.50), p95=percentile(merged.bounds,merged.counts,n,.95);
      if (!p50 || !p95) return unavailable('LATENCY_PERCENTILE_UNBOUNDED',coverage);
      return {...scope,status:'pass',...coverage,p50,p95};
    }
    if (tokens.has(nextToken)) return unavailable('LATENCY_PAGE_REPEATED');
    tokens.add(nextToken); query.set('pageToken',nextToken);
  }
  return unavailable('LATENCY_PAGE_LIMIT');
}
