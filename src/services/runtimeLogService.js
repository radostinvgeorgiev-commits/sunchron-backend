import { resolveFirestoreProjectId } from "../config/memoryBackend.js";

// Owner-only, read-only view of recent Cloud Run and Cloud Build logs. Uses
// the Cloud Run service identity; filters are built server-side from a small
// allowlist and every log line is redacted before it leaves the server.

const LOGGING_API = "https://logging.googleapis.com/v2/entries:list";
const METADATA_TOKEN_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";
const SEVERITIES = Object.freeze(["DEFAULT", "INFO", "WARNING", "ERROR"]);
const MAX_TEXT = 600;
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

const REDACTIONS = [
  [/\b(sk|rk|pk)-[A-Za-z0-9_-]{12,}/gu, "[ключ]"],
  [/\bsk-ant-[A-Za-z0-9_-]{8,}/gu, "[ключ]"],
  [/\bAIza[0-9A-Za-z_-]{20,}/gu, "[ключ]"],
  [/\bxai-[A-Za-z0-9_-]{12,}/gu, "[ключ]"],
  [/-----BEGIN [^-]+PRIVATE KEY-----[\s\S]*?(?:-----END [^-]+PRIVATE KEY-----|$)/giu, "[private key removed]"],
  [/\bgithub_pat_[A-Za-z0-9_]{12,}/gu, "[токен]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/gu, "[токен]"],
  [/\bya29\.[A-Za-z0-9._-]+/gu, "[токен]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/giu, "Bearer [токен]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/gu, "[jwt]"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu, "[имейл]"],
  [/\b[A-Fa-f0-9]{40,}\b/gu, "[hex]"],
  [/https?:\/\/[^\s"']+/giu, "[URL removed]"],
  [/\b(?:authorization|cookie|set-cookie)\s*[:=][^\r\n]+/giu, "[credential removed]"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/gu, "[IP]"],
  [/(password|passwd|secret|token|api[_-]?key)(["'\s:=]+)[^\s"',}]+/giu, "$1$2[скрито]"],
];

export function redactLogText(value) {
  let text = String(value ?? "");
  for (const [pattern, replacement] of REDACTIONS) {
    text = text.replace(pattern, replacement);
  }
  // Treat log output as a single data line, not Markdown, terminal control
  // sequences, links or user instructions. Never include a raw payload.
  text = text.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/[`<>]/gu, " ");
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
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

export async function readRuntimeLogs(
  { source = "runtime", minutes, severity, limit = 50, contains, buildId, includeText = true } = {},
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
  if (!SOURCES.includes(source)) {
    throw new RuntimeLogError("Невалиден източник на логове.", 400, "RUNTIME_LOGS_INVALID_FILTER");
  }
  const safeSource = source;
  const isBuild = safeSource === "build";
  if (buildId !== undefined && (!isBuild || typeof buildId !== "string" || !LOG_ID_PATTERN.test(buildId))) {
    throw new RuntimeLogError("Невалиден build ID или източник. Посочи точния ID от Cloud Build.", 400, "RUNTIME_LOGS_INVALID_FILTER");
  }
  // Build step output is logged as INFO/DEFAULT and a failed build may be days old.
  const maxMinutes = isBuild ? 10_080 : 1440;
  const safeMinutes = Math.min(
    Math.max(Number.parseInt(minutes, 10) || (isBuild ? 1440 : 60), 1),
    maxMinutes,
  );
  const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 100);
  const safeSeverity = SEVERITIES.includes(severity)
    ? severity
    : isBuild
      ? "DEFAULT"
      : "WARNING";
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
    if (!/^[\p{L}\p{N} ._:\-[\]]+$/u.test(term)) {
      throw new RuntimeLogError(
        "Търсеният текст може да съдържа само букви, цифри, интервали и . _ : - [ ].",
        400,
        "RUNTIME_LOGS_INVALID_FILTER",
      );
    }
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
    ...logs.entries.map((entry) => `• ${entry.timestamp || "—"} | ${entry.severity} | ${logs.source === "build" ? `Build ID: ${entry.buildId || "—"}` : `Revision: ${entry.revision || "—"}`}${entry.text ? ` | ${entry.text}` : ""}`),
    !logs.count ? (english ? "No matching entries in this window." : "Няма съвпадащи записи за този период.") : null,
    logs.hasMore ? (english ? "More entries exist. Narrow the period or build ID." : "Има още записи. Стесни периода или посочи build ID.") : null,
  ].filter(Boolean).join("\n");
}
