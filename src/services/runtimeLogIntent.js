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

// Only complete, narrowly phrased colloquial metadata reads are normalized.
// This does not broaden the general read-verb grammar or infer an omitted
// source/count: quotes, compound actions, file/mail references, negative
// instructions and extra clauses never qualify for these aliases.
const BG_LOG_COUNTS = Object.freeze({ един:1, едно:1, една:1, два:2, две:2, три:3, четири:4, пет:5, шест:6, седем:7, осем:8, девет:9, десет:10 });
function normalizeColloquialRuntimeLogRead(text) {
  const count = "(?:[0-9]{1,2}|един|едно|една|два|две|три|четири|пет|шест|седем|осем|девет|десет)";
  const noun = "(?:лог(?:овете|ове|а|ът|и)?|запис(?:ите|а|и)?)";
  const prefix = "(?:(?:моля)[,\\s]+)?";
  const source = "cloud\\s+(?:build|run)";
  const forward = new RegExp(`^${prefix}(?:кажи(?:\\s+ми)?|какви\\s+са|прочети|покажи(?:\\s+ми)?|обобщи)\\s+последните\\s+(${count})\\s+${noun}\\s+от\\s+(${source})[.!?]?$`, "iu");
  const sourceFirst = new RegExp(`^${prefix}(${source})\\s*:\\s*(?:покажи(?:\\s+ми)?|прочети|кажи(?:\\s+ми)?)\\s+последните\\s+(${count})\\s+${noun}[.!?]?$`, "iu");
  let match = forward.exec(text), rawCount, rawSource;
  if (match) [, rawCount, rawSource] = match;
  else if ((match = sourceFirst.exec(text))) [, rawSource, rawCount] = match;
  else return null;
  const limit = /^\d+$/u.test(rawCount) ? Number(rawCount) : BG_LOG_COUNTS[rawCount.toLowerCase()];
  const canonicalSource = /build$/iu.test(rawSource) ? "Cloud Build" : "Cloud Run";
  return `Прочети последните ${limit} записа от ${canonicalSource}`;
}

