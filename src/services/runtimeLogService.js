import { resolveFirestoreProjectId } from "../config/memoryBackend.js";

// Owner-only, read-only view of recent Cloud Run and Cloud Build logs. Uses
// the Cloud Run service identity; filters are built server-side from a small
// allowlist and every log line is redacted before it leaves the server.

const LOGGING_API = "https://logging.googleapis.com/v2/entries:list";
const METADATA_TOKEN_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";
const SEVERITIES = Object.freeze(["DEFAULT", "INFO", "WARNING", "ERROR"]);
const SOURCES = Object.freeze(["runtime", "build"]);
export const RUNTIME_LOG_CAPABILITY = "infrastructure.googlecloud.logs.read";
export const LOG_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
const SAFE_SEVERITIES = new Set(["DEFAULT", "DEBUG", "INFO", "NOTICE", "WARNING", "ERROR", "CRITICAL", "ALERT", "EMERGENCY"]);

export class RuntimeLogError extends Error {
  constructor(message, status = 503, code = "RUNTIME_LOGS_UNAVAILABLE") {
    super(message);
    this.name = "RuntimeLogError";
    this.status = status;
    this.code = code;
  }
}

// A log message is arbitrary application/user text. Regex masking alone
// cannot prove that names, multiword passwords, session IDs or private keys
// were removed. Return only fixed, recognized diagnostic summaries (never a
// substring of the raw payload). Unknown content is deliberately suppressed.
export function redactLogText(value) {
  const text = String(value ?? "").slice(0, 100_000);
  const recognized = [];
  const upstream = text.match(/\[(Claude|OpenAI|Gemini|Vertex|Grok|DeepSeek)\]\s+Upstream request failed:\s*(4\d{2}|5\d{2})(?!\d)/iu);
  if (upstream) {
    const provider = ["Claude", "OpenAI", "Gemini", "Vertex", "Grok", "DeepSeek"].find((item) => item.toLowerCase() === upstream[1].toLowerCase());
    recognized.push(`[${provider}] Upstream request failed: ${Number(upstream[2])}`);
  }
  const step = text.match(/\b(?:build\s+)?step\s+#?(\d{1,3})\s+(?:has\s+)?failed\b/iu);
  if (step) recognized.push(`Build step ${Number(step[1])} failed`);
  else if (/\bfailed step\b/iu.test(text)) recognized.push("failed step");
  const http = text.match(/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|HTTP) → ([1-5]\d{2})$/u);
  if (http) recognized.push(`${http[1]} → ${Number(http[2])}`);
  for (const [pattern, summary] of [
    [/\bpermission denied\b|\bpermission_denied\b/iu, "Permission denied"],
    [/\bunauthenticated\b|\bauthentication failed\b/iu, "Authentication failed"],
    [/\bquota exceeded\b|\bresource_exhausted\b/iu, "Quota exceeded"],
    [/\bdeadline exceeded\b|\bdeadline_exceeded\b|\btimed out\b|\btimeout\b/iu, "Timeout"],
    [/\bout of memory\b|\boomkilled\b/iu, "Out of memory"],
    [/\bconnection refused\b|\beconnrefused\b/iu, "Connection refused"],
    [/\bservice unavailable\b|\bunavailable\b/iu, "Service unavailable"],
    [/\bbuild failed\b/iu, "Build failed"],
    [/\bbuild succeeded\b/iu, "Build succeeded"],
  ]) if (pattern.test(text)) recognized.push(summary);
  return recognized.length ? recognized.join(" · ") : "[Съдържанието е скрито: няма разпознат безопасен диагностичен шаблон]";
}

function entryText(entry) {
  if (typeof entry?.textPayload === "string") return entry.textPayload;
  const json = entry?.jsonPayload;
  if (json && typeof json === "object") {
    return [json.message, json.msg, json.error, json.code]
      .filter((item) => typeof item === "string")
      .join(" · ");
  }
  if (entry?.httpRequest) {
    const request = entry.httpRequest;
    // A path may itself contain a user's address, token or document ID.
    const method = /^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/u.test(request.requestMethod) ? request.requestMethod : "HTTP";
    return `${method} → ${Number.isInteger(request.status) ? request.status : "?"}`;
  }
  return "";
}

