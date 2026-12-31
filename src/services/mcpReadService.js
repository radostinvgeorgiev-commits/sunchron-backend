import { timingSafeEqual } from "node:crypto";
import {
  listConversationMessages,
  listConversationSummaries,
  listProfileMemories,
} from "./memoryService.js";
import {
  executeAuditedWriteAction,
  recordAuditEvent,
} from "./permissionService.js";
import {
  createDurableConfirmation,
  markDurableConfirmationUsed,
  validateDurableConfirmation,
} from "./confirmationService.js";
import {
  buildMergedBranchCleanupPlan,
  executeMergedBranchCleanup,
} from "./githubBranchCleanupService.js";
import {
  formatGoogleCloudRuntimeStatus,
  getGoogleCloudRuntimeStatus,
} from "./googleCloudService.js";
import {
  formatSystemConfigurationReport,
  getSystemConfigurationReport,
} from "./systemConfigurationService.js";
import { mcpToolSecuritySchemes } from "./mcpOAuthService.js";
import { sendMcpAgentMessage } from "./mcpAgentConversationService.js";
import {
  createMcpCapabilityHandler,
  MCP_CAPABILITY_TOOLS,
} from "./mcpCapabilityService.js";
import { getToolSwitchService, toolOfGoogleAction, toolOfMcpName } from "./toolSwitchService.js";
import { getGmailExposureService } from "./gmailExposureService.js";
import { withGmailTurnScope } from "./gmailRetentionService.js";

export const MCP_PROTOCOL_VERSION = "2025-06-18";

const READ_ONLY_ANNOTATIONS = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
  idempotentHint: true,
});
const DESTRUCTIVE_ANNOTATIONS = Object.freeze({
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: true,
  idempotentHint: false,
});
const CONVERSATION_ANNOTATIONS = Object.freeze({
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: true,
  idempotentHint: false,
});
const SAFE_MCP_ERROR_NAMES = new Set([
  // The audit around a write (permissionService.js): its fixed messages say
  // whether the action was started, and when its result could not be written
  // down, that it may already be done.
  "AuditSafetyError",
  "GitHubActionError",
  "GitHubServiceError",
  // The record of mail shown to the person's apps could not be kept
  // (gmailExposureService.js): its fixed message says an action asked for
  // may already be done, so the app does not simply repeat it.
  "GmailExposureError",
  "GoogleActionError",
  "GoogleCloudActionError",
  "GoogleDriveError",
  "MemoryDeleteConfirmationError",
  "MemoryWriteConfirmationError",
  "RuntimeLogError",
  "TaskManagementError",
  "VideoGenerationError",
  "WorkspaceStateError",
]);
const SAFE_CONFIRMATION_ERROR_CODES = new Set([
  "CONFIRMATION_NOT_FOUND",
  "CONFIRMATION_EXPIRED",
  "SESSION_MISMATCH",
  "CONFIRMATION_PERSISTENCE_FAILED",
  // A confirmed task with a step on a tool turned off in „Инструменти“
  // (taskConfirmationService.js): its fixed message says so.
  "TOOL_SWITCHED_OFF",
]);
// A confirmed task whose steps did not all run says so, with each step's
// own reason when that reason is one of the safe ones above. A step that may
// be done (AUDIT_OUTCOME_UNCERTAIN) is already named in the task's own text.
const TASK_WRITE_ERROR_CODES = new Set(["TASK_WRITE_FAILED", "TASK_WRITE_PARTIAL", "TASK_WRITE_UNCERTAIN"]);

