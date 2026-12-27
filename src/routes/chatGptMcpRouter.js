import { randomUUID } from "node:crypto";
import {
  DOT_BRIDGE_TOOLS,
  DotBridgeError,
  createDotBridgeService,
} from "../services/dotBridgeService.js";
import { readFileSync } from "node:fs";
import express from "express";
import { renameLegacyMcpTools, validateMcpTransport } from "./mcpRouter.js";
import { MCP_PROTOCOL_VERSION } from "../services/mcpReadService.js";
import {
  assertMcpGrantActive,
  CHATGPT_MCP_SCOPE,
  getMcpAuthorizationServerMetadata,
  MCP_OFFLINE_ACCESS_SCOPE,
  MCP_AUDIT_READ_SCOPE,
  McpOAuthError,
  resolveChatGptMcpResource,
  verifyMcpAccessToken,
} from "../services/mcpOAuthService.js";
import { requestAiResponse } from "../services/novariumService.js";
import { requestChatGptPluginAnswer, ChatGptPluginError } from "../services/chatGptPluginRoutingService.js";
import { detectRuntimeLogRequest, mentionsRuntimeLogs } from "../services/runtimeLogIntent.js";
import { RUNTIME_LOG_CAPABILITY, RuntimeLogError } from "../services/runtimeLogService.js";
import { hasExplicitNoToolBoundary } from "../services/workModeService.js";
import { executeCapability, CapabilityError } from "../tools/capabilityEngine.js";
import { orchestrateTask } from "../services/taskOrchestratorService.js";
import { recordAuditEvent } from "../services/permissionService.js";
import { getToolSwitchService } from "../services/toolSwitchService.js";
import { publicAiBudgetContext } from "../services/publicAiBudget.js";
import {
  getProductPlansService,
  ProductError,
} from "../services/productPlansService.js";

import {
  listConversationMessages,
  saveConversationTurn,
} from "../services/memoryService.js";
import { withGmailTurnScope } from "../services/gmailRetentionService.js";
import { getGmailExposureService, GmailExposureError } from "../services/gmailExposureService.js";
import { logSafeError, safeErrorMetadata } from "../utils/safeLogging.js";

const widgetUri = "ui://novarium/workspace-v1.html";
// Names and the widget address from before the rename to NovariumAI (#573),
// for a ChatGPT app that still keeps the old tool list.
export const LEGACY_CHATGPT_TOOL_NAMES = Object.freeze({
  open_synchron_x_workspace: "open_novarium_workspace",
  ask_synchron_x: "ask_novarium",
  get_synchron_x_balance: "get_novarium_balance",
});
const widgetUris = new Set([widgetUri, "ui://synchron-x/workspace-v1.html"]);
const widget = {
  uri: widgetUri,
  name: "NovariumAI workspace",
  mimeType: "text/html;profile=mcp-app",
};
const conversationIdPattern =
  /^chatgpt-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

const securitySchemes = [{ type: "oauth2", scopes: [CHATGPT_MCP_SCOPE] }];

const tools = [
  {
    name: "open_novarium_workspace",
    title: "Open NovariumAI workspace",
    description:
      "Open the interactive NovariumAI workspace in the current ChatGPT conversation.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: "ask_novarium",
    title: "Ask NovariumAI",
    description:
      "Get a NovariumAI answer using the connected account and existing AI credit allowance. Ordinary turns are saved; owner live-log reads require a separate audit.read authorization. Send only the question and context the user chose to share.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", minLength: 1, maxLength: 6000 },
        sessionId: { type: "string", pattern: conversationIdPattern.source },
      },
      required: ["question"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: "get_novarium_balance",
    title: "Check NovariumAI balance",
    description:
      "Read the AI credit balance of the connected NovariumAI account.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
].map((tool) => ({
  ...tool,
  securitySchemes,
  _meta: {
    securitySchemes,
    ...(tool.name === "open_novarium_workspace"
      ? { ui: { resourceUri: widgetUri } }
      : {}),
  },
}));

function result(content, metadata) {
  return {
    content: [{ type: "text", text: content }],
    ...(metadata ? { isError: true, _meta: metadata } : {}),
  };
}

export function getChatGptMcpResourceMetadata(env = process.env) {
  return {
    resource: resolveChatGptMcpResource(env),
    authorization_servers: [getMcpAuthorizationServerMetadata(env).issuer],
    scopes_supported: [CHATGPT_MCP_SCOPE, MCP_OFFLINE_ACCESS_SCOPE],
  };
}