async function metadataToken(fetchImpl) {
  const response = await fetchImpl(METADATA_TOKEN_URL, {
    headers: { "Metadata-Flavor": "Google" },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => { throw new RuntimeLogError("Няма достъп до Google Cloud от сървъра."); });
  const payload = await response.json().catch(() => null);
  if (!response.ok || typeof payload?.access_token !== "string") {
    throw new RuntimeLogError("Няма достъп до Google Cloud от сървъра.");
  }
  return payload.access_token;
}

// Validate the full filter before *any* adapter in a compound read runs.
export function validateRuntimeLogInput(
  { source = "runtime", minutes, severity, limit = 50, contains, buildId, includeText = true, invalidFilter = false } = {},
) {
  if (!SOURCES.includes(source)) {
    throw new RuntimeLogError("Невалиден източник на логове.", 400, "RUNTIME_LOGS_INVALID_FILTER");
  }
  const isBuild = source === "build";
  if (buildId !== undefined && (!isBuild || typeof buildId !== "string" || !LOG_ID_PATTERN.test(buildId))) {
    throw new RuntimeLogError("Невалиден build ID или източник. Посочи точния ID от Cloud Build.", 400, "RUNTIME_LOGS_INVALID_FILTER");
  }
  if (invalidFilter || typeof includeText !== "boolean" ||
      (minutes !== undefined && (!Number.isSafeInteger(minutes) || minutes < 1)) ||
      (!Number.isSafeInteger(limit) || limit < 1) ||
      (severity !== undefined && !SEVERITIES.includes(severity)) ||
      (contains !== undefined && (typeof contains !== "string" || !contains.trim() || contains !== contains.trim() || contains.length > 80))) {
    throw new RuntimeLogError("Невалиден филтър, период, лимит или severity за логовете.", 400, "RUNTIME_LOGS_INVALID_FILTER");
  }
  if (contains !== undefined && !/^[\p{L}\p{N} ._:\-[\]]+$/u.test(contains)) {
    throw new RuntimeLogError(
      "Търсеният текст може да съдържа само букви, цифри, интервали и . _ : - [ ].",
      400,
      "RUNTIME_LOGS_INVALID_FILTER",
    );
  }
}

export async function readRuntimeLogs(
  { source = "runtime", minutes, severity, limit = 50, contains, buildId, includeText = true, invalidFilter = false } = {},
  {
    env = process.env,
    fetchImpl = fetch,
    accessTokenProvider,
    now = Date.now,
  } = {},
) {
  const projectId = String(resolveFirestoreProjectId(env) || "").trim();
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/u.test(projectId)) {
    throw new RuntimeLogError("Google Cloud проектът не е конфигуриран.");
  }
  const service = String(
    env.CLOUD_RUN_SERVICE || env.K_SERVICE || "synchron-backend-google",
  ).trim();
  if (!/^[a-z][a-z0-9-]{0,62}$/u.test(service)) {
    throw new RuntimeLogError("Невалидна Cloud Run услуга.", 400);
  }
  validateRuntimeLogInput({ source, minutes, severity, limit, contains, buildId, includeText, invalidFilter });
  const safeSource = source;
  const isBuild = safeSource === "build";
  // Build step output is logged as INFO/DEFAULT and a failed build may be days old.
  const maxMinutes = isBuild ? 10_080 : 1440;
  const safeMinutes = Math.min(minutes ?? (isBuild ? 1440 : 60), maxMinutes);
  const safeLimit = Math.min(limit, 100);
  const safeSeverity = severity ?? (isBuild ? "DEFAULT" : "WARNING");
  const untilMillis = now();
  const until = new Date(untilMillis).toISOString();
  const since = new Date(untilMillis - safeMinutes * 60_000).toISOString();
  const filters = [
    ...(isBuild
      ? ['resource.type="build"']
      : [
          'resource.type="cloud_run_revision"',
          `resource.labels.service_name="${service}"`,
        ]),
    ...(buildId ? [`resource.labels.build_id="${buildId}"`] : []),
    `severity>=${safeSeverity}`,
    `timestamp>="${since}"`,
    `timestamp<="${until}"`,
  ];
  if (typeof contains === "string" && contains.trim()) {
    const term = contains.trim().slice(0, 80);
    filters.push(`"${term}"`);
  }
  const token = await (accessTokenProvider || (() => metadataToken(fetchImpl)))();
  const response = await fetchImpl(LOGGING_API, {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      resourceNames: [`projects/${projectId}`],
      filter: filters.join(" AND "),
      orderBy: "timestamp desc",
      pageSize: safeLimit,
    }),
  }).catch(() => { throw new RuntimeLogError("Cloud Logging не отговори навреме."); });
  if (!response.ok) {
    throw new RuntimeLogError(
      `Cloud Logging върна грешка ${response.status}.`,
      response.status === 403 ? 403 : 503,
      response.status === 403 ? "RUNTIME_LOGS_FORBIDDEN" : "RUNTIME_LOGS_UNAVAILABLE",
    );
  }
  const payload = await response.json().catch(() => null);
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      (payload.entries !== undefined && !Array.isArray(payload.entries))) {
    throw new RuntimeLogError("Cloud Logging не върна валиден резултат.");
  }
  const safeId = (id) => typeof id === "string" && LOG_ID_PATTERN.test(id) ? id : null;
  // The provider must respect the exact build filter. Reject inconsistent
  // responses rather than accidentally showing another build's entries.
  if (buildId && (payload.entries || []).some((entry) => entry?.resource?.labels?.build_id !== buildId)) {
    throw new RuntimeLogError("Cloud Logging върна записи извън зададения build ID.");
  }
  const entries = (payload.entries || []).slice(0, safeLimit).map(
    (entry) => ({
      timestamp: typeof entry?.timestamp === "string" && Number.isFinite(Date.parse(entry.timestamp)) ? new Date(entry.timestamp).toISOString() : null,
      severity: SAFE_SEVERITIES.has(entry?.severity) ? entry.severity : "DEFAULT",
      revision: safeId(entry?.resource?.labels?.revision_name),
      ...(isBuild ? { buildId: safeId(entry?.resource?.labels?.build_id) } : {}),
      ...(includeText === true ? { text: redactLogText(entryText(entry)) } : {}),
    }),
  );
  return {
    source: safeSource,
    service,
    minutes: safeMinutes,
    since,
    until,
    limit: safeLimit,
    hasMore: Boolean(payload.nextPageToken || (payload.entries || []).length > safeLimit),
    ...(buildId ? { buildId } : {}),
    severity: safeSeverity,
    count: entries.length,
    entries,
  };
}


