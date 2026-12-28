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

function observedCapability(capability, lane) {
  return ["personal", "owner-review"].includes(lane) &&
    (PERSONAL.has(capability) || (lane === "owner-review" && OWNER.has(capability)));
}

// Only the authenticated server finalizer supplies lane and verification.
// Retain fixed allowlisted capability names, not reasons, payloads, or user
// text. Any later checkpoint on a known run invalidates its old evidence;
// it may make a barrier but cannot turn public claims into evidence.
export function observeLearningCheckpoint(previous, { lane, verification, at, outcome = null } = {}) {
  const markers = new Map();
  for (const marker of Array.isArray(previous) ? previous : []) {
    if (observedCapability(marker?.capability, marker?.lane)) {
      markers.set(`${marker.lane}:${marker.capability}`, {
        lane: marker.lane, capability: marker.capability, at, outcomeId: null,
      });
    }
  }
  const eligible = learningSignal(outcome, lane);
  for (const step of Array.isArray(verification) ? verification : []) {
    const capability = step?.capability;
    if (!observedCapability(capability, lane)) continue;
    markers.set(`${lane}:${capability}`, {
      lane, capability, at,
      outcomeId: eligible?.capability === capability ? outcome.id : null,
    });
  }
  return [...markers.values()];
}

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
    const marker = run.learningObservations?.find((item) =>
      item.lane === signal.lane && item.capability === signal.capability);
    if (!marker) continue;
    seen.add(run.id);
    const time = Date.parse(marker.at);
    if (!Number.isFinite(time) || time > now) return null;
    if (now - time > WINDOW_MS) continue;
    const outcome = run.latestVerifiedOutcome;
    const candidate = outcome?.learningSignal;
    const validated = learningSignal(outcome, candidate?.lane);
    // Ineligible outcomes still occupy their chronological position. Only
    // an exact verified receipt linked by the last trusted marker can count.
    // Unknown, sensitive, partial or resumed runs are barriers, never evidence.
    const qualifies = marker.outcomeId && marker.outcomeId === outcome?.id &&
      marker.at === outcome?.verifiedAt && candidate && validated &&
      run.status === outcome.resultStatus && candidate.lane === signal.lane &&
      candidate.capability === signal.capability && candidate.status === validated.status &&
      candidate.capability === validated.capability && candidate.technical === validated.technical;
    relevant.push({ run, outcome, candidate: qualifies ? candidate : null, time });
  }
  // With equal timestamps, a barrier or contrary eligible result wins
  // over a matching receipt instead of guessing its chronological order.
  relevant.sort((a, b) => b.time - a.time ||
    Number(a.candidate?.status === signal.status) - Number(b.candidate?.status === signal.status) ||
    a.run.id.localeCompare(b.run.id));
  const recent = relevant.slice(0, MIN_RUNS);
  if (recent.length < MIN_RUNS || !recent.some(({ run }) => run.id === currentRunId) ||
      recent.some(({ candidate }) => !candidate || candidate.status !== signal.status)) return null;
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
