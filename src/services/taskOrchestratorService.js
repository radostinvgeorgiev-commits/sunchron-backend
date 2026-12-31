import { RUNTIME_LOG_CAPABILITY } from "./runtimeLogService.js";
import {
  planCapabilities,
  shouldUseAgentPlanner,
} from "./agentPlannerService.js";
import { executeTaskPlan } from "./taskExecutionService.js";

function identity(value) {
  return value;
}

export function mergeOrchestratorRequests(
  fallbackRequests = [],
  plannedRequests = [],
) {
  const fallback = Array.isArray(fallbackRequests) ? fallbackRequests : [];
  const planned = Array.isArray(plannedRequests) ? plannedRequests : [];
  const merged = [...fallback];
  const fallbackCapabilities = new Set(
    fallback.map(({ capability }) => capability).filter(Boolean),
  );
  const seen = new Set(
    merged.map(
      ({ capability, message, scope }) =>
        `${capability || ""}\u0000${message || ""}\u0000${scope || ""}`,
    ),
  );

  for (const request of planned) {
    if (!request?.capability || fallbackCapabilities.has(request.capability)) {
      continue;
    }
    const key = `${request.capability}\u0000${request.message || ""}\u0000${request.scope || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(request);
  }
  return merged;
}

// One bounded, owner code.read acceptance receipt. The caller only exposes
// this for an authorized owner project read. It contains no prompts, paths,
// arguments, identities, or tool content; provider-reported is not proof of
// model identity beyond what the upstream response declares.
export function buildCodeReadExecutionReceipt(execution, { origin = "routing_or_unknown", planner = { status: "not_used" } } = {}) {
  const item = execution?.results?.length === 1 ? execution.results[0] : null;
  if (item?.request?.capability !== "code.read" || typeof execution?.task?.id !== "string") return null;
  const rawModel = planner.reportedModel;
  const reportedModel = typeof rawModel === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/u.test(rawModel) ? rawModel : null;
  const provider = ["vertex-gemini", "gemini", "openai", "grok", "groq", "vertex-open", "claude"].includes(planner.provider) ? planner.provider : null;
  return Object.freeze({
    version: 1,
    taskId: execution.task.id,
    capability: "code.read",
    origin: ["direct", "preplanner_fallback", "capability_planner"].includes(origin) ? origin : "routing_or_unknown",
    planner: Object.freeze({
      status: ["not_used", "completed", "failed"].includes(planner.status) ? planner.status : "unknown",
      provider,
      reportedModel: provider ? reportedModel : null,
      modelReported: Boolean(provider && reportedModel),
      adapterAttempts: Number.isInteger(planner.adapterAttempts) && planner.adapterAttempts >= 1 && planner.adapterAttempts <= 4 ? planner.adapterAttempts : null,
    }),
    tool: item.status === "fulfilled" && item.result?.tool?.id === "github-read" ? "github-read" : null,
    outcome: item.status !== "fulfilled" ? "failed" : item.result?.requiresConfirmation === true ? "waiting_confirmation" : "completed",
  });
}

export async function orchestrateTask({
  message,
  fallbackRequests = [],
  planningAllowed = false,
  plannerContext = {},
  planFn = planCapabilities,
  shouldPlanFn = shouldUseAgentPlanner,
  normalizeRequests = identity,
  routeRequests = identity,
  executeFn,
  executionContext = {},
  notify,
  audit,
  onPlannerError,
  onPlan,
} = {}) {
  const fallback = normalizeRequests(fallbackRequests);
  let requests = fallback;
  let plannerUsed = false;
  let plannerErrorCode = null;
  let plannerAttempted = false;
  let plannerMetadata = null;
  const origins = new WeakMap();
  for (const item of fallback) if (item && typeof item === "object") origins.set(item, "preplanner_fallback");

  notify?.({
    status: "planning",
    message: "Проверявам задачата и избирам нужните инструменти…",
  });

  // An explicit log query already carries its exact source, ID and limit.
  // A second AI plan could broaden it into diagnostics or a different read.
  if (planningAllowed && !fallback.some(({ capability }) => capability === RUNTIME_LOG_CAPABILITY) && shouldPlanFn(message, fallback)) {
    plannerAttempted = true;
    try {
      const planned = normalizeRequests(
        await planFn({ ...plannerContext, message, onPlannerReceipt: (meta) => { plannerMetadata = meta; } }),
      );
      requests = mergeOrchestratorRequests(fallback, planned);
      // Record only distinct planner objects surviving the merge. A fallback
      // that independently selected the same capability retains its origin.
      for (const item of requests) if (item && typeof item === "object" && !origins.has(item)) origins.set(item, "capability_planner");
      plannerUsed = true;
    } catch (error) {
      plannerErrorCode = error?.code || "TASK_PLANNER_FAILED";
      onPlannerError?.(error);
      requests = fallback;
    }
  }

  requests = normalizeRequests(routeRequests(requests));
  let taskRunContext = null;
  if (typeof onPlan === "function") {
    try {
      taskRunContext =
        (await onPlan({
          message,
          requests: Object.freeze([...requests]),
          plannerUsed,
          plannerErrorCode,
        })) || null;
    } catch (error) {
      onPlannerError?.(error);
    }
  }
  const execution = await executeTaskPlan({
    message,
    requests,
    executeFn,
    executionContext,
    notify,
    audit,
  });

  const firstResult = execution.results[0];
  const receipt = buildCodeReadExecutionReceipt(execution, {
    origin: firstResult?.request && origins.get(firstResult.request),
    planner: plannerUsed ? { ...plannerMetadata, status: "completed" } : { status: plannerAttempted ? "failed" : "not_used" },
  });
  return Object.freeze({
    ...execution,
    requests: Object.freeze([...requests]),
    plannerUsed,
    plannerErrorCode,
    ...(taskRunContext && typeof taskRunContext === "object"
      ? taskRunContext
      : {}),
    ...(receipt ? { executionReceipt: receipt } : {}),
  });
}
