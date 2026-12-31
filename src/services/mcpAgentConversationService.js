import { copilotExistingIssueIntent } from "./copilotIssueIntent.js";
import { detectRuntimeLogRequest, mentionsRuntimeLogs } from "./runtimeLogIntent.js";
import { RUNTIME_LOG_CAPABILITY, RuntimeLogError } from "./runtimeLogService.js";
import { isVertexAiConfigured } from "./vertexAiGeminiService.js";
import { randomUUID } from "node:crypto";

import {
  buildAvatarMessages,
  buildCapabilityReplies,
  detectCapabilityRequests,
  readPlainWordsPlan,
  withPlainWordsRequests,
} from "../routes/chat.js";
import {
  listConversationMessages,
  listProfileMemories,
  saveConversationTurn,
} from "./memoryService.js";
import {
  getConfiguredAiProvider,
  isAiProviderConfigured,
  requestAiText,
} from "./novariumService.js";

// The agent's own model answers first. If its provider is down (Gemini 503,
// a timeout), the site default answers instead of failing the whole turn,
// the same way the site chat does.
export async function askWithFallback(askAi, request, env = process.env) {
  try {
    return await askAi(request);
  } catch (error) {
    // A free-only model never gets a paid stand-in.
    if (FREE_ONLY_PROVIDERS.has(request.provider)) throw error;
    const fallback = getConfiguredAiProvider(env);
    if (!fallback || fallback === request.provider || !isAiProviderConfigured(fallback, env)) {
      throw error;
    }
    console.error(`[MCP chat] ${request.provider || "default"} failed; answering with ${fallback}`);
    return askAi({ ...request, provider: fallback, model: undefined });
  }
}
import { FREE_ONLY_PROVIDERS } from "./freeOnlyTurn.js";
import { withGmailTurnScope } from "./gmailRetentionService.js";
import { logSafeError } from "../utils/safeLogging.js";
import { loadWorkspaceState } from "./workspaceStateService.js";
import {
  planCapabilities,
  shouldUseAgentPlanner,
} from "./agentPlannerService.js";
import {
  canPlanCapabilities,
  filterCapabilityRequestsForIdentity,
  isMemberOwnGoogleWrite,
} from "./memberCapabilityPolicy.js";
import { orchestrateTask } from "./taskOrchestratorService.js";
import { getToolSwitchService } from "./toolSwitchService.js";
import { executeCapability } from "../tools/capabilityEngine.js";
import {
  hasExplicitNoAdditionalToolsBoundary,
  hasExplicitNoToolBoundary,
  routeSelectedWorkAgentCapabilities,
  resolveWorkAgentModel,
  resolveWorkAgentProvider,
  sanitizeWorkContext,
} from "./workModeService.js";
import { getLatestGoogleSessionId, latestMainSessionFor } from "./googleDriveService.js";
import { getImageGenerationService, ImageGenerationError } from "./imageGenerationService.js";
import { publicAiBudgetContext } from "./publicAiBudget.js";
import { ProductError } from "./productPlansService.js";
import { getLatestAuthorizedGitHubSession } from "./githubOAuthService.js";
import { recordAuditEvent } from "./permissionService.js";
import { createTaskConfirmation } from "./confirmationService.js";
import {
  confirmTaskWrite,
  extractTaskConfirmationId,
} from "./taskConfirmationService.js";

const MAX_MESSAGE_LENGTH = 6_000;
const GOOGLE_CAPABILITY = /^(?:mail|calendar|files|contacts|youtube)\./u;
const MAX_SESSION_QUESTIONS = 10;
const SAFE_ID_PATTERN = /^[a-z0-9:_-]+$/iu;
const BRIDGE_BOUNDARY = [
  "[MCP МОСТ — ПРОВЕРЕН ИНСТРУМЕНТАЛЕН РЕЖИМ]",
  "Заявките за инструменти се изпълняват само през проверения capability engine на NovariumAI.",
  "Read-only проверките могат да се изпълнят и да върнат реален резултат.",
  "Записите, изпращанията и инфраструктурните промени никога не се изпълняват директно: подготви точните операции за текущата задача и изчакай едно owner потвърждение за тази задача.",
  "Не изпълнявай shell команди, произволни URL адреси или действия извън регистрираните инструменти; не показвай secrets.",
  "Не твърди, че промяна е извършена без потвърден резултат от инструмента.",
  "[КРАЙ НА MCP ГРАНИЦАТА]",
].join("\n");