export const MCP_TOOLS = Object.freeze([
  {
    name: "get_personal_context",
    title: "Прочети личния контекст",
    description:
      "Прочита проверените лични факти за Радко от постоянната памет на NovariumAI. Използвай само когато са нужни за текущия въпрос.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    securitySchemes: mcpToolSecuritySchemes("get_personal_context"),
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "get_project_context",
    title: "Прочети контекста на проекта",
    description:
      "Прочита проверените факти за NovariumAI. Не ги смесвай с личните факти за Радко.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    securitySchemes: mcpToolSecuritySchemes("get_project_context"),
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "list_synchron_conversations",
    title: "Покажи разговорите в NovariumAI",
    description:
      "Показва списък със запазените разговори в собствения чат на NovariumAI.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
      },
      additionalProperties: false,
    },
    securitySchemes: mcpToolSecuritySchemes("list_synchron_conversations"),
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "get_synchron_conversation",
    title: "Прочети разговор от NovariumAI",
    description:
      "Прочита избран разговор от собствения чат на NovariumAI по неговия sessionId.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string", minLength: 1, maxLength: 160 },
      },
      required: ["sessionId"],
      additionalProperties: false,
    },
    securitySchemes: mcpToolSecuritySchemes("get_synchron_conversation"),
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "talk_to_novarium",
    title: "Говори с NovariumAI",
    description:
      "Изпраща съобщение до NovariumAI в собствения профил, връща отговора и запазва разговора. Може да продължи същата нишка чрез sessionId. Използва само регистрирани инструменти; read-only проверките се изпълняват, а записите се подготвят за отделно owner потвърждение.",
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", minLength: 1, maxLength: 6000 },
        sessionId: { type: "string", minLength: 1, maxLength: 160 },
        projectId: { type: "string", minLength: 1, maxLength: 80 },
        agentId: { type: "string", minLength: 1, maxLength: 80 },
      },
      required: ["message"],
      additionalProperties: false,
    },
    securitySchemes: mcpToolSecuritySchemes("talk_to_novarium"),
    annotations: CONVERSATION_ANNOTATIONS,
  },
  {
    name: "get_google_cloud_runtime_status",
    title: "Провери Google Cloud runtime",
    description:
      "Показва текущия Cloud Run runtime, Firestore режима, Identity Platform режима и revision metadata без стойности на secrets. Не променя нищо.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    securitySchemes: mcpToolSecuritySchemes("get_google_cloud_runtime_status"),
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "get_system_configuration",
    title: "Провери системната конфигурация",
    description:
      "Показва предназначението и състоянието на Google Cloud runtime променливите, ядрото и връзките, без стойности на ключове, пароли или token-и. Не променя нищо.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    securitySchemes: mcpToolSecuritySchemes("get_system_configuration"),
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "prepare_github_merged_branch_cleanup",
    title: "Подготви почистване на слети GitHub клонове",
    description:
      "Проверява кои клонове са от слети PR-и, без отворен PR и без защита. Не изтрива нищо; връща точен списък и еднократно потвърждение.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    securitySchemes: mcpToolSecuritySchemes(
      "prepare_github_merged_branch_cleanup",
    ),
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "confirm_github_merged_branch_cleanup",
    title: "Потвърди изтриването на проверените GitHub клонове",
    description:
      "Изтрива само точния предварително проверен списък след еднократно потвърждение и повторна проверка.",
    inputSchema: {
      type: "object",
      properties: {
        confirmationId: { type: "string", minLength: 1, maxLength: 100 },
      },
      required: ["confirmationId"],
      additionalProperties: false,
    },
    securitySchemes: mcpToolSecuritySchemes(
      "confirm_github_merged_branch_cleanup",
    ),
    annotations: DESTRUCTIVE_ANNOTATIONS,
  },
  ...MCP_CAPABILITY_TOOLS,
]);

const MAX_STRUCTURED_TEXT_LENGTH = 50_000;

// Clients that only read `content` (Claude among them) otherwise see just the
// one-line summary. Per the MCP spec, structured results are also returned as
// serialized JSON in a text block. The data is the same already-sanitized
// structuredContent, so nothing new is exposed.
function textResult(data, summary) {
  const content = [{ type: "text", text: summary }];
  if (data !== undefined) {
    let json = JSON.stringify(data);
    if (typeof json === "string" && json !== "{}") {
      if (json.length > MAX_STRUCTURED_TEXT_LENGTH) {
        json = `${json.slice(0, MAX_STRUCTURED_TEXT_LENGTH)}…`;
      }
      content.push({ type: "text", text: json });
    }
  }
  return { structuredContent: data, content };
}