export function detectRuntimeLogRequest(message) {
  const original = String(message || "").trim();
  const text = normalizeColloquialRuntimeLogRead(original) || original;
  // Recognize a read whose *object* is actual log records, not merely a
  // leading read verb plus a later mention in a title, file, mail or example.
  // Bare tool syntax and the explicit call/invoke command are the only
  // exceptions. A quoted or structured message is never a tool invocation.
  const polite = text.replace(/^(?:(?:моля|please)[,\s]+)?(?:(?:може\s+ли\s+да|можеш\s+ли\s+да|can\s+you|could\s+you)\s+)?/iu, "");
  const directInvoke = /^(?:извикай|изпълни|използвай|ползвай|call|invoke|use)\s+(?:инструмента\s+|the\s+tool\s+)?`?read_runtime_logs`?(?=\s|[:(]|$)/iu.test(polite) ||
    /^`?read_runtime_logs`?(?:\s*\(|\s+(?:source|build[_\s-]*id|limit|minutes|severity|contains|includeText)\s*[:=]|\s*$)/iu.test(polite);
  const readVerb = /^(?:прочети|прочетеш|прочиташ|покажи|покажеш|провери|изброй|дай|виж|read|show|check|list|fetch|get)(?=\s|:)/iu;
  const recent = /^(?:последните|последни|най-новите|latest|last|recent)(?=\s)/iu;
  if (!directInvoke && !readVerb.test(polite) && !recent.test(polite)) return null;
  const target = polite.replace(readVerb, "").replace(/^[:\s]+/u, "")
    .replace(/^(?:(?:ми|ме|me|the|само|just|only)\s+)*/iu, "")
    .replace(/^(?:(?:последните|последни|най-новите|реалните|latest|last|recent|actual)\s+)?(?:[+-]?\d+(?:[.,]\d+)?\s+)?/iu, "");
  const logNoun = "(?:лог(?:овете|ове|а|ът|и)?|logs?|log\\s+entries|запис(?:ите|а|и)?|entries|records)";
  const object = new RegExp(`^(?:(?:cloud\\s*(?:build|run)|runtime|server|backend|сървърн(?:ите|и)|бекенд)\\s+)?${logNoun}(?![\\p{L}\\p{N}_])`, "iu");
  if (!directInvoke && !object.test(target)) return null;
  // The filter text is data and may itself contain a word such as 'file'.
  // Do not mistake it for an instruction, but never let unparsed filter data
  // help qualify the preceding object as a real log read.
  const intentText = text.replace(/\bcontains\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^,;)\r\n]*)/giu, "contains=<filter>");
  if (/[|„“«»]/u.test(intentText) || /["'`]\s*(?:прочети|покажи|read\s+|show\s+)/iu.test(intentText) ||
      /(?:пример|example|цитирай|quote|инструкция|instruction|как\s+да|how\s+to|какво\s+означава|what\s+does.+mean|озаглавен|заглавие|\btitled\b|\bsubject\b)/iu.test(intentText) ||
      /(?<![\p{L}\p{N}_])(?:файл(?:а|ът|ове|овете)?|документ(?:а|ът|и|ите)?|имейл(?:а|ът|и|ите)?|писм(?:о|ото|а|ата)|file(?:s)?|document(?:s)?|e-?mail(?:s)?|attachment(?:s)?)(?![\p{L}\p{N}_])/iu.test(intentText) ||
      /(?:не\s+(?:чети|прочитай|показвай)|не\s+(?:извиквай|използвай)\s+(?:read_runtime_logs|инструмент(?:а|ът)?\s+read_runtime_logs)|do\s+not\s+(?:read|show)|don't\s+(?:read|show)|(?:do\s+not|don't)\s+(?:call|use)\s+read_runtime_logs)/iu.test(intentText) ||
      /(?:как\s+(?:работи|да\s+прочета)|какво\s+е|what\s+is|how\s+(?:does|to))/iu.test(intentText)) return null;
  const named = /\bread_runtime_logs\b/iu.test(intentText);
  const build = /(?:cloud\s*build|source\s*=\s*build|build\s*id|buildId)/iu.test(intentText);
  const runtime = /(?:cloud\s*run|source\s*=\s*runtime|runtime|server|сървър|бекенд)/iu.test(intentText);
  const foreignLogs = /(?:github|gitlab|actions|jenkins|локалн|local)/iu.test(intentText);
  const logs = /(?:\b(?:logs?|logging)\b|(?<!\p{L})лог(?:овете|ове|а|ът|и)?(?!\p{L}))/iu.test(intentText);
  if (!directInvoke && !(build || runtime || named || (logs && !foreignLogs))) return null;
  // Every explicit assignment must be represented even when malformed. A
  // missing/unknown value must not expand the query to a whole project.
  const fields = new Map();
  let invalidFilter = false;
  const assignment = /(?<![\p{L}\p{N}_-])(source|build[_\s-]*id|limit|minutes|severity|contains|includeText)\s*[:=]\s*/giu;
  const followingAssignment = /^(?:source|build[_\s-]*id|limit|minutes|severity|contains|includeText)\s*[:=]/iu;
  const suffix = /^(?:с\s+текст|без\s+текст|само\s+метаданни|with\s+text|no\s+text|metadata\s+only)(?:[.!?]|$)/iu;
  const literalSpans = [];
  let match;
  while ((match = assignment.exec(text)) !== null) {
    const key = match[1].toLowerCase().replace(/[_\s-]/gu, "");
    if (fields.has(key)) invalidFilter = true;
    const remainder = text.slice(match.index + match[0].length);
    // Quoted `contains` supports a complete multiword literal. Unclosed quotes
    // and unquoted trailing words must never truncate the filter silently.
    let value = "";
    let consumed = 0;
    if (/^["']/u.test(remainder)) {
      const quoted = remainder.match(/^(?:"([^"\r\n]*)"|'([^'\r\n]*)')/u);
      if (!quoted) invalidFilter = true;
      else {
        value = quoted[1] ?? quoted[2]; consumed = quoted[0].length;
        // The entire quoted value is data. Skip it before searching for the
        // next field so e.g. contains="severity: ERROR" never sets severity.
        const start = match.index + match[0].length;
        literalSpans.push([start, start + consumed]);
      }
    } else {
      const token = remainder.match(/^[^\s,;)]+/u);
      if (token) { value = token[0]; consumed = token[0].length; }
    }
    const tail = remainder.slice(consumed).trimStart();
    if (tail && !/^[)]/u.test(tail) && !followingAssignment.test(tail) && !suffix.test(tail)) {
      const afterDelimiter = /^[,;]/u.test(tail) ? tail.slice(1).trimStart() : null;
      if (afterDelimiter === null || (afterDelimiter && !followingAssignment.test(afterDelimiter) && !suffix.test(afterDelimiter) && !/^[)]/u.test(afterDelimiter))) invalidFilter = true;
    }
    fields.set(key, value);
    assignment.lastIndex = match.index + match[0].length + consumed;
  }
  // Likewise, don't interpret key-like text inside a consumed literal as an
  // unsupported scope/filter. Separate the quoted spans from the syntax.
  let outsideLiterals = text;
  for (const [start, end] of literalSpans.reverse()) {
    outsideLiterals = outsideLiterals.slice(0, start) + " ".repeat(end - start) + outsideLiterals.slice(end);
  }
  // Detect unsupported assigned parameters instead of silently ignoring them.
  for (const match of outsideLiterals.matchAll(/(?<![\p{L}\p{N}_-])([A-Za-z][A-Za-z0-9_-]*|build\s+id)\s*=/giu)) {
    if (!["source", "buildid", "limit", "minutes", "severity", "contains", "includetext"].includes(match[1].toLowerCase().replace(/[_\s-]/gu, ""))) invalidFilter = true;
  }
  if (/(?:\bproject(?:Id)?|\bservice(?:Name)?|\brevision(?:Id)?|\bfilter|\bpageToken)\s*[:=]/iu.test(outsideLiterals)) invalidFilter = true;
  const input = { source: fields.has("source") ? fields.get("source").toLowerCase() : (build ? "build" : "runtime") };
  if (fields.has("buildid")) input.buildId = fields.get("buildid");
  else {
    const id = intentText.match(/\bbuild[_\s-]*id\s+([^\s,;)]+)/iu);
    if (id) input.buildId = id[1].replace(/\.$/u, "");
    else if (/\bbuild[_\s-]*id(?:\s*[,;.)]|\s*$)/iu.test(intentText)) input.buildId = "";
  }
  const numberOf = (value) => /^\d+$/u.test(value) ? Number(value) : NaN;
  if (fields.has("limit")) input.limit = numberOf(fields.get("limit"));
  else {
    // "last 2 hours" selects a time window, not two entries. Only a
    // quantity immediately attached to log records can set the limit.
    const limit = intentText.match(/(?:последните|последни|най-новите|last|latest|recent)\s+([+-]?\d+(?:[.,]\d+)?)\s+(?:(?:cloud\s*(?:build|run)|runtime|server|backend|сървърн(?:ите|и)|бекенд)\s+)?(?:лог(?:овете|ове|а|ът|и)?|logs?|log\s+entries|запис(?:ите|а|и)?|entries|records)(?![\p{L}\p{N}_])/iu)?.[1];
    if (limit !== undefined) input.limit = numberOf(limit);
  }
  const minutes = intentText.match(/([+-]?\d+(?:[.,]\d+)?)\s*(?:минути|minutes|mins)(?=\s|[.,;)]|$)/iu)?.[1];
  const hours = intentText.match(/([+-]?\d+(?:[.,]\d+)?)\s*(?:часа|часове|hours|hrs)/iu)?.[1];
  const days = intentText.match(/([+-]?\d+(?:[.,]\d+)?)\s*(?:дни|days)/iu)?.[1];
  if (fields.has("minutes")) input.minutes = numberOf(fields.get("minutes"));
  else if (minutes !== undefined) input.minutes = numberOf(minutes);
  else if (hours !== undefined) input.minutes = numberOf(hours) * 60;
  else if (days !== undefined) input.minutes = numberOf(days) * 1440;
  if (fields.has("severity")) input.severity = fields.get("severity").toUpperCase();
  else {
    const severity = intentText.match(/\b(DEFAULT|INFO|WARNING|ERROR|DEBUG|NOTICE|CRITICAL|ALERT|EMERGENCY)\b/iu)?.[1];
    if (severity) input.severity = severity.toUpperCase();
  }
  if (fields.has("contains")) input.contains = fields.get("contains");
  if (invalidFilter) input.invalidFilter = true;
  // The concrete error/message is useful when explicitly asked for. Otherwise
  // the metadata-only receipt proves what the tool read without exposing a log body.
  input.includeText = /(?:с\s+текст|текст(?:а|ът|ове)?\s+на|причин(?:а|ата)|грешк(?:а|ата|и|ите)|with\s+text|error\s+message|log\s+messages|log\s+text)/iu.test(intentText)
    && !/(?:само\s+метаданни|без\s+текст|metadata\s+only|no\s+text)/iu.test(intentText);
  if (fields.has("includetext")) {
    const value = fields.get("includetext").toLowerCase();
    if (!["true", "false"].includes(value)) input.invalidFilter = true;
    else {
      if (value === "true" && /(?:само\s+метаданни|без\s+текст|metadata\s+only|no\s+text)/iu.test(intentText)) input.invalidFilter = true;
      input.includeText = value === "true";
    }
  }
  return { capability: RUNTIME_LOG_CAPABILITY, action: "infrastructure.read", message: original, input };
}
