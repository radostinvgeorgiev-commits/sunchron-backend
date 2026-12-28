import { filterCapabilityRequestsForIdentity } from "./memberCapabilityPolicy.js";
import { RUNTIME_LOG_CAPABILITY, validateRuntimeLogInput } from "./runtimeLogService.js";
import { orchestrateTask } from "./taskOrchestratorService.js";
import { AVATAR_CORE_CONTRACT } from "../config/avatarCoreContract.js";

// One typed, non-model decision for existing direct reads. This is not a
// second planner: parsers are the same narrowly approved current-turn ones
// already used by the chat; anything else belongs to the existing planner.
const DIRECT_PROJECT_READS = new Set([
  "code.read", "code.task-status", "code.copilot-task-status",
  "infrastructure.googlecloud.read", RUNTIME_LOG_CAPABILITY,
]);

export const isDirectProjectReadCapability = capability => DIRECT_PROJECT_READS.has(capability);
const directPolicy = AVATAR_CORE_CONTRACT.directReadPolicy;
const issued = new WeakSet();
const checked = new WeakMap();
const executed = new WeakSet();
function decision(kind, fields = {}) {
  const value = Object.freeze({
    kind, contractVersion: AVATAR_CORE_CONTRACT.version,
    ...(kind === "conversation" ? {} : { policy: directPolicy }),
    ...fields,
  });
  issued.add(value);
  return value;
}

export function resolveDirectReadIntent({
  message, image, rewrite, councilIntentId,
  detectFramedLog, detectProjectReads, detectLog, noToolBoundary,
  declinedLocalRead, detectLocalRead,
}) {
  if (image || councilIntentId) return decision("conversation");
  // Preserve the established standalone log path (including its original
  // retry semantics); the other direct recognizers require a current turn.
  const frame = !rewrite ? detectFramedLog(message) : null;
  if (frame?.invalid) return decision("invalid", { code: "RUNTIME_LOGS_INVALID_FILTER" });
  const noTools = noToolBoundary(message);
  const log = !noTools ? detectLog(message) : null;
  const project = !rewrite && !noTools ? detectProjectReads(message) : [];
  const requests = project.length ? project : log ? [log] : [];
  if (requests.length) {
    // Defense in depth: no future detector can accidentally authorize a
    // write or an unrelated capability through this noncharging executor.
    if (requests.some(({ capability }) => !DIRECT_PROJECT_READS.has(capability)))
      return decision("invalid", { code: "DIRECT_READ_INVALID" });
    return decision("owner-project-read", {
      target: "capability-plan",
      scope: "owner-work-center",
      requests: Object.freeze(requests.map(request => Object.freeze({ ...request }))),
      readingLogs: requests.some(({ capability }) => capability === RUNTIME_LOG_CAPABILITY),
    });
  }
  if (rewrite) return decision("conversation");
  if (declinedLocalRead(message)) return decision("declined-personal-read");
  if (noTools) return decision("conversation");
  const local = detectLocalRead(message);
  if (local === "todos.read") return decision("personal-local-read", {
    target: "capability-plan", scope: "own-account", local,
    requests: Object.freeze([Object.freeze({ capability: local, action: local, message })]),
  });
  // The Librarian is an existing special local adapter, not an unrestricted
  // memory capability. Its transient receipt-only renderer stays intact.
  if (local === "librarian") return decision("personal-local-read", {
    target: "librarian", scope: "own-account", local,
    requests: Object.freeze([Object.freeze({ capability: "memory.read" })]),
  });
  return decision("conversation");
}