function safeLimit(value, fallback = 20) {
  const parsed = Number(value);
  return Number.isInteger(parsed)
    ? Math.min(Math.max(parsed, 1), 50)
    : fallback;
}

function isSafeError(error) {
  return (
    SAFE_MCP_ERROR_NAMES.has(error?.name) ||
    SAFE_CONFIRMATION_ERROR_CODES.has(error?.code)
  );
}

export function safeMcpError(error) {
  if (error?.code === -32601 || error?.code === -32602) {
    return { code: error.code, message: error.message };
  }
  if (TASK_WRITE_ERROR_CODES.has(error?.code)) {
    const reasons = [
      ...new Set(
        (Array.isArray(error.results) ? error.results : [])
          .filter(
            (item) =>
              item?.error &&
              item.error.code !== "AUDIT_OUTCOME_UNCERTAIN" &&
              isSafeError(item.error),
          )
          .map((item) => String(item.error.message || "").trim())
          .filter(Boolean),
      ),
    ];
    return {
      code: -32000,
      message: [error.message, ...reasons].join(" "),
      data: { code: error.code },
    };
  }
  if (isSafeError(error)) {
    return {
      code: -32000,
      message: error.message,
      data: { code: error.code || "CAPABILITY_FAILED" },
    };
  }
  return {
    code: -32603,
    message: "NovariumAI временно не може да изпълни заявката.",
  };
}