export class McpAgentConversationError extends Error {
  constructor(message, code = "MCP_AGENT_CONVERSATION_ERROR", status = 400) {
    super(message);
    this.name = "McpAgentConversationError";
    this.code = code;
    this.status = status;
  }
}

function cleanRequiredText(value, maxLength, label) {
  if (typeof value !== "string" || !value.trim()) {
    throw new McpAgentConversationError(`Липсва ${label}.`, -32602);
  }
  const clean = value.trim();
  if (clean.length > maxLength) {
    throw new McpAgentConversationError(`${label} е прекалено дълго.`, -32602);
  }
  return clean;
}

function cleanOptionalId(value, maxLength, label) {
  if (value === undefined || value === null || value === "") return "";
  const clean = cleanRequiredText(value, maxLength, label);
  if (!SAFE_ID_PATTERN.test(clean)) {
    throw new McpAgentConversationError(`Невалидно ${label}.`, -32602);
  }
  return clean;
}

function resolveSelection(state, projectId, agentId) {
  const selectedProjectId = projectId || state.activeProjectId;
  const selectedAgentId = agentId || state.activeAgentId;
  const project = state.projects.find((item) => item.id === selectedProjectId);
  const agent = state.agents.find((item) => item.id === selectedAgentId);

  if (!project) {
    throw new McpAgentConversationError(
      "Проектът не принадлежи на този профил.",
      -32602,
    );
  }
  if (!agent) {
    throw new McpAgentConversationError(
      "Агентът не принадлежи на този профил.",
      -32602,
    );
  }
  if (agent.engine !== "novarium") {
    throw new McpAgentConversationError(
      "Този MCP инструмент разговаря само с NovariumAI. Кодовият агент (Claude) остава отделен изолиран изпълнител.",
      -32602,
    );
  }
  return { project, agent };
}

function bridgeIdentity(identity) {
  const role = identity?.role === "owner" ? "owner" : "member";
  return {
    role,
    displayName:
      typeof identity?.displayName === "string" && identity.displayName.trim()
        ? identity.displayName.trim()
        : role === "owner"
          ? "Радко"
          : "Потребител",
  };
}

// The answer goes back even when the turn cannot be saved, as in the site
// chat: a picture already drawn or a confirmed step already done is not
// turned into an error that invites doing it again. A turn whose Gmail end
// could not be checked is never saved (CONVERSATION_HISTORY_UNREAD in
// memoryService.js); then, as on any other failure, the reply says
// conversationPersisted: false.
async function saveTurnBestEffort(saveTurn, sessionId, message, response, ownerId) {
  try {
    await saveTurn(sessionId, message, response, ownerId);
    return true;
  } catch (error) {
    logSafeError("[MCP agent] Turn not saved", error);
    return false;
  }
}

function persistence(saved) {
  return saved
    ? { conversationPersisted: true }
    : { conversationPersisted: false, warningCode: "CONVERSATION_NOT_SAVED" };
}

// A connector turn that reads the person's Gmail is saved with the same
// 30-day limit as the site chat (gmailRetentionService.js).
export function sendMcpAgentMessage(input, dependencies) {
  return withGmailTurnScope(() => sendMcpAgentMessageInScope(input, dependencies));
}