export function authorizeDirectRead(intent, { ownerId, toolIdentity, ownerToolsAllowed, isOwnerAccount, workCenter }) {
  if (!issued.has(intent)) return { allowed: false, status: 400, code: "DIRECT_READ_INVALID" };
  if (intent.kind === "owner-project-read") {
    if (ownerToolsAllowed && workCenter && ownerId && toolIdentity?.role === "owner") return { allowed: true };
    if (isOwnerAccount && !workCenter) return { allowed: false, redirectOwner: true };
    return { allowed: false, status: 403, code: intent.readingLogs ? "RUNTIME_LOGS_FORBIDDEN" : "OWNER_WORK_CENTER_REQUIRED" };
  }
  if (intent.kind === "personal-local-read") {
    if (ownerId && filterCapabilityRequestsForIdentity(intent.requests, toolIdentity).length === intent.requests.length)
      return { allowed: true };
    return { allowed: false, status: 403, code: "PERSONAL_READ_FORBIDDEN" };
  }
  return { allowed: false, status: 400, code: "DIRECT_READ_INVALID" };
}

export function validateDirectReadInput(intent) {
  for (const read of intent.requests || []) {
    if (read.capability === RUNTIME_LOG_CAPABILITY) validateRuntimeLogInput(read.input);
  }
}

// Memory (including Librarian) is intentionally always on; other direct
// reads consult the same tool-switch service once, fail closed on outage.
export async function inspectDirectReadSwitches(intent, authorization, readOff) {
  if (!issued.has(intent) || executed.has(intent) || !["owner-project-read", "personal-local-read"].includes(intent.kind))
    return { allowed: false, status: 400, code: "DIRECT_READ_INVALID" };
  const access = authorizeDirectRead(intent, authorization);
  if (!access.allowed) return access;
  checked.delete(intent);
  if (intent.target !== "librarian") {
    const off = await readOff();
    if (off.unavailable) return { allowed: false, status: 503, code: "TOOL_SWITCH_UNAVAILABLE" };
    const blocked = intent.requests.find(({ capability }) => off.has(capability));
    if (blocked) return { allowed: false, status: 403, code: "TOOL_SWITCHED_OFF", capability: blocked.capability };
  }
  // An in-process, current-turn decision remembers that real, existing
  // account/switch check. This is not a permission grant or stored token.
  checked.set(intent, { ownerId: authorization.ownerId, toolIdentity: authorization.toolIdentity });
  return { allowed: true };
}

function consumeDecision(intent, authorization, target) {
  if (!issued.has(intent) || executed.has(intent) || intent.target !== target || intent.policy !== directPolicy)
    throw new TypeError("DIRECT_READ_INVALID");
  const check = checked.get(intent);
  if (!authorization || !authorizeDirectRead(intent, authorization).allowed ||
      check?.ownerId !== authorization.ownerId || check?.toolIdentity !== authorization.toolIdentity)
    throw new TypeError("DIRECT_READ_FORBIDDEN");
  validateDirectReadInput(intent);
  // Consume before executing. An uncertain failure is not permission to
  // replay the same decision; a new explicit turn gets a fresh decision.
  checked.delete(intent);
  executed.add(intent);
}

export function executeDirectLibrarianRead(intent, { authorization, review }) {
  consumeDecision(intent, authorization, "librarian");
  return review(authorization.ownerId);
}

// The two capability-based direct paths share the real existing task
// orchestrator/engine with planning disabled. No durable task is created by
// this read, and no new provider or billing reservation is introduced.
export function executeDirectReadPlan(intent, { message, executionContext, executeFn, audit, authorization }) {
  if (!authorization || executionContext.ownerId !== authorization.ownerId ||
      executionContext.identity !== authorization.toolIdentity)
    throw new TypeError("DIRECT_READ_FORBIDDEN");
  consumeDecision(intent, authorization, "capability-plan");
  const allowed = intent.scope === "owner-work-center" ? DIRECT_PROJECT_READS : new Set(["todos.read"]);
  if (!intent.requests.length || intent.requests.some(({ capability }) => !allowed.has(capability)))
    throw new TypeError("DIRECT_READ_INVALID");
  return orchestrateTask({
    message,
    fallbackRequests: intent.requests,
    planningAllowed: false,
    executeFn,
    executionContext,
    audit,
  });
}