export function createChatGptMcpRouter({
  env = process.env,
  verify = verifyMcpAccessToken,
  assertGrant = assertMcpGrantActive,
  getUsage = (identity) => getProductPlansService().usage(identity),
  ask = requestAiResponse,
  execute = executeCapability,
  capabilitiesOff = (ownerId) => getToolSwitchService().capabilitiesOff(ownerId),
  audit = recordAuditEvent,
  budget = publicAiBudgetContext,
  listMessages = listConversationMessages,
  saveTurn = saveConversationTurn,
  // ChatGPT keeps what it is shown in its own conversation
  // (gmailExposureService.js).
  gmailExposure = () => getGmailExposureService(),
  dotBridge = createDotBridgeService({ env }),
} = {}) {
  const router = express.Router();
  const widgetHtml = readFileSync(
    new URL("./novarium-widget.html", import.meta.url),
    "utf8",
  );
  const metadata = getChatGptMcpResourceMetadata(env);
  const discovery =
    metadata.authorization_servers[0] +
    "/.well-known/oauth-protected-resource/mcp/chatgpt";
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  async function authenticate(req, res, next) {
    const method = req.body?.method;
    const bridgeMethod =
      typeof method === "string" && method.startsWith("events/");
    if (method !== "tools/call" && !bridgeMethod) return next();
    try {
      const identity = verify(
        req.get("authorization"),
        [CHATGPT_MCP_SCOPE],
        env,
        {
          expectedResource: metadata.resource,
        },
      );
      if (!identity)
        throw new McpOAuthError(
          "Connect your NovariumAI account.",
          401,
          "invalid_token",
        );
      await assertGrant(identity, { env });
      req.owner = identity;
      return bridgeMethod ||
        DOT_BRIDGE_TOOLS.some((tool) => tool.name === req.body?.params?.name)
        ? next()
        : budget(req, res, next);
    } catch (error) {
      const status = error instanceof McpOAuthError ? error.status : 503;
      if (status !== 401 && status !== 403)
        return res.status(503).json({
          jsonrpc: "2.0",
          id: req.body.id ?? null,
          error: {
            code: -32002,
            message: "Account validation is temporarily unavailable.",
          },
        });
      const code = status === 403 ? "insufficient_scope" : "invalid_token";
      const challenge = `Bearer resource_metadata="${discovery}", scope="${CHATGPT_MCP_SCOPE}", error="${code}"`;
      res.set("WWW-Authenticate", challenge);
      return res.status(status).json({
        jsonrpc: "2.0",
        id: req.body.id ?? null,
        result: result("Connect your NovariumAI account.", {
          "mcp/www_authenticate": [challenge],
        }),
      });
    }
  }

  router.post(
    "/",
    (req, res, next) => validateMcpTransport(req, res, next, { env }),
    renameLegacyMcpTools(LEGACY_CHATGPT_TOOL_NAMES),
    authenticate,
    async (req, res) => {
      const { id = null, method, params, jsonrpc } = req.body ?? {};
      const reply = (value) => res.json({ jsonrpc: "2.0", id, result: value });
      const failure = (code, message) =>
        res.json({ jsonrpc: "2.0", id, error: { code, message } });
      if (jsonrpc !== "2.0") return failure(-32600, "Invalid MCP request.");
      if (method === "initialize")
        return reply({
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            resources: {},
            ...(dotBridge.enabled ? { events: {} } : {}),
          },
          serverInfo: { name: "novarium", version: "0.2.0" },
        });
      if (method === "notifications/initialized") return res.status(202).end();
      if (method === "ping") return reply({});
      if (method === "tools/list")
        return reply({
          tools: dotBridge.enabled
            ? [
                ...tools,
                ...DOT_BRIDGE_TOOLS.map((tool) => ({
                  ...tool,
                  securitySchemes,
                  _meta: { securitySchemes },
                })),
              ]
            : tools,
        });
      if (
        dotBridge.enabled &&
        ["events/list", "events/subscribe", "events/unsubscribe"].includes(
          method,
        )
      ) {
        try {
          if (method === "events/list")
            return reply(await dotBridge.listEvents(req.owner));
          if (method === "events/subscribe")
            return reply(await dotBridge.subscribe(req.owner, params));
          return reply(await dotBridge.unsubscribe(req.owner, params));
        } catch (error) {
          if (error instanceof DotBridgeError)
            return res.json({
              jsonrpc: "2.0",
              id,
              error: {
                code: error.rpc,
                message: error.message,
                ...(error.reason ? { data: { reason: error.reason } } : {}),
              },
            });
          return failure(-32002, "Dot bridge temporarily unavailable.");
        }
      }
      if (method === "resources/list") return reply({ resources: [widget] });
      if (method === "resources/read") {
        if (!widgetUris.has(params?.uri))
          return failure(-32002, "Unknown resource.");
        return reply({
          contents: [
            {
              ...widget,
              uri: params.uri,
              text: widgetHtml,
              _meta: {
                ui: { csp: { resourceDomains: ["https://novariumai.com"] } },
              },
            },
          ],
        });
      }
      if (method !== "tools/call")
        return failure(-32601, "Unknown MCP method.");

      try {
        const args = params?.arguments ?? {};
        if (typeof args !== "object" || Array.isArray(args))
          return failure(-32602, "Expected an argument object.");
        if (
          dotBridge.enabled &&
          DOT_BRIDGE_TOOLS.some((tool) => tool.name === params?.name)
        ) {
          try {
            const value = await (params.name === "read_dot_request"
              ? dotBridge.read(req.owner, args)
              : dotBridge.complete(req.owner, args));
            return reply({
              ...result(JSON.stringify(value)),
              structuredContent: value,
            });
          } catch (error) {
            return reply({
              ...result(
                error instanceof DotBridgeError
                  ? error.message
                  : "Dot bridge temporarily unavailable.",
              ),
              isError: true,
            });
          }
        }
        if (params?.name === "open_novarium_workspace") {
          if (Object.keys(args).length)
            return failure(-32602, "This tool takes no arguments.");
          return reply(result("NovariumAI is open."));
        }
        if (params?.name === "get_novarium_balance") {
          if (Object.keys(args).length)
            return failure(-32602, "This tool takes no arguments.");
          const usage = await getUsage(req.owner);
          return reply({
            ...result(
              usage.owner
                ? "Owner account."
                : `Remaining AI credits: ${usage.remaining}.`,
            ),
            structuredContent: {
              remaining: usage.remaining ?? null,
              owner: Boolean(usage.owner),
            },
          });
        }
        if (params?.name === "ask_novarium") {
          const question =
            typeof args.question === "string" ? args.question.trim() : "";
          if (
            !question ||
            question.length > 6000 ||
            (args.sessionId !== undefined &&
              (typeof args.sessionId !== "string" ||
                !conversationIdPattern.test(args.sessionId))) ||
            Object.keys(args).some(
              (key) => key !== "question" && key !== "sessionId",
            )
          )
            return failure(
              -32602,
              "Enter a question of up to 6000 characters.",
            );
          const sessionId = args.sessionId ?? `chatgpt-${randomUUID()}`;
          const ownerId = req.owner.memoryOwnerId;
          const logRequest = !hasExplicitNoToolBoundary(question) && detectRuntimeLogRequest(question);
          const toolFailure = (code, message, status = 403) => reply({
            ...result(message), isError: true, structuredContent: { code, status },
          });
          if (logRequest) {
            // Authentication above is bound to the ChatGPT resource. Owner
            // role alone is insufficient. OAuth currently mints ask-only
            // scopes here; do not request, infer or silently expand consent.
            if (req.owner.role !== "owner" || !ownerId)
              return toolFailure("RUNTIME_LOGS_FORBIDDEN", "Live infrastructure logs are only available to the verified owner.");
            if (!req.owner.grantId || !Array.isArray(req.owner.scopes) || !req.owner.scopes.includes(MCP_AUDIT_READ_SCOPE))
              return toolFailure("RUNTIME_LOGS_SCOPE_REQUIRED", "This ChatGPT connection lacks synchron:audit.read. No logs or model were called. Use the existing owner command center or a separately authorized full MCP read_runtime_logs connection; this plugin does not expand permissions.");
            const off = await capabilitiesOff(ownerId);
            if (off?.unavailable || !(off instanceof Set))
              return toolFailure("TOOL_SWITCH_UNAVAILABLE", "Tool access could not be verified; no logs were read.", 503);
            if (off.has(RUNTIME_LOG_CAPABILITY))
              return toolFailure("TOOL_SWITCHED_OFF", "read_runtime_logs is disconnected in Tools.");
            try {
              await assertGrant(req.owner, { env });
            } catch {
              return toolFailure("RUNTIME_LOGS_GRANT_INACTIVE", "The owner grant is no longer active; no logs were read.");
            }
            const execution = await orchestrateTask({
              message: question,
              // ChatGPT can save tool output in its own conversation. Never
              // send log bodies even if requested: metadata-only is enough
              // to prove the source. Full diagnostic summaries stay on-site.
              fallbackRequests: [{ ...logRequest, input: { ...logRequest.input, includeText: false } }],
              planningAllowed: false,
              executeFn: (capability, input, options) => execute(capability, input, { ...options, env }),
              executionContext: { ownerId, identity: req.owner, sessionId, mcpRequest: true, runtimeLogReadAuthorized: true, language: /\p{Script=Cyrillic}/u.test(question) ? "bg" : "en" },
              audit,
            });
            const step = execution.results[0];
            if (step?.status !== "fulfilled") {
              const error = step?.error;
              logSafeError("[NovariumAI plugin] Runtime logs failed", error);
              const safe = safeErrorMetadata(error);
              const code = error instanceof RuntimeLogError || error instanceof CapabilityError ? safe.code || "RUNTIME_LOGS_UNAVAILABLE" : "RUNTIME_LOGS_UNAVAILABLE";
              return toolFailure(code, `read_runtime_logs could not complete (${code}). No AI fallback was used.`, safe.status || 503);
            }
            const receipt = step.result?.metadata?.runtimeLogSummary;
            if (typeof receipt !== "string" || !receipt.trim()) return toolFailure("RUNTIME_LOGS_UNAVAILABLE", "No verified log receipt was returned.", 503);
            const answer = `${receipt}\n\nMetadata-only receipt; log text and this turn are not saved to NovariumAI history.`;
            return reply({ ...result(answer), structuredContent: {
              answer, sessionId, conversationPersisted: false, tool: "read_runtime_logs", mode: "verified-tool-output", logTextIncluded: false,
            } });
          }
          // A quoted/indirect log mention is not a request to read live logs.
          // Do not let a text model fabricate a verified infrastructure read.
          if (mentionsRuntimeLogs(question))
            return toolFailure("RUNTIME_LOGS_EXPLICIT_REQUEST_REQUIRED", "No live logs have been read. Use an explicit current-turn read_runtime_logs request through the separately authorized owner connection.", 400);
          // One Gmail scope for the read, the answer and the save: an answer
          // made with a saved reply from Gmail above ends with that reply,
          // and while ChatGPT may still hold the person's mail, the question
          // and the answer end with it.
          const { answer, conversationPersisted, ...attribution } = await withGmailTurnScope(
            () => gmailExposure().guardCall(ownerId, async () => {
              const history = args.sessionId
                ? await listMessages(sessionId, 8, ownerId)
                : [];
              const input = history
                .filter(
                  (item) =>
                    ["user", "assistant"].includes(item.role) &&
                    typeof item.content === "string",
                )
                .map((item) => ({
                  role: item.role,
                  content: item.content.slice(0, 2000),
                }));
              input.push({ role: "user", content: question });
              const routed = await requestChatGptPluginAnswer({ env, ask, input, question });
              const { answer } = routed;
              let conversationPersisted = true;
              try {
                await saveTurn(sessionId, question, answer, ownerId);
              } catch (error) {
                conversationPersisted = false;
                logSafeError("[NovariumAI plugin] Save conversation", error);
              }
              return { ...routed, conversationPersisted };
            }),
          );
          return reply({
            ...result(answer),
            structuredContent: { answer, sessionId, conversationPersisted, ...attribution },
          });
        }
        return failure(-32602, "Unknown NovariumAI tool.");
      } catch (error) {
        logSafeError("[NovariumAI plugin] Tool failed", error);
        const safe = safeErrorMetadata(error);
        const known = error instanceof ProductError || error instanceof ChatGptPluginError || error instanceof GmailExposureError;
        const code = known ? safe.code || "PLUGIN_REQUEST_FAILED" : "PLUGIN_REQUEST_FAILED";
        const message = error instanceof ChatGptPluginError || error instanceof ProductError || error instanceof GmailExposureError
          ? error.message : "NovariumAI could not complete the request.";
        return reply({ ...result(message.includes(`(${code})`) ? message : `${message} (${code})`), isError: true,
          structuredContent: { code, status: safe.status || 503, ...(error instanceof ChatGptPluginError && error.provider ? { provider: error.provider } : {}) },
        });
      }
    },
  );

  return router;
}