async function sendMcpAgentMessageInScope(
  { ownerId, message, sessionId, projectId, agentId, identity },
  {
    loadWorkspace = loadWorkspaceState,
    listMemories = listProfileMemories,
    listMessages = listConversationMessages,
    askAi = requestAiText,
    saveTurn = saveConversationTurn,
    createSessionId = () => `mcp-${randomUUID()}`,
    runTask = orchestrateTask,
    execute = executeCapability,
    plan = planCapabilities,
    shouldPlan = shouldUseAgentPlanner,
    getGoogleSession = getLatestGoogleSessionId,
    getOwnGoogleSession = latestMainSessionFor,
    drawImage = (prompt) => getImageGenerationService().generate(prompt),
    getGitHubSession = getLatestAuthorizedGitHubSession,
    readWords = readPlainWordsPlan,
    auditTask = (event) =>
      recordAuditEvent({ actor: "novarium-avatar", ...event }),
    // What the person turned off with „Разкачи“ in „Инструменти“.
    readCapabilitiesOff = (id) => getToolSwitchService().capabilitiesOff(id),
  } = {},
) {
  const cleanOwnerId = cleanRequiredText(ownerId, 200, "проверен профил");
  const cleanMessage = cleanRequiredText(
    message,
    MAX_MESSAGE_LENGTH,
    "съобщение",
  );
  const cleanSessionId =
    cleanOptionalId(sessionId, 160, "sessionId") || createSessionId();
  const cleanProjectId = cleanOptionalId(projectId, 80, "projectId");
  const cleanAgentId = cleanOptionalId(agentId, 80, "agentId");

  const workspace = await loadWorkspace(cleanOwnerId);
  const { project, agent } = resolveSelection(
    workspace.state,
    cleanProjectId,
    cleanAgentId,
  );
  const [memories, history] = await Promise.all([
    listMemories({ ownerId: cleanOwnerId }),
    listMessages(cleanSessionId, undefined, cleanOwnerId),
  ]);
  const previousQuestions = history.filter(
    (item) => item?.role === "user",
  ).length;
  if (previousQuestions >= MAX_SESSION_QUESTIONS) {
    throw new McpAgentConversationError(
      "Тази MCP сесия достигна лимита от 10 въпроса. Започни нова нишка без sessionId.",
      -32602,
    );
  }
  const workContext = {
    project,
    agent,
  };
  const sanitizedWorkContext = sanitizeWorkContext(workContext) || workContext;
  const safeIdentity = identity || {
    role: "member",
    displayName: "Потребител",
  };
  // Chat-only OAuth does not authorize an external GitHub write. The
  // numbered assignment route reuses the already-defined github.write scope.
  const existingIssueIntent = copilotExistingIssueIntent(cleanMessage);
  if (existingIssueIntent?.kind === "existing" &&
      (safeIdentity.role !== "owner" || !Array.isArray(safeIdentity.scopes) ||
        !safeIdentity.scopes.includes("synchron:github.write"))) {
    throw new McpAgentConversationError(
      "Възлагането на съществуващ Issue изисква проверен собственик и разрешение github.write.",
      -32003,
    );
  }
  const runtimeLogRequest = !hasExplicitNoToolBoundary(cleanMessage) && detectRuntimeLogRequest(cleanMessage);
  if (runtimeLogRequest && (safeIdentity.role !== "owner" ||
      (safeIdentity.mode !== "legacy-static-bearer" && !(Array.isArray(safeIdentity.scopes) && safeIdentity.scopes.includes("synchron:audit.read"))))) {
    throw new RuntimeLogError("Логовете изискват собственик и разрешение audit.read.", 403, "RUNTIME_LOGS_FORBIDDEN");
  }
  const noToolBoundary =
    hasExplicitNoToolBoundary(cleanMessage) ||
    (!runtimeLogRequest && hasExplicitNoAdditionalToolsBoundary(cleanMessage));
  const taskConfirmationId = extractTaskConfirmationId(cleanMessage);
  // What the person turned off with „Разкачи“ in „Инструменти“: read first,
  // so the words below never ask about such a tool, nothing plans it, and a
  // confirmed task with a step on it does not run.
  const capabilitiesOff = noToolBoundary ? null : await readCapabilitiesOff(cleanOwnerId);
  if (runtimeLogRequest && capabilitiesOff?.has?.(RUNTIME_LOG_CAPABILITY)) {
    throw new RuntimeLogError("read_runtime_logs не е достъпен в „Инструменти“.", 403, "RUNTIME_LOGS_FORBIDDEN");
  }
  // Mail in the person's own words („каво имам в пошата“, „прати мейл до мен
  // …“), read the same way as in the site chat (item 3). Here a write is
  // still only prepared: it runs after the owner's exact confirmation.
  const plainWordsPlan =
    noToolBoundary || runtimeLogRequest || taskConfirmationId || !canPlanCapabilities(safeIdentity)
      ? Object.freeze({ type: "none" })
      : await readWords({
          message: cleanMessage,
          turns: history,
          apiKey: process.env.OPENAI_API_KEY,
          capabilitiesOff,
        });
  if (plainWordsPlan.type === "ask") {
    const response = plainWordsPlan.text;
    const saved = await saveTurnBestEffort(saveTurn, cleanSessionId, cleanMessage, response, cleanOwnerId);
    return Object.freeze({
      sessionId: cleanSessionId,
      response,
      project: Object.freeze({ id: project.id, name: project.name }),
      agent: Object.freeze({
        id: agent.id,
        name: agent.name,
        role: agent.role,
      }),
      ...persistence(saved),
      capabilities: Object.freeze([]),
      task: null,
      plannerUsed: false,
      plannerErrorCode: null,
      externalActionsExecuted: false,
      codeChanged: false,
      turnNumber: previousQuestions + 1,
      turnsRemaining: MAX_SESSION_QUESTIONS - previousQuestions - 1,
    });
  }
  // „Нарисувай ми картинка …“ (item 3, Team 2's probes 12 to 14): the picture
  // is drawn now and comes back with the answer. A member's picture costs
  // their units, as on the site.
  const picture =
    plainWordsPlan.type === "media" ? plainWordsPlan.items.find((item) => item.kind === "image") : null;
  if (picture) {
    let response;
    let image = null;
    try {
      const made = await publicAiBudgetContext({ owner: safeIdentity }, null, () => drawImage(picture.prompt));
      const data = String(made?.image || "").match(/^data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+/=]+)$/u);
      if (!data) throw new ImageGenerationError("Картинката не стана. Опитай пак.");
      image = Object.freeze({ mimeType: data[1], data: data[2] });
      response = `Нарисувах картинката: ${picture.prompt}`;
    } catch (error) {
      response =
        error instanceof ImageGenerationError || error instanceof ProductError
          ? `Картинката не стана: ${error.message}`
          : "Картинката не стана. Опитай пак.";
    }
    const saved = await saveTurnBestEffort(saveTurn, cleanSessionId, cleanMessage, response, cleanOwnerId);
    return Object.freeze({
      sessionId: cleanSessionId,
      response,
      ...(image ? { image } : {}),
      project: Object.freeze({ id: project.id, name: project.name }),
      agent: Object.freeze({
        id: agent.id,
        name: agent.name,
        role: agent.role,
      }),
      ...persistence(saved),
      capabilities: Object.freeze(image ? ["image.generate"] : []),
      task: null,
      plannerUsed: false,
      plannerErrorCode: null,
      externalActionsExecuted: false,
      codeChanged: false,
      turnNumber: previousQuestions + 1,
      turnsRemaining: MAX_SESSION_QUESTIONS - previousQuestions - 1,
    });
  }
  const owner = safeIdentity?.role === "owner";
  // A member's own Google, here as on the site: only their own newest
  // connection, never the owner's (the open tree: each person's own branch,
  // without reach into anyone else's).
  let memberGoogleSessionId = null;
  if (!owner && !noToolBoundary && canPlanCapabilities(safeIdentity)) {
    try {
      memberGoogleSessionId = await getOwnGoogleSession({ ...safeIdentity, memoryOwnerId: cleanOwnerId });
    } catch {
      memberGoogleSessionId = null;
    }
  }
  const fallbackRequests = noToolBoundary
    ? []
    : filterCapabilityRequestsForIdentity(
        withPlainWordsRequests(
          plainWordsPlan,
          detectCapabilityRequests(cleanMessage),
        ),
        safeIdentity,
        { ownGoogle: Boolean(memberGoogleSessionId), capabilitiesOff },
      );
  const planningAllowed =
    !noToolBoundary &&
    !runtimeLogRequest &&
    existingIssueIntent?.kind !== "existing" &&
    plainWordsPlan.type !== "requests" &&
    canPlanCapabilities(safeIdentity) &&
    Boolean(process.env.OPENAI_API_KEY || process.env.GEMINI_API_KEY || isVertexAiConfigured());

  let googleSessionId = memberGoogleSessionId;
  let githubSession = null;
  // The person's own Google is opened when a request needs it, also when the
  // message does not name Google („какво ми е деня днес“ reads the calendar).
  if (
    owner &&
    (fallbackRequests.some((request) => GOOGLE_CAPABILITY.test(request?.capability || "")) ||
      /(?:google|drive|драйв|gmail|джимейл|календар|calendar|контакт)/iu.test(
        cleanMessage,
      ))
  ) {
    try {
      googleSessionId = await getGoogleSession();
    } catch {
      googleSessionId = null;
    }
  }
  if (
    safeIdentity?.role === "owner" &&
    (fallbackRequests.some(({ capability }) => capability === "code.copilot-task") ||
      /(?:github|ги[тд][\s-]*хъб|репозитор|хранилищ|код|branch|клон|commit|комит|pull\s*request|\bpr\b)/iu.test(cleanMessage))
  ) {
    try {
      githubSession = await getGitHubSession();
    } catch {
      githubSession = null;
    }
  }

  const writeScopedAudit = (event) =>
    auditTask({ ownerId: cleanOwnerId, ...event });

  if (taskConfirmationId) {
    // A member confirms only their own Google steps, with their own
    // connection, as in their own chat on the site.
    if (!owner && !memberGoogleSessionId) {
      throw new McpAgentConversationError(
        "Записващите действия са достъпни само за собственика.",
        -32003,
      );
    }
    if (owner && !githubSession) {
      try {
        githubSession = await getGitHubSession();
      } catch {
        githubSession = null;
      }
    }
    if (owner && !googleSessionId) {
      try {
        googleSessionId = await getGoogleSession();
      } catch {
        googleSessionId = null;
      }
    }
    const confirmed = await confirmTaskWrite({
      ownerId: cleanOwnerId,
      sessionId: cleanSessionId,
      // Its steps were prepared under the profile (executionContext below).
      itemSessionId: cleanOwnerId,
      taskConfirmationId,
      githubSessionId: githubSession?.id || null,
      googleSessionId,
      // A confirmation carries no „no tools“ words, so the switches are
      // always read for it.
      capabilitiesOff: capabilitiesOff ?? (await readCapabilitiesOff(cleanOwnerId)),
      ...(owner ? {} : { allowItem: (item) => isMemberOwnGoogleWrite(item.capability) }),
    });
    const response = `Потвърдената NovariumAI задача е изпълнена: ${confirmed.results.length} операции.`;
    const saved = await saveTurnBestEffort(saveTurn, cleanSessionId, cleanMessage, response, cleanOwnerId);
    return Object.freeze({
      sessionId: cleanSessionId,
      response,
      project: Object.freeze({ id: project.id, name: project.name }),
      agent: Object.freeze({
        id: agent.id,
        name: agent.name,
        role: agent.role,
      }),
      ...persistence(saved),
      capabilities: Object.freeze(
        confirmed.results.map((item) => item.capability).filter(Boolean),
      ),
      task: null,
      plannerUsed: false,
      plannerErrorCode: null,
      externalActionsExecuted: true,
      codeChanged: confirmed.results.some(
        (item) =>
          item.capability === "code.write" ||
          item.capability?.startsWith("github."),
      ),
      turnNumber: previousQuestions + 1,
      turnsRemaining: MAX_SESSION_QUESTIONS - previousQuestions - 1,
    });
  }

  const taskExecution = await runTask({
    message: cleanMessage,
    fallbackRequests,
    planningAllowed,
    plannerContext: { openAiApiKey: process.env.OPENAI_API_KEY },
    planFn: plan,
    shouldPlanFn: shouldPlan,
    normalizeRequests: (requests) =>
      filterCapabilityRequestsForIdentity(requests, safeIdentity, {
        ownGoogle: Boolean(memberGoogleSessionId),
        capabilitiesOff,
      }).filter(({ capability }) => (capability !== RUNTIME_LOG_CAPABILITY || Boolean(runtimeLogRequest)) &&
        (runtimeLogRequest || !mentionsRuntimeLogs(cleanMessage) || !["system.integrations.status", "infrastructure.googlecloud.read", "infrastructure.googlecloud.diagnostics.read"].includes(capability))),
    routeRequests: (requests) =>
      runtimeLogRequest ? requests : routeSelectedWorkAgentCapabilities(
        requests,
        sanitizedWorkContext,
        cleanMessage,
      ),
    executeFn: execute,
    executionContext: {
      googleSessionId,
      githubSessionId: githubSession?.id || null,
      githubSession,
      ownerId: cleanOwnerId,
      // MCP confirmations are scoped to the verified owner, while the
      // conversation history remains isolated by cleanSessionId.
      sessionId: cleanOwnerId,
      workContext: sanitizedWorkContext,
      identity: safeIdentity,
      mcpRequest: true,
      runtimeLogReadAuthorized: Boolean(runtimeLogRequest),
      prepareConfirmation: true,
      createTaskConfirmation: (options) =>
        createTaskConfirmation({
          ...options,
          ownerId: cleanOwnerId,
          sessionId: cleanSessionId,
        }),
    },
    audit: writeScopedAudit,
  });
  const capabilityResults = taskExecution?.results || [];
  const capabilityReplies = buildCapabilityReplies(
    capabilityResults,
    taskExecution?.taskConfirmation
      ? { taskConfirmation: taskExecution.taskConfirmation }
      : {},
  );
  const capabilityOutput = capabilityReplies.join("\n\n").trim();
  const input = buildAvatarMessages(
    memories,
    history,
    cleanMessage,
    bridgeIdentity(safeIdentity),
    { mode: "work", workContext: sanitizedWorkContext },
  ).map((item, index) =>
    index === 0
      ? { ...item, content: `${item.content}\n\n${BRIDGE_BOUNDARY}` }
      : item,
  );
  const response = capabilityOutput
    ? capabilityOutput
    : await askWithFallback(askAi, {
        provider: resolveWorkAgentProvider(agent.model),
        input,
        model: resolveWorkAgentModel(agent.model),
        reasoningEffort: "low",
        verbosity: "medium",
      });
  const runtimeLogReceipt = capabilityResults.find((item) => item.result?.metadata?.runtimeLogSummary)?.result?.metadata?.runtimeLogSummary;
  const saved = await saveTurnBestEffort(saveTurn, cleanSessionId, cleanMessage,
    runtimeLogReceipt ? `${runtimeLogReceipt}\n\nТекстът на логовете не се пази в историята.` : response,
    cleanOwnerId);

  return Object.freeze({
    sessionId: cleanSessionId,
    response,
    project: Object.freeze({ id: project.id, name: project.name }),
    agent: Object.freeze({
      id: agent.id,
      name: agent.name,
      role: agent.role,
    }),
    ...persistence(saved),
    capabilities: Object.freeze(
      (taskExecution?.requests || []).map((request) => request.capability),
    ),
    task: taskExecution?.task || null,
    plannerUsed: taskExecution?.plannerUsed === true,
    plannerErrorCode: taskExecution?.plannerErrorCode || null,
    externalActionsExecuted: capabilityResults.some((item) =>
      item.status === "fulfilled" && item.request?.capability === "code.copilot-task" &&
      item.result?.metadata?.issueId && item.result.metadata.assigned === true &&
      item.result.metadata.alreadyAssigned === false),
    codeChanged: false,
    turnNumber: previousQuestions + 1,
    turnsRemaining: MAX_SESSION_QUESTIONS - previousQuestions - 1,
  });
}

export const MCP_AGENT_SESSION_QUESTION_LIMIT = MAX_SESSION_QUESTIONS;
