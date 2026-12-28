// Fixed, read-only pilot: the model cannot choose the scope, capability list,
// evidence or wording of an improvement. This module never executes a tool.
const PERSONAL = new Set(["files.read", "files.search", "calendar.read", "contacts.read", "todos.read", "web.search", "weather.read"]);
const OWNER = new Set(["code.read", "code.search", "commit.read", "issues.read", "pull-requests.read", "actions.read"]);
// Only errors with unambiguous transport semantics. Generic execution/API
// errors can hide denied access, invalid input, or missing user consent.
const TRANSIENT_READ_FAILURES = new Map([
  ["weather.read", new Set(["UPSTREAM_TIMEOUT", "UPSTREAM_UNAVAILABLE"])],
  ...[...OWNER].map((capability) => [capability, new Set(["GITHUB_TIMEOUT", "GITHUB_UNAVAILABLE"])]),
]);
const WINDOW_MS = 30 * 86_400_000;
const MIN_RUNS = 3;

export function learningSignal(outcome, lane) {
  if (!["personal", "owner-review"].includes(lane) || outcome?.verified !== true ||
      !["completed", "failed"].includes(outcome.resultStatus) ||
      outcome.lesson?.inboxStatus === "excluded-sensitive") return null;
  const steps = outcome.evidence?.steps;
  // A single real capability avoids inferring causality from multi-step tasks.
  if (!Array.isArray(steps) || steps.length !== 1) return null;
  const { capability, status, tool, error } = steps[0];
  const technical = OWNER.has(capability);
  if (!(PERSONAL.has(capability) || (technical && lane === "owner-review")) ||
      status !== outcome.resultStatus) return null;
  if (status === "completed" && !tool) return null;
  // A policy denial or missing consent is not a failure to optimize away.
  if (status === "failed" && !TRANSIENT_READ_FAILURES.get(capability)?.has(error)) return null;
  return { lane, capability, status, technical };
}

export function proposeRepeatedOutcome({ runs, currentRunId, signal, projectId, now }) {
  if (!signal || !Number.isFinite(now)) return null;
  const key = `${signal.lane}:${signal.capability}:${signal.status}`;
  // A dismissed or approved proposal remains a reviewed pattern, even if its
  // historical run is later resumed or falls outside the evidence window.
  if ((runs || []).some((run) => (run.projectId || "") === (projectId || "") &&
      run.outcomes?.some((outcome) => outcome.learningProposal?.key === key))) return null;
  const relevant = [];
  const seen = new Set();
  for (const run of runs || []) {
    if ((run.projectId || "") !== (projectId || "") || seen.has(run.id)) continue;
    // Keep at most one latest eligible outcome from each distinct run. An
    // untrusted/client-authored later outcome cannot count as runtime evidence.
    const outcome = run.latestVerifiedOutcome;
    const candidate = outcome?.learningSignal;
    const validated = learningSignal(outcome, candidate?.lane);
    if (!candidate || !validated || run.status !== outcome.resultStatus ||
        candidate.lane !== signal.lane || candidate.capability !== signal.capability ||
        candidate.status !== validated.status || candidate.capability !== validated.capability ||
        candidate.technical !== validated.technical) continue;
    seen.add(run.id);
    const time = Date.parse(outcome.verifiedAt);
    if (!Number.isFinite(time) || time > now || now - time > WINDOW_MS) continue;
    relevant.push({ run, outcome, candidate, time });
  }
  relevant.sort((a, b) => b.time - a.time || a.run.id.localeCompare(b.run.id));
  const recent = relevant.slice(0, MIN_RUNS);
  if (recent.length < MIN_RUNS || !recent.some(({ run }) => run.id === currentRunId) ||
      recent.some(({ candidate }) => candidate.status !== signal.status)) return null;
  const action = signal.status === "completed"
    ? "Запази успешния начин на проверка при сходна задача; потвърждавай всеки нов резултат отделно."
    : "Провери връзката, наличните права и доказателството за резултата; не заобикаляй разрешенията и не повтаряй автоматично.";
  const fact = signal.technical
    ? `Предложение за технически преглед (само чернова): ${signal.capability}. ${action} Не променяй код, настройки или продукция.`
    : `Предложение за личен работен процес: ${signal.capability}. ${action}`;
  return {
    key,
    fact,
    reason: `Три различни задачи с еднакъв проверен резултат през последните 30 дни (${signal.status}). Това е предположение за подобрение, не ново правило. Изисква изричен преглед.`,
    sourceRefs: recent.flatMap(({ run, outcome }) => [
      { type: "task-run", id: run.id },
      { type: "task-outcome", id: outcome.id },
    ]),
  };
}
