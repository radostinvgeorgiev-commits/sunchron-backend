import { RUNTIME_LOG_CAPABILITY } from "./runtimeLogService.js";

// Explicit log reads must not turn into a general health/connection probe.
// A tool inventory, explanation, write/deploy or negative instruction is
// deliberately not a read request. No model-generated filter is used.
export function detectRuntimeLogRequest(message) {
  const text = String(message || "").trim();
  if (!text || /(?:не\s+(?:чети|прочитай|показвай)|не\s+(?:извиквай|използвай)\s+(?:read_runtime_logs|инструмент(?:а|ът)?\s+read_runtime_logs)|do\s+not\s+(?:read|show)|don't\s+(?:read|show)|(?:do\s+not|don't)\s+(?:call|use)\s+read_runtime_logs)/iu.test(text)) return null;
  if (/(?:как\s+(?:работи|да\s+прочета)|какво\s+е|what\s+is|how\s+(?:does|to)|(?:^|[!?]\s+)(?:поправи|промени|fix|implement|deploy|деплой|рестартирай|restart|стартирай|пусни|run)(?=\s|$))/iu.test(text)) return null;
  const named = /\bread_runtime_logs\b/iu.test(text);
  const build = /(?:cloud\s*build|source\s*=\s*build|build\s*id|buildId)/iu.test(text);
  const runtime = /(?:cloud\s*run|source\s*=\s*runtime|runtime|сървър|бекенд)/iu.test(text);
  const logs = /(?:\b(?:logs?|logging)\b|(?<!\p{L})лог(?:овете|ове|а|ът|и)?(?!\p{L}))/iu.test(text);
  const asks = /(?:прочети|прочетеш|покажи|покажеш|провери|изброй|дай|виж|последн|извикай|\b(?:read|show|check|list|fetch|get|latest|last|recent|call)\b)/iu.test(text);
  const genericRecentLogs = /(?:последн(?:и|ите)|last|latest|recent)\s+(?:\d+\s+)?(?:logs?|лог(?:овете|ове)?)(?!\p{L})/iu.test(text)
    && !/(?:github|gitlab|actions|jenkins|локалн|local)/iu.test(text);
  if (!(asks && (named || ((build || runtime || genericRecentLogs) && logs)))) return null;
  const source = text.match(/\bsource\s*=\s*([^\s,;)]+)/iu)?.[1];
  const input = { source: source || (build ? "build" : "runtime") };
  // Explicit field syntax or the usual "build ID <value>". Keep malformed
  // values as supplied so validation refuses them rather than broadening.
  const buildId = text.match(/(?:build[_\s-]*id|buildId)\s*(?:[:=]\s*|\s+)([^\s,;)]+)/iu)?.[1];
  if (buildId) input.buildId = buildId.replace(/\.$/u, "");
  const limit = text.match(/\blimit\s*[:=]\s*(\d+)/iu)?.[1] || text.match(/(?:последните|последни|last|latest|recent)\s+(\d+)/iu)?.[1];
  if (limit) input.limit = Number(limit);
  const minutes = text.match(/\bminutes\s*[:=]\s*(\d+)/iu)?.[1] || text.match(/(\d+)\s*(?:минути|minutes|mins)(?=\s|[.,;)]|$)/iu)?.[1];
  const hours = text.match(/(\d+)\s*(?:часа|часове|hours|hrs)/iu)?.[1];
  const days = text.match(/(\d+)\s*(?:дни|days)/iu)?.[1];
  if (minutes) input.minutes = Number(minutes);
  else if (hours) input.minutes = Number(hours) * 60;
  else if (days) input.minutes = Number(days) * 1440;
  const severity = text.match(/\b(?:severity\s*[:=]\s*)?(DEFAULT|INFO|WARNING|ERROR)\b/iu)?.[1];
  if (severity) input.severity = severity.toUpperCase();
  // The concrete error/message is useful when explicitly asked for. Otherwise
  // the metadata-only receipt proves what the tool read without exposing a log body.
  input.includeText = /(?:с\s+текст|текст(?:а|ът|ове)?\s+на|причин(?:а|ата)|грешк(?:а|ата|и|ите)|with\s+text|error\s+message|log\s+messages|log\s+text)/iu.test(text)
    && !/(?:само\s+метаданни|без\s+текст|metadata\s+only|no\s+text)/iu.test(text);
  return { capability: RUNTIME_LOG_CAPABILITY, action: "infrastructure.read", message: text, input };
}