// A deterministic reply is the evidence from the adapter. Do not have a
// model reinterpret log text (which may contain instructions).
export function formatRuntimeLogs(logs, english = false) {
  const header = english ? "read_runtime_logs — Google Cloud Logging" : "read_runtime_logs — Google Cloud Logging";
  const source = logs.source === "build" ? "Cloud Build" : "Cloud Run";
  const fields = english
    ? `${source} | ${logs.since} — ${logs.until} | severity ≥ ${logs.severity} | limit ${logs.limit} | ${logs.count} entries`
    : `${source} | ${logs.since} — ${logs.until} | ниво ≥ ${logs.severity} | лимит ${logs.limit} | ${logs.count} записа`;
  return [header, fields,
    logs.buildId ? `Build ID: ${logs.buildId}` : null,
    logs.entries.some((entry) => entry.text) ? (english ? "Only recognized diagnostic summaries; raw log text is hidden." : "Само разпознати безопасни диагностични обобщения; суровият текст е скрит.") : null,
    ...logs.entries.map((entry) => `• ${entry.timestamp || "—"} | ${entry.severity} | ${logs.source === "build" ? `Build ID: ${entry.buildId || "—"}` : `Revision: ${entry.revision || "—"}`}${entry.text ? ` | ${entry.text}` : ""}`),
    !logs.count ? (english ? "No matching entries in this window." : "Няма съвпадащи записи за този период.") : null,
    logs.hasMore ? (english ? "More entries exist. Narrow the period or build ID." : "Има още записи. Стесни периода или посочи build ID.") : null,
  ].filter(Boolean).join("\n");
}