export function isValidMcpToken(header, expectedToken) {
  if (typeof expectedToken !== "string" || expectedToken.length < 32)
    return false;
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(header.slice(7), "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}

export function createMcpRequestHandler({
  listMemories = listProfileMemories,
  listConversations = listConversationSummaries,
  listMessages = listConversationMessages,
  audit = recordAuditEvent,
  taskRelay,
  buildCleanupPlan = buildMergedBranchCleanupPlan,
  executeCleanup = executeMergedBranchCleanup,
  createConfirmation = createDurableConfirmation,
  validateConfirmation = validateDurableConfirmation,
  consumeConfirmation = markDurableConfirmationUsed,
  getGoogleCloudStatus = getGoogleCloudRuntimeStatus,
  getSystemConfiguration = getSystemConfigurationReport,
  runAgentConversation = sendMcpAgentMessage,
  executeWrite = executeAuditedWriteAction,
  // A tool's switch in „Инструменти“ for this person: "on", "off" (turned
  // off with „Разкачи“) or "unavailable" (the switches cannot be read now).
  toolState = (ownerId, toolId) => getToolSwitchService().stateOf(ownerId, toolId),
  // What an app read here of the person's mail stays in its own conversation
  // (gmailExposureService.js).
  gmailExposure = () => getGmailExposureService(),
} = {}) {
  const callCapabilityTool = createMcpCapabilityHandler({ audit, dependencies: taskRelay ? { taskRelay } : {} });

  // The tools a call needs: the one behind its name, and for
  // confirm_google_action the one of the step it confirms (a Gmail send or
  // trash, or a contact). A step that cannot be read (expired, unknown, or
  // the store is down) runs nothing, and the answer gives that reason, not a
  // switch the step may not even use.
  async function switchedToolsOf(name, args, ownerId) {
    if (name === "confirm_google_action") {
      const confirmation = await validateConfirmation(String(args?.confirmationId || ""), ownerId);
      return [toolOfGoogleAction(String(confirmation?.action || ""))];
    }
    const tool = toolOfMcpName(name);
    return tool ? [tool] : [];
  }

  async function callTool(name, args, ownerId, identity) {
    if (typeof ownerId === "string" && ownerId.trim()) {
      for (const tool of await switchedToolsOf(name, args, ownerId)) {
        const state = await toolState(ownerId, tool);
        if (state === "on") continue;
        return {
          ...textResult(
            { tool, connected: false, ...(state === "unavailable" ? { unavailable: true } : {}) },
            state === "unavailable"
              ? "Превключвателите в „Инструменти“ на NovariumAI не могат да се прочетат сега, затова този инструмент не е пуснат. Опитай пак след малко."
              : "Този инструмент е разкачен в „Инструменти“ на NovariumAI. Човекът го пуска пак с „Свържи“ там.",
          ),
          isError: true,
        };
      }
    }
    const capabilityCall = await callCapabilityTool(name, args, {
      ownerId,
      identity,
    });
    if (capabilityCall.handled) return capabilityCall.result;

    let result;
    if (name === "get_personal_context") {
      const items = await listMemories({ scope: "personal", ownerId });
      result = textResult(
        { scope: "personal", items },
        `Прочетени са ${items.length} лични записа от NovariumAI.`,
      );
    } else if (name === "get_project_context") {
      const items = await listMemories({ scope: "project", ownerId });
      result = textResult(
        { scope: "project", items },
        `Прочетени са ${items.length} проектни записа от NovariumAI.`,
      );
    } else if (name === "list_synchron_conversations") {
      const items = await listConversations(safeLimit(args?.limit), ownerId);
      result = textResult(
        { items },
        `Намерени са ${items.length} разговора в NovariumAI.`,
      );
    } else if (name === "get_synchron_conversation") {
      const sessionId =
        typeof args?.sessionId === "string" ? args.sessionId.trim() : "";
      if (!sessionId || sessionId.length > 160) {
        throw Object.assign(new Error("Невалиден sessionId."), {
          code: -32602,
        });
      }
      const items = await listMessages(sessionId, undefined, ownerId);
      result = textResult(
        { sessionId, items },
        `Прочетени са ${items.length} съобщения от избрания разговор.`,
      );
    } else if (name === "talk_to_novarium") {
      const conversation = await runAgentConversation({
        ownerId,
        message: args?.message,
        sessionId: args?.sessionId,
        projectId: args?.projectId,
        agentId: args?.agentId,
        identity,
      });
      // A drawn picture comes back as the picture itself, not as text.
      const { image, ...reply } = conversation;
      result = textResult(reply, conversation.response);
      if (image?.data && image?.mimeType) {
        result.content.push({ type: "image", data: image.data, mimeType: image.mimeType });
      }
    } else if (name === "get_google_cloud_runtime_status") {
      const status = await getGoogleCloudStatus();
      result = textResult(status, formatGoogleCloudRuntimeStatus(status));
    } else if (name === "get_system_configuration") {
      const configuration = await getSystemConfiguration();
      result = textResult(
        configuration,
        formatSystemConfigurationReport(configuration),
      );
    } else if (name === "prepare_github_merged_branch_cleanup") {
      const plan = await buildCleanupPlan();
      const confirmation = await createConfirmation({
        sessionId: ownerId,
        action: "github.write:delete_merged_branches",
        resource: {
          repository: plan.repository,
          count: plan.count,
          fingerprint: plan.fingerprint,
        },
        params: { branchNames: plan.branchNames },
      });
      result = textResult(
        {
          ...plan,
          confirmationId: confirmation.id,
          expiresAt: new Date(confirmation.expiresAt).toISOString(),
        },
        `Намерени са ${plan.count} безопасни за изтриване клона. Нищо не е изтрито.`,
      );
    } else if (name === "confirm_github_merged_branch_cleanup") {
      const confirmationId =
        typeof args?.confirmationId === "string"
          ? args.confirmationId.trim()
          : "";
      if (!confirmationId) {
        throw Object.assign(new Error("Липсва confirmationId."), {
          code: -32602,
        });
      }
      const confirmation = await validateConfirmation(confirmationId, ownerId);
      if (confirmation.action !== "github.write:delete_merged_branches") {
        throw Object.assign(new Error("Невалидно потвърждение."), {
          code: -32602,
        });
      }
      await consumeConfirmation(confirmationId);
      const cleanup = await executeCleanup({
        repository: confirmation.resource.repository,
        branchNames: confirmation.params.branchNames,
        fingerprint: confirmation.resource.fingerprint,
      });
      result = textResult(
        cleanup,
        `Изтрити са ${cleanup.count} клона от вече слети Pull Request-и.`,
      );
    } else {
      throw Object.assign(new Error("Непознат MCP инструмент."), {
        code: -32601,
      });
    }

    await audit({
      actor: "chatgpt-mcp",
      action:
        name === "talk_to_novarium"
          ? "agent.chat"
          : name.includes("github")
            ? "github.write"
            : name.includes("google_cloud") ||
                name.includes("system_configuration")
              ? "infrastructure.read"
              : "memory.read",
      decision: "allow",
      outcome: "succeeded",
      resource: name,
      details:
        name === "talk_to_novarium"
          ? "conversation-mcp"
          : name.startsWith("confirm_")
            ? "confirmed-write-mcp"
            : name.startsWith("prepare_")
              ? "write-plan-mcp"
              : "read-only-mcp",
    });
    return result;
  }

  return async function handleMcpRequest(message, ownerId, identity) {
    if (!message || message.jsonrpc !== "2.0") {
      return {
        jsonrpc: "2.0",
        id: message?.id ?? null,
        error: { code: -32600, message: "Невалидна MCP заявка." },
      };
    }
    if (message.method === "notifications/initialized") return null;
    try {
      if (message.method === "initialize") {
        return {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "novarium-memory", version: "1.0.0" },
            instructions:
              "Използвай само нужните за задачата права. Личният и проектният контекст са различни. Повечето инструменти са само за четене. Разговорът с NovariumAI пази нишката, а регистрираните инструменти връщат реални резултати. Всеки запис подготвя отделен точен план и се изпълнява само след еднократно потвърждение от owner; одобрението на задачата не отменя и не заобикаля prepare/confirm. GitHub merge е достъпен само за конкретен PR към main, точен head SHA и зелени CI проверки. Това е техническият минимум: зеленият CI сам не стига. Слива отделен координатор (не изпълнителят на кода), само след независим преглед на точния head, без нерешен съществен риск или регресия и с проверен приемателен план. Нов разход, ресурси, права, тайни, акаунти, OAuth съгласие, изтриване, миграция, необратими и извънобхватни действия искат изрично одобрение; промяна на secrets и production deployment не са достъпни през този MCP. Основно правило на собственика: агентът води и работи автономно — сам казва следващата стъпка, сам проверява с read-only диагностика според нуждата (read_runtime_logs, diagnostics) и върши работата; не повтаря проверки при непроменен SHA и среда и пуска run_novarium_self_test само когато е нужен и няма допълнителен разход или разходът е изрично одобрен; не кара собственика да проверява или да прави нещо. Собственикът дава насоките и одобрява. Когато нещо спира агента, той казва точно какво го спира и какъв вариант (право или промяна в кода) ще му позволи да го направи сам след одобрение. Правилата за работа са в AGENTS.md в хранилището, раздел „Автономна работа по одобрени задачи“.",
          },
        };
      }
      if (message.method === "tools/list") {
        return {
          jsonrpc: "2.0",
          id: message.id,
          result: { tools: MCP_TOOLS },
        };
      }
      if (message.method === "tools/call") {
        // One Gmail scope per call: what it saves while the app may still
        // hold the person's mail is marked, and mail it shows is recorded.
        const result = await withGmailTurnScope(() =>
          gmailExposure().guardCall(ownerId, () =>
            callTool(
              message.params?.name,
              message.params?.arguments,
              ownerId,
              identity,
            ),
          ),
        );
        return { jsonrpc: "2.0", id: message.id, result };
      }
      return {
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: "Неподдържан MCP метод." },
      };
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id: message.id ?? null,
        error: safeMcpError(error),
      };
    }
  };
}
