import { RUNTIME_LOG_CAPABILITY } from "./runtimeLogService.js";

// Explicit log reads must not turn into a general health/connection probe.
// A tool inventory, explanation, write/deploy or negative instruction is
// deliberately not a read request. No model-generated filter is used.
export function mentionsRuntimeLogs(message) {
  const text = String(message || "");
  return /\bread_runtime_logs\b/iu.test(text) || (
    /(?:cloud\s*(?:build|run)|runtime|сървър|бекенд)/iu.test(text) &&
    /(?:\b(?:logs?|logging)\b|(?<!\p{L})лог(?:овете|ове|а|ът|и)?(?!\p{L}))/iu.test(text)
  );
}

export function detectRuntimeLogRequest(message) {
  const text = String(message || "").trim();
  // The read verb must be the user's leading command, not text in a quote,
  // email, example, saved memory, or a proposed continuation. Only this
  // detector may authorize a live read in the current turn.
  const direct = /^(?:(?:моля|please)[,\s]+)?(?:(?:може\s+ли\s+да|can\s+you|could\s+you)\s+)?(?:прочети|прочетеш|покажи|покажеш|провери|изброй|дай|виж|извикай|последните|последни|read_runtime_logs|read|show|check|list|fetch|get|latest|last|recent|call)(?=\s|[:(]|$)/iu;
  if (!direct.test(text) || /[|„“«»]/u.test(text) || /["'`]\s*(?:прочети|покажи|read\s+|show\s+)/iu.test(text) || /(?:пример|example|цитирай|quote|инструкция|instruction|как\s+да|how\s+to)/iu.test(text)) return null;
  if (!text || /(?:не\s+(?:чети|прочитай|показвай)|не\s+(?:извиквай|използвай)\s+(?:read_runtime_logs|инструмент(?:а|ът)?\s+read_runtime_logs)|do\s+not\s+(?:read|show)|don't\s+(?:read|show)|(?:do\s+not|don't)\s+(?:call|use)\s+read_runtime_logs)/iu.test(text)) return null;
  if (/(?:как\s+(?:работи|да\s+прочета)|какво\s+е|what\s+is|how\s+(?:does|to)|(?:^|[!?]\s+)(?:поправи|промени|fix|implement|deploy|деплой|рестартирай|restart|стартирай|пусни|run)(?=\s|$))/iu.test(text)) return null;
  const named = /\bread_runtime_logs\b/iu.test(text);
  const build = /(?:cloud\s*build|source\s*=\s*build|build\s*id|buildId)/iu.test(text);
  const runtime = /(?:cloud\s*run|source\s*=\s*runtime|runtime|сървър|бекенд)/iu.test(text);
  const logs = /(?:\b(?:logs?|logging)\b|(?<!\p{L})лог(?:овете|ове|а|ът|и)?(?!\p{L}))/iu.test(text);
  const asks = /(?:прочети|прочетеш|покажи|покажеш|провери|изброй|дай|виж|последн|извикай|\b(?:read|show|check|list|fetch|get|latest|last|recent|call)\b)/iu.test(text);
  const genericRecentLogs = /(?:последн(?:и|ите)|last|latest|recent)\s+(?:\d+\s+)?(?:logs?|лог(?:овете|ове)?)(?!\p{L})/iu.test(text)
    && !/(?:github|gitlab|actions|jenkins|локалн|local)/iu.test(text);
  if (!((asks || /^read_runtime_logs(?=\s|[:(]|$)/iu.test(text)) && (named || ((build || runtime || genericRecentLogs) && logs)))) return null;
  // Every explicit assignment must be represented even when malformed. A
  // missing/unknown value must not expand the query to a whole project.
  const fields = new Map();
  let invalidFilter = false;
  for (const match of text.matchAll(/(?<![\p{L}\p{N}_-])([A-Za-z][A-Za-z0-9_-]*|build\s+id)\s*[:=]\s*([^\s,;)]+)/giu)) {
    const key = match[1].toLowerCase().replace(/[_\s-]/gu, "");
    if (!["source", "buildid", "limit", "minutes", "severity", "contains", "includetext"].includes(key)) continue;
    if (fields.has(key)) invalidFilter = true;
    fields.set(key, match[2]);
  }
  const assigned = new Set();
  for (const match of text.matchAll(/(?<![\p{L}\p{N}_-])(source|build[_\s-]*id|limit|minutes|severity|contains|includeText)\s*[:=]/giu)) {
    const key = match[1].toLowerCase().replace(/[_\s-]/gu, "");
    if (assigned.has(key)) invalidFilter = true;
    assigned.add(key);
    if (!fields.has(key)) fields.set(key, "");
  }
  // Detect unsupported assigned parameters instead of silently ignoring them.
  for (const match of text.matchAll(/(?<![\p{L}\p{N}_-])([A-Za-z][A-Za-z0-9_-]*|build\s+id)\s*=/giu)) {
    if (!["source", "buildid", "limit", "minutes", "severity", "contains", "includetext"].includes(match[1].toLowerCase().replace(/[_\s-]/gu, ""))) invalidFilter = true;
  }
  if (/(?:\bproject(?:Id)?|\bservice(?:Name)?|\brevision(?:Id)?|\bfilter|\bpageToken)\s*[:=]/iu.test(text)) invalidFilter = true;
  const input = { source: fields.has("source") ? fields.get("source").toLowerCase() : (build ? "build" : "runtime") };
  if (fields.has("buildid")) input.buildId = fields.get("buildid");
  else {
    const id = text.match(/\bbuild[_\s-]*id\s+([^\s,;)]+)/iu);
    if (id) input.buildId = id[1].replace(/\.$/u, "");
    else if (/\bbuild[_\s-]*id(?:\s*[,;.)]|\s*$)/iu.test(text)) input.buildId = "";
  }
  const numberOf = (value) => /^\d+$/u.test(value) ? Number(value) : NaN;
  if (fields.has("limit")) input.limit = numberOf(fields.get("limit"));
  else {
    const limit = text.match(/(?:последните|последни|last|latest|recent)\s+([+-]?\d+(?:[.,]\d+)?)/iu)?.[1];
    if (limit !== undefined) input.limit = numberOf(limit);
  }
  const minutes = text.match(/([+-]?\d+(?:[.,]\d+)?)\s*(?:минути|minutes|mins)(?=\s|[.,;)]|$)/iu)?.[1];
  const hours = text.match(/([+-]?\d+(?:[.,]\d+)?)\s*(?:часа|часове|hours|hrs)/iu)?.[1];
  const days = text.match(/([+-]?\d+(?:[.,]\d+)?)\s*(?:дни|days)/iu)?.[1];
  if (fields.has("minutes")) input.minutes = numberOf(fields.get("minutes"));
  else if (minutes !== undefined) input.minutes = numberOf(minutes);
  else if (hours !== undefined) input.minutes = numberOf(hours) * 60;
  else if (days !== undefined) input.minutes = numberOf(days) * 1440;
  if (fields.has("severity")) input.severity = fields.get("severity").toUpperCase();
  else {
    const severity = text.match(/\b(DEFAULT|INFO|WARNING|ERROR|DEBUG|NOTICE|CRITICAL|ALERT|EMERGENCY)\b/iu)?.[1];
    if (severity) input.severity = severity.toUpperCase();
  }
  if (fields.has("contains")) input.contains = fields.get("contains");
  if (invalidFilter) input.invalidFilter = true;
  // The concrete error/message is useful when explicitly asked for. Otherwise
  // the metadata-only receipt proves what the tool read without exposing a log body.
  input.includeText = /(?:с\s+текст|текст(?:а|ът|ове)?\s+на|причин(?:а|ата)|грешк(?:а|ата|и|ите)|with\s+text|error\s+message|log\s+messages|log\s+text)/iu.test(text)
    && !/(?:само\s+метаданни|без\s+текст|metadata\s+only|no\s+text)/iu.test(text);
  if (fields.has("includetext")) {
    const value = fields.get("includetext").toLowerCase();
    if (!["true", "false"].includes(value)) input.invalidFilter = true;
    else input.includeText = value === "true";
  }
  return { capability: RUNTIME_LOG_CAPABILITY, action: "infrastructure.read", message: text, input };
}
