import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import {
  resolveFirestoreDatabaseId,
  resolveFirestoreProjectId,
  resolvePersistenceBackend,
} from "../config/memoryBackend.js";
import {
  createFirestoreMcpOAuthStore,
  isFirestoreAlreadyExists,
} from "./firestoreMcpOAuthStore.js";
import { logSafeError } from "../utils/safeLogging.js";

export const DEFAULT_MCP_RESOURCE_URL = "https://novariumai.com/mcp";
// The same MCP server under the new name. Sign-in still happens at the
// canonical origin, so connectors added with either address keep working.
export const DEFAULT_MCP_ALTERNATE_RESOURCE_URLS = Object.freeze([
  "https://novariumai.com/mcp",
]);
export const CHATGPT_MCP_SCOPE = "synchron:chatgpt.ask";
export const CHATGPT_MCP_PATH = "/mcp/chatgpt";
export const MCP_READ_SCOPE = "synchron:read";
export const MCP_AGENT_CHAT_SCOPE = "synchron:agent.chat";
export const MCP_MEMORY_WRITE_SCOPE = "synchron:memory.write";
export const MCP_TASKS_WRITE_SCOPE = "synchron:tasks.write";
export const MCP_GITHUB_WRITE_SCOPE = "synchron:github.write";
export const MCP_GOOGLE_READ_SCOPE = "synchron:google.read";
export const MCP_GOOGLE_WRITE_SCOPE = "synchron:google.write";
export const MCP_AUDIT_READ_SCOPE = "synchron:audit.read";
export const MCP_INFRASTRUCTURE_WRITE_SCOPE = "synchron:infrastructure.write";
// Making the owner's videos and saving/uploading them to his own Drive and
// YouTube (owner's request 2026-11-27: the agent makes and uploads them).
export const MCP_MEDIA_WRITE_SCOPE = "synchron:media.write";
// Returning the result of one run the avatar itself started for the owner.
// It gives no other task write. Only the Claude connector can receive it.
export const MCP_AGENT_RESULT_SCOPE = "synchron:agent.result";
export const MCP_OFFLINE_ACCESS_SCOPE = "offline_access";
export const MCP_SCOPES = Object.freeze([
  MCP_READ_SCOPE,
  MCP_AGENT_CHAT_SCOPE,
  MCP_MEMORY_WRITE_SCOPE,
  MCP_TASKS_WRITE_SCOPE,
  MCP_GITHUB_WRITE_SCOPE,
  MCP_GOOGLE_READ_SCOPE,
  MCP_GOOGLE_WRITE_SCOPE,
  MCP_AUDIT_READ_SCOPE,
  MCP_INFRASTRUCTURE_WRITE_SCOPE,
  MCP_MEDIA_WRITE_SCOPE,
]);
const MCP_AUTHORIZATION_SCOPES = Object.freeze([
  ...MCP_SCOPES,
  CHATGPT_MCP_SCOPE,
  MCP_AGENT_RESULT_SCOPE,
  MCP_OFFLINE_ACCESS_SCOPE,
]);
const MCP_OWNER_ONLY_SCOPES = Object.freeze([
  MCP_GITHUB_WRITE_SCOPE,
  MCP_GOOGLE_READ_SCOPE,
  MCP_GOOGLE_WRITE_SCOPE,
  MCP_AUDIT_READ_SCOPE,
  MCP_INFRASTRUCTURE_WRITE_SCOPE,
  MCP_MEDIA_WRITE_SCOPE,
  MCP_AGENT_RESULT_SCOPE,
]);

const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
const AUTHORIZATION_CODE_TTL_SECONDS = 5 * 60;
const CONSENT_TOKEN_TTL_SECONDS = 10 * 60;
const MAX_CONSUMED_TOKEN_RECORDS = 10_000;
const REPLAY_CLEANUP_INTERVAL_SECONDS = 6 * 60 * 60;
const MCP_GRANT_REVOKE_MAX_ATTEMPTS = 3;
// An ended grant (revoked, deleted or run out) is kept for one refresh-token
// lifetime, so no token of it can still be shown; then the cleanup deletes it.
const ENDED_GRANT_RETENTION_MS = REFRESH_TOKEN_TTL_SECONDS * 1_000;
const ENDED_GRANT_CLEANUP_BATCH_SIZE = 50;
const ENDED_GRANT_CLEANUP_MAX_BATCHES = 20;
// When an account's grants are deleted, sign-in codes issued before that, or
// up to 10 minutes after (the rest of the deletion request, which Cloud Run
// ends within 300 s), are refused. The marker stays until every code it
// refuses has expired, plus a minute for clocks.
const DELETED_OWNER_CODE_WINDOW_SECONDS = 10 * 60;
const DELETED_OWNER_MARKER_TTL_SECONDS =
  DELETED_OWNER_CODE_WINDOW_SECONDS + AUTHORIZATION_CODE_TTL_SECONDS + 60;
const consumedAuthorizationCodes = new Map();
const consumedRefreshTokens = new Map();
const localMcpGrants = new Map();
// This server's copy of the deletion markers, by marker id.
const deletedMcpOwners = new Map();
let lastReplayCleanupAt = 0;
let activeReplayCleanup = null;
let firestoreMcpStore = null;
let firestoreMcpConfiguration = null;
let firestoreMcpStoreOverride = null;
let oauthRuntimeStatus = Object.freeze({
  authorization: "not-attempted",
  authorizationDecision: null,
  authorizationErrorCode: null,
  authorizationUpdatedAt: null,
  tokenExchange: "not-attempted",
  grantType: null,
  errorCode: null,
  updatedAt: null,
});
let openAiTunnelRuntimeStatus = Object.freeze({
  tokenExchange: "not-attempted",
  grantType: null,
  errorCode: null,
  updatedAt: null,
});

export class McpOAuthError extends Error {
  constructor(
    message,
    status = 400,
    code = "invalid_request",
    description = message,
  ) {
    super(message);
    this.name = "McpOAuthError";
    this.status = status;
    this.code = code;
    this.description = description;
  }
}

export function setFirestoreMcpOAuthStoreForTests(store) {
  firestoreMcpStoreOverride = store || null;
  firestoreMcpStore = null;
  firestoreMcpConfiguration = null;
}

function getFirestoreMcpStore(env = process.env, override = null) {
  if (override) return override;
  if (firestoreMcpStoreOverride) return firestoreMcpStoreOverride;
  const configuration = [
    resolveFirestoreProjectId(env),
    resolveFirestoreDatabaseId(env),
    env.FIRESTORE_MCP_GRANT_COLLECTION || "",
    env.FIRESTORE_MCP_REPLAY_COLLECTION || "",
  ].join("\0");
  if (!firestoreMcpStore || firestoreMcpConfiguration !== configuration) {
    firestoreMcpStore = createFirestoreMcpOAuthStore({ env });
    firestoreMcpConfiguration = configuration;
  }
  return firestoreMcpStore;
}

function normalizeHttpsUrl(value, fallback = "") {
  try {
    const url = new URL(String(value || fallback).trim());
    if (url.protocol !== "https:") return "";
    url.hash = "";
    url.search = "";
    return url.href.replace(/\/$/u, "");
  } catch {
    return "";
  }
}

export function resolveMcpResourceUrl(env = process.env) {
  return (
    normalizeHttpsUrl(env.MCP_RESOURCE_URL) ||
    normalizeHttpsUrl(DEFAULT_MCP_RESOURCE_URL)
  );
}

export function resolveMcpAlternateResourceUrls(env = process.env) {
  const configured = String(env.MCP_ALTERNATE_RESOURCE_URLS || "")
    .split(",")
    .map((value) => normalizeHttpsUrl(value))
    .filter(Boolean);
  const canonical = resolveMcpResourceUrl(env);
  return [
    ...new Set([
      ...DEFAULT_MCP_ALTERNATE_RESOURCE_URLS.map((value) =>
        normalizeHttpsUrl(value),
      ),
      ...configured,
    ]),
  ].filter((value) => value && value !== canonical);
}

// The address people are shown for a new connector: novariumai.com, which
// asks for sign-in from the first request. The old address still answers for
// connectors added with it, but no page shows it (РАДКО 28.11.2026).
export const PUBLIC_MCP_HOST = "novariumai.com";
export function resolvePublicMcpUrl(env = process.env) {
  return resolveMcpResourceForHost(PUBLIC_MCP_HOST, env);
}

// The MCP address a request reached, if it is one of ours; else the canonical one.
export function resolveMcpResourceForHost(host, env = process.env) {
  const wanted = String(host || "").trim().toLowerCase();
  if (wanted) {
    for (const resource of resolveMcpAlternateResourceUrls(env)) {
      if (new URL(resource).host === wanted) return resource;
    }
  }
  return resolveMcpResourceUrl(env);
}

function resolveOpenAiTunnelResourceUrl(env = process.env) {
  const resource = normalizeHttpsUrl(env.MCP_OPENAI_TUNNEL_RESOURCE_URL);
  if (!resource) return "";

  const url = new URL(resource);
  if (
    !/^tunnel-service\.gateway\.[a-z0-9-]+\.internal\.api\.openai\.org$/u.test(
      url.hostname,
    ) ||
    !/^\/v1\/mcp\/tunnel_[A-Za-z0-9_-]+$/u.test(url.pathname)
  ) {
    return "";
  }
  return resource;
}

function isOpenAiTunnelResourceUrl(resource, env = process.env) {
  const configuredResource = resolveOpenAiTunnelResourceUrl(env);
  return Boolean(
    configuredResource && String(resource || "") === configuredResource,
  );
}

function recordOpenAiTunnelTokenExchange(
  input,
  { tokenExchange, grantType, errorCode = null },
  env = process.env,
) {
  if (!isOpenAiTunnelResourceUrl(input?.resource, env)) return;
  openAiTunnelRuntimeStatus = Object.freeze({
    tokenExchange,
    grantType,
    errorCode,
    updatedAt: new Date().toISOString(),
  });
}

export function resolveChatGptMcpResource(env = process.env) {
  return resolveMcpIssuerUrl(env) + CHATGPT_MCP_PATH;
}

function isAllowedMcpResourceUrl(resource, env = process.env) {
  const requested = String(resource || "");
  const canonical = resolveMcpResourceUrl(env);
  const tunnel = resolveOpenAiTunnelResourceUrl(env);
  return (
    requested === canonical ||
    resolveMcpAlternateResourceUrls(env).includes(requested) ||
    requested === resolveChatGptMcpResource(env) ||
    Boolean(tunnel && requested === tunnel)
  );
}

export function resolveMcpIssuerUrl(env = process.env) {
  return new URL(resolveMcpResourceUrl(env)).origin;
}

function deriveOAuthSecret(label, source) {
  return createHash("sha256").update(`${label}\0`).update(source).digest();
}

function legacyOAuthSecret(env = process.env) {
  const source =
    typeof env.MCP_ACCESS_TOKEN === "string" ? env.MCP_ACCESS_TOKEN.trim() : "";
  if (source.length < 32) {
    throw new McpOAuthError(
      "MCP OAuth защитата не е конфигурирана.",
      503,
      "temporarily_unavailable",
    );
  }
  return deriveOAuthSecret("synchron-mcp-oauth-v1", source);
}

function dedicatedOAuthSecret(env = process.env) {
  const source =
    typeof env.MCP_OAUTH_SECRET === "string" ? env.MCP_OAUTH_SECRET.trim() : "";
  if (!source) return null;
  if (source.length < 32) {
    throw new McpOAuthError(
      "Отделният MCP OAuth ключ е невалиден.",
      503,
      "temporarily_unavailable",
    );
  }
  return deriveOAuthSecret("synchron-mcp-oauth-dedicated-v1", source);
}

function oauthSecret(env = process.env) {
  return dedicatedOAuthSecret(env) || legacyOAuthSecret(env);
}

function oauthVerificationSecrets(env = process.env) {
  const dedicated = dedicatedOAuthSecret(env);
  if (!dedicated) return [legacyOAuthSecret(env)];
  const secrets = [dedicated];
  try {
    const legacy = legacyOAuthSecret(env);
    if (!legacy.equals(dedicated)) secrets.push(legacy);
  } catch {
    // A dedicated key can run OAuth without enabling the legacy bearer.
  }
  return secrets;
}

function deriveGrantSecret(secret) {
  return createHash("sha256")
    .update(secret)
    .update("synchron-mcp-oauth-grants-v2\0")
    .digest();
}

function grantSecret(env = process.env) {
  return deriveGrantSecret(oauthSecret(env));
}

function grantVerificationSecrets(env = process.env) {
  return oauthVerificationSecrets(env).map(deriveGrantSecret);
}

function deriveConsentSecret(secret) {
  return createHash("sha256")
    .update(secret)
    .update("synchron-mcp-oauth-consent-v1\0")
    .digest();
}

function consentSecret(env = process.env) {
  return deriveConsentSecret(oauthSecret(env));
}

function consentVerificationSecrets(env = process.env) {
  return oauthVerificationSecrets(env).map(deriveConsentSecret);
}

export function getMcpOAuthSecretMode(env = process.env) {
  if (dedicatedOAuthSecret(env)) return "dedicated";
  legacyOAuthSecret(env);
  return "legacy_fallback";
}

export function isMcpOAuthConfigured(env = process.env) {
  try {
    return Boolean(resolveMcpResourceUrl(env) && oauthSecret(env));
  } catch {
    return false;
  }
}

export function getMcpProtectedResourceMetadata(
  env = process.env,
  { host } = {},
) {
  const resource = resolveMcpResourceForHost(host, env);
  return {
    resource,
    authorization_servers: [resolveMcpIssuerUrl(env)],
    scopes_supported: MCP_SCOPES,
  };
}

export function getMcpAuthorizationServerMetadata(env = process.env) {
  const issuer = resolveMcpIssuerUrl(env);
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    client_id_metadata_document_supported: true,
    token_endpoint_auth_methods_supported: ["none"],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: MCP_AUTHORIZATION_SCOPES,
  };
}

export function requiredScopesForMcpTool(name) {
  if (
    [
      "talk_to_novarium",
      "send_message",
      "read_reply",
      "list_threads",
      "read_history",
      "continue_session",
      "save_conversation",
      "suggest_memory",
    ].includes(name)
  ) {
    return [MCP_AGENT_CHAT_SCOPE];
  }
  if (
    [
      "prepare_memory_write",
      "confirm_memory_write",
      "prepare_memory_delete",
      "confirm_memory_delete",
      "update_avatar_profile",
    ].includes(name)
  ) {
    return [MCP_MEMORY_WRITE_SCOPE];
  }
  // Its own narrow write scope: neither a chat grant nor a general task-write
  // grant is enough to return an agent result.
  if (name === "complete_claude_agent_task") {
    return [MCP_READ_SCOPE, MCP_AGENT_RESULT_SCOPE];
  }
  if (["claim_assistant_relay_task", "complete_assistant_relay_task"].includes(name)) {
    return [MCP_READ_SCOPE, MCP_TASKS_WRITE_SCOPE];
  }
  if (
    [
      "create_task_draft",
      "add_task_note",
      "link_task_to_project",
      "prepare_task_status_change",
      "confirm_task_status_change",
    ].includes(name)
  ) {
    return [MCP_TASKS_WRITE_SCOPE];
  }
  if (
    [
      "list_google_drive_files",
      "search_gmail",
      "list_google_calendar_events",
      "suggest_calendar_slots",
      "search_google_contacts",
    ].includes(name)
  ) {
    return [MCP_GOOGLE_READ_SCOPE];
  }
  if (
    [
      "create_gmail_draft",
      "prepare_gmail_send",
      "prepare_gmail_delete",
      "confirm_google_action",
      "prepare_calendar_event",
      "confirm_calendar_event",
      "prepare_google_contact",
    ].includes(name)
  ) {
    return [MCP_GOOGLE_WRITE_SCOPE];
  }
  if (
    ["list_action_history", "list_recent_errors", "read_runtime_logs"].includes(
      name,
    )
  ) {
    return [MCP_AUDIT_READ_SCOPE];
  }
  if (["generate_video", "publish_video_to_youtube"].includes(name)) {
    return [MCP_MEDIA_WRITE_SCOPE];
  }
  if (["prepare_github_change", "confirm_github_change"].includes(name)) {
    return [MCP_GITHUB_WRITE_SCOPE];
  }
  if (
    ["prepare_google_cloud_action", "confirm_google_cloud_action"].includes(
      name,
    )
  ) {
    return [MCP_INFRASTRUCTURE_WRITE_SCOPE];
  }
  return name === "prepare_github_merged_branch_cleanup" ||
    name === "confirm_github_merged_branch_cleanup"
    ? [MCP_GITHUB_WRITE_SCOPE]
    : [MCP_READ_SCOPE];
}

export function allowsAnonymousMcpTool(name) {
  return name === "get_google_cloud_runtime_status";
}

export function mcpToolSecuritySchemes(name) {
  const oauth2 = Object.freeze({
    type: "oauth2",
    scopes: Object.freeze(requiredScopesForMcpTool(name)),
  });
  return allowsAnonymousMcpTool(name)
    ? Object.freeze([Object.freeze({ type: "noauth" }), oauth2])
    : Object.freeze([oauth2]);
}

export function buildMcpAuthenticateChallenge(
  scopes = [MCP_READ_SCOPE],
  env = process.env,
  { error, description, host } = {},
) {
  const safeHeaderValue = (value) =>
    String(value).replace(/[^\x20-\x7E]|["\\]/gu, "");
  const origin = new URL(resolveMcpResourceForHost(host, env)).origin;
  const values = [
    `resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
    `scope="${scopes.join(" ")}"`,
  ];
  if (error) values.push(`error="${safeHeaderValue(error)}"`);
  if (description) {
    values.push(`error_description="${safeHeaderValue(description)}"`);
  }
  return `Bearer ${values.join(", ")}`;
}

function encryptPayload(prefix, payload, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), "utf8"),
    cipher.final(),
  ]);
  return `${prefix}.${Buffer.concat([
    iv,
    cipher.getAuthTag(),
    ciphertext,
  ]).toString("base64url")}`;
}

function decryptPayload(value, prefix, key) {
  if (typeof value !== "string" || !value.startsWith(`${prefix}.`)) return null;
  try {
    const data = Buffer.from(value.slice(prefix.length + 1), "base64url");
    if (data.length < 29) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    decipher.setAuthTag(data.subarray(12, 28));
    const plaintext = Buffer.concat([
      decipher.update(data.subarray(28)),
      decipher.final(),
    ]).toString("utf8");
    return JSON.parse(plaintext);
  } catch {
    return null;
  }
}

function decryptPayloadWithFallback(value, prefix, keys) {
  for (const key of keys) {
    const payload = decryptPayload(value, prefix, key);
    if (payload) return payload;
  }
  return null;
}

function parseScopes(value) {
  const scopes = [...new Set(String(value || MCP_READ_SCOPE).split(/\s+/u))]
    .map((scope) => scope.trim())
    .filter(Boolean);
  if (
    scopes.length === 0 ||
    scopes.some((scope) => !MCP_AUTHORIZATION_SCOPES.includes(scope))
  ) {
    throw new McpOAuthError(
      "Поисканите MCP права не се поддържат.",
      400,
      "invalid_scope",
    );
  }
  return scopes;
}

function requiresOwnerRole(scopes = []) {
  return scopes.some((scope) => MCP_OWNER_ONLY_SCOPES.includes(scope));
}

function isAllowedOpenAiClientId(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    return (
      host === "chatgpt.com" ||
      host.endsWith(".chatgpt.com") ||
      host === "openai.com" ||
      host.endsWith(".openai.com")
    );
  } catch {
    return false;
  }
}

// Public native clients have no client secret. Each callback and scope must be
// explicitly registered by the operator; PKCE and browser consent still apply.
export const ANTIGRAVITY_CLIENT_ID = "synchron-antigravity";
export const ANTIGRAVITY_APP_CALLBACK =
  "https://antigravity.google/oauth-callback";
export const GOOGLE_AGENT_CLIENT_IDS = Object.freeze([
  "synchron-gemini-cli",
  ANTIGRAVITY_CLIENT_ID,
]);
export function isAntigravityClientId(clientId) {
  return String(clientId || "") === ANTIGRAVITY_CLIENT_ID;
}

export const CLAUDE_CLIENT_ID = "novariumai-claude";
// The old name stays valid for connectors that were added with it.
export const LEGACY_CLAUDE_CLIENT_ID = "synchron-claude";
export const CLAUDE_CLIENT_IDS = Object.freeze([
  CLAUDE_CLIENT_ID,
  LEGACY_CLAUDE_CLIENT_ID,
]);
export function isClaudeClientId(clientId) {
  return CLAUDE_CLIENT_IDS.includes(String(clientId || ""));
}
export const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
// Claude asks for the scope of whichever tool it called first and, on a 403,
// for the missing scope alone. One sign-in therefore always grants the whole
// Claude bundle, so a later chat tool does not trap the connector in
// "Sign-in required". Claude is owner-only, so the read-only audit scope
// (action history, recent errors, runtime logs) is part of the bundle too.
// The owner explicitly allowed Google Cloud changes from Claude (2026-11-26):
// each one is still a prepared, exact, audited action that needs a separate
// confirm call. Memory, task, GitHub and Google Workspace writes stay out.
// Videos (2026-11-27): the owner asked the agent to make and upload them.
export const CLAUDE_SCOPES = Object.freeze([
  MCP_READ_SCOPE,
  MCP_AGENT_CHAT_SCOPE,
  MCP_AUDIT_READ_SCOPE,
  MCP_INFRASTRUCTURE_WRITE_SCOPE,
  MCP_MEDIA_WRITE_SCOPE,
  MCP_OFFLINE_ACCESS_SCOPE,
]);

// Claude is the owner's personal connector; member accounts are refused at
// consent, code, refresh and on every tool call, so an old grant stops too.
function assertClientAllowedForRole(clientId, role, code = "access_denied") {
  if (isClaudeClientId(clientId) && role !== "owner") {
    throw new McpOAuthError(
      "Claude е достъпен само за собственика на NovariumAI.",
      403,
      code,
    );
  }
  if (isAntigravityClientId(clientId) && role !== "owner") {
    throw new McpOAuthError(
      "Antigravity е достъпен само за собственика на NovariumAI.",
      403,
      code,
    );
  }
}

function registeredClaudeClient(clientId, env) {
  if (!isClaudeClientId(clientId) || env.MCP_CLAUDE_OAUTH_ENABLED !== "true")
    return null;
  // The result scope joins the bundle only after the owner switches it on, and
  // only through a new consent: existing grants keep their recorded scopes.
  const scopes =
    env.MCP_CLAUDE_AGENT_RESULT_ENABLED === "true"
      ? Object.freeze([...CLAUDE_SCOPES, MCP_AGENT_RESULT_SCOPE])
      : CLAUDE_SCOPES;
  return {
    client_id: clientId,
    client_name: "Claude",
    redirect_uris: [CLAUDE_CALLBACK],
    allowedScopes: scopes,
    grantedScopes: scopes,
    token_endpoint_auth_method: "none",
  };
}

function registeredGoogleAgentClient(clientId, env) {
  if (!GOOGLE_AGENT_CLIENT_IDS.includes(clientId)) return null;
  try {
    const raw = env.MCP_GOOGLE_OAUTH_CLIENTS || "[]";
    if (raw.length > 16_384) return null;
    const clients = JSON.parse(raw);
    if (!Array.isArray(clients) || clients.length > 2) return null;
    const matches = clients.filter((client) => client?.client_id === clientId);
    if (matches.length !== 1) return null;
    const client = matches[0];
    if (
      typeof client.client_name !== "string" ||
      !client.client_name.trim() ||
      client.client_name.length > 100 ||
      !Array.isArray(client.redirect_uris) ||
      !client.redirect_uris.length ||
      client.redirect_uris.length > 8 ||
      typeof client.scope !== "string" ||
      !client.scope.trim()
    )
      return null;
    for (const value of client.redirect_uris) {
      if (typeof value !== "string") return null;
      if (isAntigravityClientId(clientId)) {
        if (value !== ANTIGRAVITY_APP_CALLBACK) return null;
        continue;
      }
      const url = new URL(value);
      const loopback = ["127.0.0.1", "localhost"].includes(url.hostname);
      if (
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname !== "/oauth/callback" ||
        (url.protocol !== "https:" &&
          !(url.protocol === "http:" && loopback && url.port)) ||
        url.href !== value
      )
        return null;
    }
    return {
      ...client,
      client_name: client.client_name.trim(),
      allowedScopes: parseScopes(client.scope),
      token_endpoint_auth_method: "none",
    };
  } catch {
    return null;
  }
}

function trustedChatGptClientMetadata(clientId, redirectUri) {
  try {
    const clientUrl = new URL(clientId);
    const callbackUrl = new URL(redirectUri);
    const clientSegments = clientUrl.pathname.split("/").filter(Boolean);
    const callbackSegments = callbackUrl.pathname.split("/").filter(Boolean);
    const safeSegment = (segment) =>
      /^[A-Za-z0-9._~-]+$/u.test(segment) &&
      segment !== "." &&
      segment !== "..";

    if (
      clientUrl.origin !== "https://chatgpt.com" ||
      clientUrl.search ||
      clientUrl.hash ||
      clientSegments.length < 3 ||
      clientSegments[0] !== "oauth" ||
      clientSegments.at(-1) !== "client.json" ||
      !clientSegments.slice(1, -1).every(safeSegment) ||
      callbackUrl.origin !== "https://chatgpt.com" ||
      callbackUrl.search ||
      callbackUrl.hash ||
      callbackSegments.length !== 3 ||
      callbackSegments[0] !== "connector" ||
      callbackSegments[1] !== "oauth" ||
      !/^[A-Za-z0-9_-]{6,128}$/u.test(callbackSegments[2])
    ) {
      return null;
    }

    return {
      client_id: clientId,
      client_name: "ChatGPT",
      redirect_uris: [redirectUri],
      token_endpoint_auth_methods_supported: ["none"],
    };
  } catch {
    return null;
  }
}

export async function validateMcpAuthorizationRequest(
  input,
  { env = process.env, fetchImpl = fetch } = {},
) {
  const resource = String(input?.resource || "");
  const clientId = String(input?.client_id || "").trim();
  const redirectUri = String(input?.redirect_uri || "").trim();
  const state = String(input?.state || "").trim();
  const codeChallenge = String(input?.code_challenge || "").trim();

  if (input?.response_type !== "code") {
    throw new McpOAuthError("Поддържа се само authorization code.");
  }
  const googleClient =
    registeredGoogleAgentClient(clientId, env) ||
    registeredClaudeClient(clientId, env);
  if (!googleClient && !isAllowedOpenAiClientId(clientId)) {
    throw new McpOAuthError("Непознат OAuth клиент.", 400, "invalid_client");
  }
  if (!state || state.length > 1_000) {
    throw new McpOAuthError("Липсва валидно OAuth състояние.");
  }
  if (
    input?.code_challenge_method !== "S256" ||
    !/^[A-Za-z0-9_-]{43,128}$/u.test(codeChallenge)
  ) {
    throw new McpOAuthError("Изисква се PKCE S256.");
  }
  if (
    !isAllowedMcpResourceUrl(resource, env) ||
    (googleClient &&
      resource !== resolveMcpResourceUrl(env) &&
      !resolveMcpAlternateResourceUrls(env).includes(resource))
  ) {
    throw new McpOAuthError("Невалиден MCP resource.", 400, "invalid_target");
  }

  let metadata = googleClient;
  if (!metadata) {
    try {
      const response = await fetchImpl(clientId, {
        headers: { Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) throw new Error("CLIENT_METADATA_UNAVAILABLE");
      metadata = await response.json();
    } catch {
      metadata = trustedChatGptClientMetadata(clientId, redirectUri);
      if (!metadata) {
        throw new McpOAuthError(
          "OAuth клиентът не може да бъде проверен.",
          400,
          "invalid_client",
        );
      }
    }
  }

  if (
    metadata?.client_id !== clientId ||
    typeof metadata?.client_name !== "string" ||
    !metadata.client_name.trim() ||
    !Array.isArray(metadata.redirect_uris) ||
    !metadata.redirect_uris.includes(redirectUri) ||
    !(
      metadata.token_endpoint_auth_method === "none" ||
      metadata.token_endpoint_auth_methods_supported?.includes?.("none")
    )
  ) {
    throw new McpOAuthError(
      "OAuth callback адресът не е разрешен от клиента.",
      400,
      "invalid_client",
    );
  }

  const scopes = parseScopes(input?.scope);
  const forChatGpt = resource === resolveChatGptMcpResource(env);
  if (
    forChatGpt
      ? !scopes.includes(CHATGPT_MCP_SCOPE) ||
        scopes.some(
          (scope) =>
            scope !== CHATGPT_MCP_SCOPE && scope !== MCP_OFFLINE_ACCESS_SCOPE,
        )
      : scopes.includes(CHATGPT_MCP_SCOPE)
  ) {
    throw new McpOAuthError(
      "Права извън обхвата на тази връзка.",
      400,
      "invalid_scope",
    );
  }
  if (
    scopes.includes(MCP_AGENT_RESULT_SCOPE) &&
    !isClaudeClientId(clientId)
  ) {
    throw new McpOAuthError(
      "Правото за резултат от Claude агент е само за Claude конектора.",
      400,
      "invalid_scope",
    );
  }
  // Claude may ask for every scope the protected-resource metadata lists
  // (including write scopes) on a fresh connect. Its token is always the fixed
  // Claude bundle, so the request is narrowed instead of refused; write and
  // other non-bundle scopes are simply not granted.
  if (
    googleClient &&
    !googleClient.grantedScopes &&
    scopes.some((scope) => !googleClient.allowedScopes.includes(scope))
  ) {
    throw new McpOAuthError(
      "Поисканите права не са разрешени за този агент.",
      400,
      "invalid_scope",
    );
  }
  return {
    clientId,
    clientName: metadata.client_name.trim(),
    redirectUri,
    state,
    codeChallenge,
    resource,
    scopes: googleClient?.grantedScopes
      ? [...googleClient.grantedScopes]
      : scopes,
  };
}

export function createMcpAuthorizationCode(
  request,
  identity,
  env = process.env,
) {
  if (!identity?.id || !identity?.memoryOwnerId || !identity?.role) {
    throw new McpOAuthError("Липсва валиден NovariumAI профил.", 401);
  }
  assertClientAllowedForRole(request.clientId, identity.role);
  if (requiresOwnerRole(request.scopes) && identity.role !== "owner") {
    throw new McpOAuthError(
      "MCP записът е достъпен само за собственика.",
      403,
      "access_denied",
    );
  }
  const now = Math.floor(Date.now() / 1_000);
  return encryptPayload(
    "sx-code",
    {
      typ: "authorization_code",
      jti: randomBytes(18).toString("base64url"),
      grantId: randomBytes(18).toString("base64url"),
      iss: resolveMcpIssuerUrl(env),
      aud: request.resource,
      clientId: request.clientId,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
      scopes: request.scopes,
      subject: String(identity.id),
      memoryOwnerId: String(identity.memoryOwnerId),
      role: String(identity.role),
      iat: now,
      exp: now + AUTHORIZATION_CODE_TTL_SECONDS,
    },
    grantSecret(env),
  );
}

function safeStringEqual(left, right) {
  const a = Buffer.from(String(left), "utf8");
  const b = Buffer.from(String(right), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function consentRequest(request) {
  return {
    clientId: String(request.clientId),
    clientName: String(request.clientName || "ChatGPT"),
    redirectUri: String(request.redirectUri),
    state: String(request.state),
    codeChallenge: String(request.codeChallenge),
    resource: String(request.resource),
    scopes: [...request.scopes],
  };
}

export function createMcpConsentToken(
  request,
  identity,
  env = process.env,
  now = Math.floor(Date.now() / 1_000),
) {
  if (!identity?.id) {
    throw new McpOAuthError("Липсва валиден NovariumAI профил.", 401);
  }
  assertClientAllowedForRole(request.clientId, identity.role);
  return encryptPayload(
    "sx-consent",
    {
      typ: "consent",
      subject: String(identity.id),
      request: consentRequest(request),
      iat: now,
      exp: now + CONSENT_TOKEN_TTL_SECONDS,
    },
    consentSecret(env),
  );
}

export function resolveMcpConsentRequest(
  token,
  identity,
  env = process.env,
  now = Math.floor(Date.now() / 1_000),
) {
  const payload = decryptPayloadWithFallback(
    String(token || ""),
    "sx-consent",
    consentVerificationSecrets(env),
  );
  if (
    !payload ||
    payload.typ !== "consent" ||
    payload.iat > now + 60 ||
    payload.exp <= now ||
    payload.exp - payload.iat !== CONSENT_TOKEN_TTL_SECONDS ||
    !safeStringEqual(payload.subject, String(identity?.id || "")) ||
    !payload.request ||
    !isAllowedMcpResourceUrl(payload.request.resource, env) ||
    !Array.isArray(payload.request.scopes)
  ) {
    throw new McpOAuthError("Невалидно потвърждение.", 403, "access_denied");
  }
  return consentRequest({
    ...payload.request,
    scopes: parseScopes(payload.request.scopes.join(" ")),
  });
}

// Where a consent form goes after "Разреши" or "Откажи", read from the form's
// own token before the person's sign-in is known. It serves only the page
// that sends the same form once more after a passing sign-in fault: that
// page's form-action must allow the redirect to this callback. A token that
// is not ours or has run out gives null, and the retry then fails the full
// check in resolveMcpConsentRequest.
export function peekMcpConsentCallback(
  token,
  env = process.env,
  now = Math.floor(Date.now() / 1_000),
) {
  let payload = null;
  try {
    payload = decryptPayloadWithFallback(
      String(token || ""),
      "sx-consent",
      consentVerificationSecrets(env),
    );
  } catch {
    return null;
  }
  if (
    !payload ||
    payload.typ !== "consent" ||
    payload.iat > now + 60 ||
    payload.exp <= now ||
    payload.exp - payload.iat !== CONSENT_TOKEN_TTL_SECONDS ||
    typeof payload.request?.clientId !== "string" ||
    !URL.canParse(String(payload.request?.redirectUri || ""))
  ) {
    return null;
  }
  return {
    clientId: payload.request.clientId,
    redirectUri: payload.request.redirectUri,
  };
}

export function validateMcpConsentToken(
  token,
  request,
  identity,
  env = process.env,
  now = Math.floor(Date.now() / 1_000),
) {
  const trustedRequest = resolveMcpConsentRequest(token, identity, env, now);
  if (
    !safeStringEqual(
      JSON.stringify(trustedRequest),
      JSON.stringify(consentRequest(request)),
    )
  ) {
    throw new McpOAuthError("Невалидно потвърждение.", 403, "access_denied");
  }
  return true;
}

function wasTokenConsumed(store, tokenId, now) {
  for (const [storedId, expiresAt] of store) {
    if (expiresAt <= now) store.delete(storedId);
  }
  return store.has(tokenId);
}

function markTokenConsumed(store, tokenId, expiresAt) {
  store.set(tokenId, expiresAt);
  while (store.size > MAX_CONSUMED_TOKEN_RECORDS) {
    store.delete(store.keys().next().value);
  }
}

function replayStore(grantType) {
  return grantType === "authorization_code"
    ? consumedAuthorizationCodes
    : consumedRefreshTokens;
}

function replayRecordId(grantType, tokenId) {
  return createHash("sha256")
    .update(String(grantType))
    .update("\0")
    .update(String(tokenId))
    .digest("hex");
}

function mcpGrantUnavailable(message) {
  return new McpOAuthError(
    message || "MCP OAuth разрешенията временно не са достъпни.",
    503,
    "temporarily_unavailable",
  );
}

function inactiveMcpGrant(errorCode = "invalid_grant") {
  return new McpOAuthError(
    "MCP OAuth разрешението липсва или е отнето.",
    errorCode === "invalid_token" ? 401 : 400,
    errorCode,
  );
}

function normalizeGrantRecord(source, fallbackId = "") {
  if (!source || typeof source !== "object") return null;
  const scopes = Array.isArray(source.scopes)
    ? [...new Set(source.scopes.map(String))]
    : [];
  const issuedAtMs = Date.parse(String(source.issuedAt || ""));
  if (!Number.isFinite(issuedAtMs)) return null;
  const expiresAtMs = source.expiresAt
    ? Date.parse(String(source.expiresAt))
    : issuedAtMs + REFRESH_TOKEN_TTL_SECONDS * 1_000;
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= issuedAtMs) return null;
  const issuedAt = new Date(issuedAtMs).toISOString();
  const expiresAt = new Date(expiresAtMs).toISOString();
  const record = {
    grantId: String(source.grantId || fallbackId),
    subject: String(source.subject || ""),
    memoryOwnerId: String(source.memoryOwnerId || ""),
    role: String(source.role || ""),
    clientId: String(source.clientId || ""),
    scopes,
    issuedAt,
    expiresAt,
    lastUsedAt: source.lastUsedAt ? String(source.lastUsedAt) : null,
    revokedAt: source.revokedAt ? String(source.revokedAt) : null,
  };
  return record.grantId &&
    record.subject &&
    record.memoryOwnerId &&
    record.role &&
    record.clientId &&
    record.scopes.length > 0 &&
    record.issuedAt &&
    record.expiresAt
    ? record
    : null;
}

function mcpGrantRecord(
  payload,
  issuedAt = payload.iat,
  expiresAt = payload.exp,
) {
  return normalizeGrantRecord({
    grantId: payload.grantId,
    subject: payload.subject,
    memoryOwnerId: payload.memoryOwnerId,
    role: payload.role,
    clientId: payload.clientId,
    scopes: payload.scopes,
    issuedAt: new Date(Number(issuedAt) * 1_000).toISOString(),
    expiresAt: new Date(Number(expiresAt) * 1_000).toISOString(),
    lastUsedAt: null,
    revokedAt: null,
  });
}

function mcpGrantMatches(record, identity) {
  const subject = String(identity?.subject || identity?.id || "");
  const scopes = Array.isArray(identity?.scopes)
    ? [...new Set(identity.scopes.map(String))].sort()
    : null;
  return Boolean(
    record &&
    (!subject || record.subject === subject) &&
    (!identity?.memoryOwnerId ||
      record.memoryOwnerId === String(identity.memoryOwnerId)) &&
    (!identity?.role || record.role === String(identity.role)) &&
    (!identity?.clientId || record.clientId === String(identity.clientId)) &&
    (!scopes ||
      safeStringEqual(
        JSON.stringify([...record.scopes].sort()),
        JSON.stringify(scopes),
      )),
  );
}

function legacyGrantId(payload) {
  return `legacy_${createHash("sha256")
    .update(String(payload.iss))
    .update("\0")
    .update(String(payload.clientId))
    .update("\0")
    .update(String(payload.subject))
    .update("\0")
    .update(String(payload.jti))
    .digest("base64url")}`;
}

function withMcpGrantId(payload) {
  return payload.grantId
    ? payload
    : { ...payload, grantId: legacyGrantId(payload) };
}

export function requiresPersistentMcpGrantStore(env = process.env) {
  return env.NODE_ENV === "production";
}

async function loadMcpGrant(
  grantId,
  { env = process.env, firestoreStore = null } = {},
) {
  const local = localMcpGrants.get(grantId) || null;
  const backend = resolvePersistenceBackend(env);
  if (backend === "firestore") {
    try {
      const document = await getFirestoreMcpStore(env, firestoreStore).getGrant(
        grantId,
      );
      const source = document?.data || null;
      // Outside production a lost durable record falls back to the local
      // copy, so a grant revoked here stays revoked.
      if (!source) return requiresPersistentMcpGrantStore(env) ? null : local;
      const record = normalizeGrantRecord(source, grantId);
      if (!record) {
        return { grantId, invalid: true, revokedAt: "invalid" };
      }
      localMcpGrants.set(grantId, record);
      return record;
    } catch {
      if (requiresPersistentMcpGrantStore(env)) {
        throw mcpGrantUnavailable();
      }
    }
    return local;
  }
  if (requiresPersistentMcpGrantStore(env)) {
    throw mcpGrantUnavailable(
      "MCP OAuth хранилището за разрешения не е конфигурирано.",
    );
  }
  return local;
}

async function persistMcpGrant(
  payload,
  {
    env = process.env,
    firestoreStore = null,
    issuedAt = payload.iat,
    expiresAt = payload.exp,
  } = {},
) {
  const record = mcpGrantRecord(payload, issuedAt, expiresAt);
  if (!record) throw inactiveMcpGrant();

  const local = localMcpGrants.get(record.grantId);
  if (local && !requiresPersistentMcpGrantStore(env)) {
    if (!mcpGrantMatches(local, record) || local.revokedAt) {
      throw inactiveMcpGrant();
    }
    return local;
  }
  if (local && requiresPersistentMcpGrantStore(env)) {
    const durable = await loadMcpGrant(record.grantId, {
      env,
      firestoreStore,
    });
    if (!mcpGrantMatches(durable, record) || durable?.revokedAt) {
      throw inactiveMcpGrant();
    }
    return durable;
  }

  const backend = resolvePersistenceBackend(env);
  if (backend === "firestore") {
    try {
      await getFirestoreMcpStore(env, firestoreStore).createGrant(
        record.grantId,
        record,
      );
      localMcpGrants.set(record.grantId, record);
      return record;
    } catch (error) {
      if (isFirestoreAlreadyExists(error)) {
        const existing = await loadMcpGrant(record.grantId, {
          env,
          firestoreStore,
        });
        if (mcpGrantMatches(existing, record) && !existing.revokedAt) {
          return existing;
        }
        throw inactiveMcpGrant();
      }
      if (requiresPersistentMcpGrantStore(env)) {
        throw mcpGrantUnavailable();
      }
    }
  } else if (requiresPersistentMcpGrantStore(env)) {
    throw mcpGrantUnavailable(
      "MCP OAuth хранилището за разрешения не е конфигурирано.",
    );
  }

  localMcpGrants.set(record.grantId, record);
  return record;
}

async function touchMcpGrant(
  record,
  {
    env = process.env,
    firestoreStore = null,
    now = Date.now(),
    expiresAt = record.expiresAt,
  } = {},
) {
  const lastUsedAt = new Date(now).toISOString();
  const updated = {
    ...record,
    lastUsedAt,
    expiresAt: new Date(expiresAt).toISOString(),
  };
  const backend = resolvePersistenceBackend(env);
  if (backend === "firestore") {
    try {
      const result = await getFirestoreMcpStore(
        env,
        firestoreStore,
      ).mutateGrant(record.grantId, (source) => {
        const current = normalizeGrantRecord(source, record.grantId);
        if (!mcpGrantMatches(current, record) || current?.revokedAt) {
          throw inactiveMcpGrant();
        }
        return { ...current, lastUsedAt, expiresAt: updated.expiresAt };
      });
      if (!result) throw inactiveMcpGrant();
    } catch (error) {
      if (error instanceof McpOAuthError) throw error;
      if (requiresPersistentMcpGrantStore(env)) {
        throw mcpGrantUnavailable();
      }
    }
  } else if (requiresPersistentMcpGrantStore(env)) {
    throw mcpGrantUnavailable(
      "MCP OAuth хранилището за разрешения не е конфигурирано.",
    );
  }
  localMcpGrants.set(record.grantId, updated);
  return updated;
}

export async function assertMcpGrantActive(
  identity,
  {
    env = process.env,
    firestoreStore = null,
    touch = false,
    now = Date.now(),
    expiresAt,
    errorCode = "invalid_token",
  } = {},
) {
  if (!identity?.grantId) {
    // Tokens minted before grant management expire within one hour. Let those
    // already-active access tokens finish naturally; every legacy refresh is
    // migrated to a durable grant before new tokens are issued.
    return {
      grantId: null,
      subject: String(identity?.subject || identity?.id || ""),
      memoryOwnerId: String(identity?.memoryOwnerId || ""),
      role: String(identity?.role || ""),
      clientId: String(identity?.clientId || ""),
      scopes: Array.isArray(identity?.scopes) ? [...identity.scopes] : [],
      issuedAt: null,
      expiresAt: null,
      lastUsedAt: null,
      revokedAt: null,
      legacy: true,
    };
  }

  let record = await loadMcpGrant(String(identity.grantId), {
    env,
    firestoreStore,
  });
  if (!record && !requiresPersistentMcpGrantStore(env)) {
    record = mcpGrantRecord(
      {
        ...identity,
        subject: identity.subject || identity.id,
        iat: Math.floor(now / 1_000),
        exp: Math.floor(now / 1_000) + REFRESH_TOKEN_TTL_SECONDS,
      },
      Math.floor(now / 1_000),
    );
    if (record) localMcpGrants.set(record.grantId, record);
  }
  if (
    !record ||
    record.revokedAt ||
    Date.parse(record.expiresAt) <= now ||
    !mcpGrantMatches(record, identity)
  ) {
    throw inactiveMcpGrant(errorCode);
  }
  return touch
    ? touchMcpGrant(record, {
        env,
        firestoreStore,
        now,
        expiresAt,
      })
    : record;
}

export async function listActiveMcpGrants({
  subject,
  env = process.env,
  firestoreStore = null,
  limit = 100,
  now = Date.now(),
} = {}) {
  const cleanSubject = String(subject || "").trim();
  if (!cleanSubject) {
    throw new McpOAuthError("Липсва собственик на MCP OAuth разрешенията.");
  }
  const safeLimit = Math.min(
    Math.max(Number.parseInt(limit, 10) || 100, 1),
    100,
  );

  const backend = resolvePersistenceBackend(env);
  if (backend === "firestore") {
    try {
      const documents = await getFirestoreMcpStore(
        env,
        firestoreStore,
      ).listGrantsBySubject(cleanSubject, 1_000);
      return documents
        .map((document) => normalizeGrantRecord(document.data, document.id))
        .filter(
          (record) =>
            record && !record.revokedAt && Date.parse(record.expiresAt) > now,
        )
        .sort((left, right) =>
          String(right.issuedAt).localeCompare(left.issuedAt),
        )
        .slice(0, safeLimit);
    } catch {
      if (requiresPersistentMcpGrantStore(env)) {
        throw mcpGrantUnavailable();
      }
    }
  } else if (requiresPersistentMcpGrantStore(env)) {
    throw mcpGrantUnavailable(
      "MCP OAuth хранилището за разрешения не е конфигурирано.",
    );
  }

  return [...localMcpGrants.values()]
    .filter(
      (record) =>
        record.subject === cleanSubject &&
        !record.revokedAt &&
        Date.parse(record.expiresAt) > now,
    )
    .sort((left, right) => String(right.issuedAt).localeCompare(left.issuedAt))
    .slice(0, safeLimit);
}

export async function revokeMcpGrants({
  subject,
  grantId,
  env = process.env,
  firestoreStore = null,
  now = Date.now(),
} = {}) {
  const cleanSubject = String(subject || "").trim();
  const cleanGrantId = String(grantId || "").trim();
  if (!cleanSubject) {
    throw new McpOAuthError("Липсва собственик на MCP OAuth разрешенията.");
  }
  const revokedAt = new Date(now).toISOString();
  let localRevoked = 0;
  for (const [id, record] of localMcpGrants) {
    if (
      record.subject === cleanSubject &&
      !record.revokedAt &&
      (!cleanGrantId || id === cleanGrantId)
    ) {
      localMcpGrants.set(id, { ...record, revokedAt });
      localRevoked += 1;
    }
  }

  const backend = resolvePersistenceBackend(env);
  if (backend === "firestore") {
    try {
      return await getFirestoreMcpStore(env, firestoreStore).revokeGrants({
        subject: cleanSubject,
        grantId: cleanGrantId,
        revokedAt,
      });
    } catch {
      if (requiresPersistentMcpGrantStore(env)) {
        throw mcpGrantUnavailable(
          "MCP OAuth отнемането не можа да бъде потвърдено.",
        );
      }
      return localRevoked;
    }
  }
  if (requiresPersistentMcpGrantStore(env)) {
    throw mcpGrantUnavailable(
      "MCP OAuth хранилището за разрешения не е конфигурирано.",
    );
  }
  return localRevoked;
}

function cleanGrantOwner({ subject, memoryOwnerId } = {}) {
  const cleanSubject = String(subject || "").trim();
  if (!cleanSubject) {
    throw new McpOAuthError("Липсва собственик на MCP OAuth разрешенията.");
  }
  return {
    subject: cleanSubject,
    memoryOwnerId: String(memoryOwnerId || "").trim(),
  };
}

// A grant record of the person: same sign-in id, or same data owner id.
function isOwnersLocalGrant(record, owner) {
  return Boolean(
    record &&
    !record.deleted &&
    (record.subject === owner.subject ||
      (owner.memoryOwnerId && record.memoryOwnerId === owner.memoryOwnerId)),
  );
}

// What memory keeps of a deleted grant: its id and when it went, so this
// server keeps refusing its tokens. No personal data.
function deletedMcpGrantMarker(grantId, deletedAt) {
  return { grantId, revokedAt: deletedAt, deleted: true };
}

// Deletion marker ids: one-way hashes of the sign-in id and of the data
// owner id, so a marker names nobody.
function deletedOwnerMarkerIds({ subject, memoryOwnerId } = {}) {
  const cleanSubject = String(subject || "").trim();
  const cleanOwner = String(memoryOwnerId || "").trim();
  return [
    ...(cleanSubject ? [replayRecordId("deleted-subject", cleanSubject)] : []),
    ...(cleanOwner ? [replayRecordId("deleted-owner", cleanOwner)] : []),
  ];
}

function deletedOwnerMarker(nowMs) {
  const deletedAtEpoch = Math.floor(Number(nowMs) / 1_000);
  const expiresAtEpoch = deletedAtEpoch + DELETED_OWNER_MARKER_TTL_SECONDS;
  return {
    kind: "deleted-owner",
    refusesCodesIssuedUntil: deletedAtEpoch + DELETED_OWNER_CODE_WINDOW_SECONDS,
    expiresAt: new Date(expiresAtEpoch * 1_000).toISOString(),
    expiresAtEpoch,
  };
}

// An expired marker refuses nothing more: every code it covers has expired.
function pruneDeletedMcpOwners(nowEpoch = Math.floor(Date.now() / 1_000)) {
  for (const [id, marker] of deletedMcpOwners) {
    if (!(Number(marker.expiresAtEpoch) > nowEpoch)) {
      deletedMcpOwners.delete(id);
    }
  }
}

// True when the code's sign-in id or data owner id has a deletion marker
// that covers the moment the code was issued. Production fails closed when
// the markers cannot be read.
async function isMcpCodeOwnerDeleted(payload, { env, firestoreStore }) {
  const issuedAt = Number(payload.iat);
  const refuses = (marker) =>
    Boolean(marker) && !(issuedAt > Number(marker.refusesCodesIssuedUntil));
  const ids = deletedOwnerMarkerIds(payload);
  pruneDeletedMcpOwners();
  if (ids.some((id) => refuses(deletedMcpOwners.get(id)))) return true;
  if (resolvePersistenceBackend(env) !== "firestore") return false;
  try {
    const store = getFirestoreMcpStore(env, firestoreStore);
    const markers = await Promise.all(
      ids.map((id) => store.getOwnerDeletion(id)),
    );
    return markers.some((document) => refuses(document?.data));
  } catch {
    if (requiresPersistentMcpGrantStore(env)) throw mcpGrantUnavailable();
    return false;
  }
}

// Removes the grant a refused code made, if any. No token of it was issued.
async function discardMcpGrant(grantId, { env, firestoreStore }) {
  const id = String(grantId || "");
  if (!id) return;
  localMcpGrants.set(id, deletedMcpGrantMarker(id, new Date().toISOString()));
  if (resolvePersistenceBackend(env) !== "firestore") return;
  try {
    await getFirestoreMcpStore(env, firestoreStore).deleteGrant(id);
  } catch {
    // Without a token it connects nothing; the retention cleanup removes it.
  }
}

// A sign-in code issued before its account's grants were deleted, or while
// that deletion ran, connects nothing, and a grant it made goes too.
async function refuseCodeOfDeletedOwner(payload, { env, firestoreStore }) {
  if (!(await isMcpCodeOwnerDeleted(payload, { env, firestoreStore }))) return;
  await discardMcpGrant(payload.grantId, { env, firestoreStore });
  throw new McpOAuthError(
    "Невалиден или изтекъл authorization code.",
    400,
    "invalid_grant",
  );
}

// Account deletion: every grant record of the person goes, by sign-in id and
// by data owner id (exact values only). Stored documents are deleted; this
// server's copies become markers without personal data. In production a
// token whose grant document is gone is refused. A deletion marker written
// first refuses sign-in codes issued before (see refuseCodeOfDeletedOwner).
// Returns how many went.
export async function deleteMcpGrants({
  subject,
  memoryOwnerId,
  env = process.env,
  firestoreStore = null,
  now = Date.now(),
} = {}) {
  const owner = cleanGrantOwner({ subject, memoryOwnerId });
  const deletedAt = new Date(now).toISOString();
  const marker = deletedOwnerMarker(now);
  const markerIds = deletedOwnerMarkerIds(owner);
  pruneDeletedMcpOwners();
  for (const id of markerIds) deletedMcpOwners.set(id, marker);
  let localDeleted = 0;
  for (const [id, record] of localMcpGrants) {
    if (!isOwnersLocalGrant(record, owner)) continue;
    localMcpGrants.set(id, deletedMcpGrantMarker(id, deletedAt));
    localDeleted += 1;
  }

  const backend = resolvePersistenceBackend(env);
  if (backend === "firestore") {
    try {
      const store = getFirestoreMcpStore(env, firestoreStore);
      // The marker goes first: a code exchanged at the same moment then
      // either sees it or has already made a grant the listing below finds.
      await Promise.all(
        markerIds.map((id) => store.markOwnerDeleted(id, marker)),
      );
      return await store.deleteGrantsByOwner(owner);
    } catch {
      if (requiresPersistentMcpGrantStore(env)) {
        throw mcpGrantUnavailable(
          "MCP OAuth разрешенията не можаха да бъдат изтрити.",
        );
      }
      return localDeleted;
    }
  }
  if (requiresPersistentMcpGrantStore(env)) {
    throw mcpGrantUnavailable(
      "MCP OAuth хранилището за разрешения не е конфигурирано.",
    );
  }
  return localDeleted;
}

// The name this server's own client list gives a client; null otherwise.
function knownMcpClientName(clientId, env = process.env) {
  if (isClaudeClientId(clientId)) return "Claude";
  if (GOOGLE_AGENT_CLIENT_IDS.includes(clientId)) {
    return registeredGoogleAgentClient(clientId, env)?.client_name || null;
  }
  return isAllowedOpenAiClientId(clientId) ? "ChatGPT" : null;
}

function exportTime(value) {
  const time = Date.parse(String(value || ""));
  return value && Number.isFinite(time) ? new Date(time).toISOString() : null;
}

// One grant as the person reads it in the data copy: what was connected,
// which rights, when, and whether it still works. No ids, tokens or keys.
function exportedMcpGrant(source, fallbackId, env, now) {
  const data = source && typeof source === "object" ? source : {};
  const record = normalizeGrantRecord(data, fallbackId);
  const clientId =
    typeof data.clientId === "string" ? data.clientId.slice(0, 2_048) : "";
  return {
    clientId: clientId || null,
    clientName: knownMcpClientName(clientId, env),
    scopes: Array.isArray(data.scopes)
      ? [
          ...new Set(
            data.scopes
              .filter((scope) => typeof scope === "string")
              .map((scope) => scope.slice(0, 128)),
          ),
        ]
      : [],
    issuedAt: exportTime(data.issuedAt),
    expiresAt: record?.expiresAt || exportTime(data.expiresAt),
    lastUsedAt: exportTime(data.lastUsedAt),
    revokedAt: exportTime(data.revokedAt),
    status: data.revokedAt
      ? "revoked"
      : record && Date.parse(record.expiresAt) > now
        ? "active"
        : "expired",
  };
}

// The data copy: every grant of the person (active, revoked and expired),
// newest first, without ids, tokens, token hashes or keys.
export async function listMcpGrantsForExport({
  subject,
  memoryOwnerId,
  env = process.env,
  firestoreStore = null,
  now = Date.now(),
} = {}) {
  const owner = cleanGrantOwner({ subject, memoryOwnerId });
  let sources = null;
  const backend = resolvePersistenceBackend(env);
  if (backend === "firestore") {
    try {
      const documents = await getFirestoreMcpStore(
        env,
        firestoreStore,
      ).listGrantsByOwner(owner);
      sources = documents.map((document) => ({
        data: document.data,
        id: document.id,
      }));
    } catch {
      if (requiresPersistentMcpGrantStore(env)) {
        throw mcpGrantUnavailable();
      }
    }
  } else if (requiresPersistentMcpGrantStore(env)) {
    throw mcpGrantUnavailable(
      "MCP OAuth хранилището за разрешения не е конфигурирано.",
    );
  }
  sources ??= [...localMcpGrants.values()]
    .filter((record) => isOwnersLocalGrant(record, owner))
    .map((record) => ({ data: record, id: record.grantId }));
  return sources
    .map(({ data, id }) => exportedMcpGrant(data, id, env, now))
    .sort((left, right) =>
      String(right.issuedAt || "").localeCompare(String(left.issuedAt || "")),
    );
}

function endedBefore(record, cutoff) {
  return ["revokedAt", "expiresAt"].some((field) => {
    const time = Date.parse(String(record?.[field] || ""));
    return Number.isFinite(time) && time <= cutoff;
  });
}

// Site-wide cleanup for the server's timer: grants that ended (revoked,
// deleted or run out) over 30 days ago are deleted; by then every token of
// them has run out too. Up to 20 batches of 50 per run. Then the expired
// one-time markers (used codes and refresh tokens, deletion markers), up to
// 500. Never throws: a failure is logged in one line and the rest goes at
// the next run. Returns how many stored grants went (this server's copies
// outside Firestore).
export async function removeEndedMcpGrants({
  env = process.env,
  firestoreStore = null,
  now = Date.now(),
  batchSize = ENDED_GRANT_CLEANUP_BATCH_SIZE,
  maxBatches = ENDED_GRANT_CLEANUP_MAX_BATCHES,
} = {}) {
  let removed = 0;
  try {
    const cutoff = Number(now) - ENDED_GRANT_RETENTION_MS;
    const nowEpoch = Math.floor(Number(now) / 1_000);
    pruneDeletedMcpOwners(nowEpoch);
    let localRemoved = 0;
    for (const [id, record] of localMcpGrants) {
      if (!endedBefore(record, cutoff)) continue;
      localMcpGrants.delete(id);
      localRemoved += 1;
    }
    if (resolvePersistenceBackend(env) !== "firestore") return localRemoved;

    const store = getFirestoreMcpStore(env, firestoreStore);
    const before = new Date(cutoff).toISOString();
    const size = Math.min(Math.max(Math.floor(Number(batchSize)) || 1, 1), 500);
    let batchesLeft = Math.min(
      Math.max(Math.floor(Number(maxBatches)) || 1, 1),
      100,
    );
    for (const field of ["revokedAt", "expiresAt"]) {
      while (batchesLeft > 0) {
        batchesLeft -= 1;
        const { found, deleted } = await store.deleteGrantsEndedBefore(
          field,
          before,
          size,
        );
        removed += deleted;
        if (found < size || deleted === 0) break;
      }
    }
    // Not only after token exchanges: a deletion marker goes within one
    // timer run after it expires. This logs its own failure and never throws.
    await cleanupExpiredMcpReplayRecords({
      env,
      firestoreStore: store,
      now: nowEpoch,
      force: true,
    });
  } catch (error) {
    logSafeError("[MCP OAuth] Ended-grant cleanup failure", error);
  }
  return removed;
}

export function requiresPersistentMcpReplayGuard(env = process.env) {
  return env.NODE_ENV === "production";
}

export async function cleanupExpiredMcpReplayRecords({
  firestoreStore = null,
  env = process.env,
  now = Math.floor(Date.now() / 1_000),
  force = false,
} = {}) {
  if (resolvePersistenceBackend(env) !== "firestore") return false;
  if (activeReplayCleanup) return activeReplayCleanup;
  if (
    !force &&
    lastReplayCleanupAt > 0 &&
    now - lastReplayCleanupAt < REPLAY_CLEANUP_INTERVAL_SECONDS
  ) {
    return false;
  }

  lastReplayCleanupAt = now;
  activeReplayCleanup = getFirestoreMcpStore(env, firestoreStore)
    .cleanupExpiredReplay(now)
    .then(() => true)
    .catch(() => {
      console.error("[MCP OAuth replay] Expired-record cleanup failed.");
      return false;
    })
    .finally(() => {
      activeReplayCleanup = null;
    });
  return activeReplayCleanup;
}

export async function consumeMcpGrantOnce({
  grantType,
  tokenId,
  expiresAt,
  env = process.env,
  firestoreStore = null,
}) {
  const store = replayStore(grantType);
  const now = Math.floor(Date.now() / 1_000);
  if (wasTokenConsumed(store, tokenId, now)) return false;

  const backend = resolvePersistenceBackend(env);
  if (backend === "firestore") {
    const firestoreReplayStore = getFirestoreMcpStore(env, firestoreStore);
    const replayId = replayRecordId(grantType, tokenId);
    const claimId = randomBytes(16).toString("base64url");
    let durableClaimCreated = false;
    try {
      await firestoreReplayStore.createReplay(replayId, {
        grantType,
        claimId,
        expiresAt: new Date(expiresAt * 1_000).toISOString(),
        expiresAtEpoch: Number(expiresAt),
      });
      durableClaimCreated = true;
    } catch (error) {
      if (isFirestoreAlreadyExists(error)) return false;
      try {
        const persisted = await firestoreReplayStore.getReplay(replayId);
        if (persisted?.data?.claimId === claimId) {
          durableClaimCreated = true;
        } else if (persisted) {
          return false;
        }
      } catch {
        // The durable result cannot be proven; production remains fail-closed.
      }
      if (!durableClaimCreated && requiresPersistentMcpReplayGuard(env)) {
        throw new McpOAuthError(
          "MCP OAuth еднократната защита временно не е достъпна.",
          503,
          "temporarily_unavailable",
        );
      }
    }
    if (durableClaimCreated) {
      await cleanupExpiredMcpReplayRecords({
        firestoreStore,
        env,
        now,
      });
    }
  } else if (requiresPersistentMcpReplayGuard(env)) {
    throw new McpOAuthError(
      "MCP OAuth еднократната защита не е конфигурирана.",
      503,
      "temporarily_unavailable",
    );
  }

  markTokenConsumed(store, tokenId, expiresAt);
  return true;
}

function createAccessAndRefreshTokens(payload, env, now) {
  const accessToken = encryptPayload(
    "sx-token",
    {
      typ: "access_token",
      grantId: payload.grantId,
      iss: payload.iss,
      aud: payload.aud,
      clientId: payload.clientId,
      scopes: payload.scopes,
      subject: payload.subject,
      memoryOwnerId: payload.memoryOwnerId,
      role: payload.role,
      iat: now,
      nbf: now - 5,
      exp: now + ACCESS_TOKEN_TTL_SECONDS,
    },
    oauthSecret(env),
  );
  const refreshToken = encryptPayload(
    "sx-refresh",
    {
      typ: "refresh_token",
      jti: randomBytes(18).toString("base64url"),
      grantId: payload.grantId,
      iss: payload.iss,
      aud: payload.aud,
      clientId: payload.clientId,
      scopes: payload.scopes,
      subject: payload.subject,
      memoryOwnerId: payload.memoryOwnerId,
      role: payload.role,
      iat: now,
      exp: now + REFRESH_TOKEN_TTL_SECONDS,
    },
    grantSecret(env),
  );
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    scope: payload.scopes.join(" "),
  };
}

export async function exchangeMcpAuthorizationCode(
  input,
  env = process.env,
  { consumeGrant = consumeMcpGrantOnce, firestoreStore = null } = {},
) {
  const code = String(input?.code || "");
  const payload = decryptPayloadWithFallback(
    code,
    "sx-code",
    grantVerificationSecrets(env),
  );
  const now = Math.floor(Date.now() / 1_000);
  if (
    !payload ||
    payload.typ !== "authorization_code" ||
    payload.iss !== resolveMcpIssuerUrl(env) ||
    !isAllowedMcpResourceUrl(payload.aud, env) ||
    payload.exp <= now
  ) {
    throw new McpOAuthError(
      "Невалиден или изтекъл authorization code.",
      400,
      "invalid_grant",
    );
  }
  if (
    input?.grant_type !== "authorization_code" ||
    !safeStringEqual(input?.client_id, payload.clientId) ||
    !safeStringEqual(input?.redirect_uri, payload.redirectUri) ||
    !safeStringEqual(input?.resource, payload.aud)
  ) {
    throw new McpOAuthError(
      "Authorization code не съвпада със заявката.",
      400,
      "invalid_grant",
    );
  }
  assertClientAllowedForRole(payload.clientId, payload.role, "invalid_grant");
  const verifier = String(input?.code_verifier || "");
  if (!/^[A-Za-z0-9._~-]{43,128}$/u.test(verifier)) {
    throw new McpOAuthError("Невалиден PKCE verifier.", 400, "invalid_grant");
  }
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  if (!safeStringEqual(challenge, payload.codeChallenge)) {
    throw new McpOAuthError(
      "PKCE проверката е неуспешна.",
      400,
      "invalid_grant",
    );
  }

  const grantPayload = withMcpGrantId(payload);
  // A code of an account whose grants were deleted after it was issued is
  // refused. Checked again once the grant exists: a deletion running at the
  // same moment then either finds that grant or is seen here.
  await refuseCodeOfDeletedOwner(grantPayload, { env, firestoreStore });
  await persistMcpGrant(grantPayload, {
    env,
    firestoreStore,
    issuedAt: payload.iat,
    expiresAt: now + REFRESH_TOKEN_TTL_SECONDS,
  });
  await refuseCodeOfDeletedOwner(grantPayload, { env, firestoreStore });
  const consumed = await consumeGrant({
    grantType: "authorization_code",
    tokenId: payload.jti,
    expiresAt: payload.exp,
    env,
    firestoreStore,
  });
  if (!consumed) {
    throw new McpOAuthError(
      "Невалиден или изтекъл authorization code.",
      400,
      "invalid_grant",
    );
  }
  return createAccessAndRefreshTokens(grantPayload, env, now);
}

function mcpRefreshClientKind(clientId) {
  const value = String(clientId || "");
  if (isAntigravityClientId(value)) return "antigravity";
  if (value === "synchron-gemini-cli") return "gemini-cli";
  if (isClaudeClientId(value)) return "claude";
  if (isAllowedOpenAiClientId(value)) return "openai";
  return "unknown";
}

function logMcpRefreshRejected(reason, payload = null) {
  console.warn("[MCP OAuth] refresh rejected", {
    reason,
    clientKind: mcpRefreshClientKind(payload?.clientId),
  });
}

function resolveRefreshRejectReason(payload, input, env, now) {
  if (!payload || payload.typ !== "refresh_token") return "decrypt_or_type";
  if (payload.iss !== resolveMcpIssuerUrl(env)) return "issuer_mismatch";
  if (!isAllowedMcpResourceUrl(payload.aud, env)) return "audience_not_allowed";
  if (payload.exp <= now) return "expired";
  if (input?.client_id === undefined) return "client_id_missing";
  if (
    typeof input.client_id !== "string" ||
    !safeStringEqual(input.client_id, payload.clientId)
  ) {
    return "client_id_mismatch";
  }
  if (input?.resource === undefined) {
    // Antigravity native OAuth clients omit `resource` on refresh_token; keep
    // exact matching for every provided value and all other clients, and keep
    // the rotated tokens bound strictly to the AEAD-authenticated payload.aud.
    return isAntigravityClientId(payload.clientId) ? null : "resource_missing";
  }
  if (
    typeof input.resource !== "string" ||
    !safeStringEqual(input.resource, payload.aud)
  ) {
    return "resource_mismatch";
  }
  return null;
}

export async function exchangeMcpRefreshToken(
  input,
  env = process.env,
  { consumeGrant = consumeMcpGrantOnce, firestoreStore = null } = {},
) {
  const payload = decryptPayloadWithFallback(
    String(input?.refresh_token || ""),
    "sx-refresh",
    grantVerificationSecrets(env),
  );
  const now = Math.floor(Date.now() / 1_000);
  const rejectReason = resolveRefreshRejectReason(payload, input, env, now);
  if (rejectReason) {
    logMcpRefreshRejected(rejectReason, payload);
    throw new McpOAuthError(
      "Невалиден или изтекъл refresh token.",
      400,
      "invalid_grant",
    );
  }
  try {
    assertClientAllowedForRole(payload.clientId, payload.role, "invalid_grant");
  } catch (error) {
    logMcpRefreshRejected("role_denied", payload);
    throw error;
  }
  const grantPayload = withMcpGrantId(payload);
  if (payload.grantId) {
    try {
      await assertMcpGrantActive(payload, {
        env,
        firestoreStore,
        touch: true,
        now: now * 1_000,
        expiresAt: (now + REFRESH_TOKEN_TTL_SECONDS) * 1_000,
        errorCode: "invalid_grant",
      });
    } catch (error) {
      logMcpRefreshRejected("grant_inactive", payload);
      throw error;
    }
  } else {
    // Pre-grant refresh tokens get one replay-protected migration to a durable
    // grant. The deterministic ID makes a retry idempotent.
    await persistMcpGrant(grantPayload, {
      env,
      firestoreStore,
      issuedAt: payload.iat,
      expiresAt: now + REFRESH_TOKEN_TTL_SECONDS,
    });
  }
  const consumed = await consumeGrant({
    grantType: "refresh_token",
    tokenId: payload.jti,
    expiresAt: payload.exp,
    env,
    firestoreStore,
  });
  if (!consumed) {
    logMcpRefreshRejected("replay_or_consumed", payload);
    throw new McpOAuthError(
      "Невалиден или изтекъл refresh token.",
      400,
      "invalid_grant",
    );
  }
  return createAccessAndRefreshTokens(grantPayload, env, now);
}

export async function exchangeMcpToken(input, env = process.env) {
  const grantType = String(input?.grant_type || "unknown");
  try {
    let result;
    if (grantType === "authorization_code") {
      result = await exchangeMcpAuthorizationCode(input, env);
    } else if (grantType === "refresh_token") {
      result = await exchangeMcpRefreshToken(input, env);
    } else {
      throw new McpOAuthError(
        "Неподдържан OAuth grant.",
        400,
        "unsupported_grant_type",
      );
    }
    oauthRuntimeStatus = Object.freeze({
      ...oauthRuntimeStatus,
      tokenExchange: "success",
      grantType,
      errorCode: null,
      updatedAt: new Date().toISOString(),
    });
    recordOpenAiTunnelTokenExchange(
      input,
      { tokenExchange: "success", grantType },
      env,
    );
    return result;
  } catch (error) {
    oauthRuntimeStatus = Object.freeze({
      ...oauthRuntimeStatus,
      tokenExchange: "failed",
      grantType,
      errorCode: error instanceof McpOAuthError ? error.code : "server_error",
      updatedAt: new Date().toISOString(),
    });
    recordOpenAiTunnelTokenExchange(
      input,
      {
        tokenExchange: "failed",
        grantType,
        errorCode: error instanceof McpOAuthError ? error.code : "server_error",
      },
      env,
    );
    throw error;
  }
}

export function recordMcpAuthorizationRuntimeStatus({
  authorization,
  decision = null,
  errorCode = null,
}) {
  oauthRuntimeStatus = Object.freeze({
    ...oauthRuntimeStatus,
    authorization,
    authorizationDecision: decision,
    authorizationErrorCode: errorCode,
    authorizationUpdatedAt: new Date().toISOString(),
  });
}

export function getMcpOAuthRuntimeStatus() {
  return { ...oauthRuntimeStatus };
}

export function getMcpOpenAiTunnelRuntimeStatus(env = process.env) {
  const configured = Boolean(resolveOpenAiTunnelResourceUrl(env));
  return {
    configured,
    tokenExchange: configured
      ? openAiTunnelRuntimeStatus.tokenExchange
      : "not-configured",
    endToEndVerified:
      configured && openAiTunnelRuntimeStatus.tokenExchange === "success",
    grantType: configured ? openAiTunnelRuntimeStatus.grantType : null,
    errorCode: configured ? openAiTunnelRuntimeStatus.errorCode : null,
    updatedAt: configured ? openAiTunnelRuntimeStatus.updatedAt : null,
  };
}

export function verifyMcpAccessToken(
  authorizationHeader,
  requiredScopes = [MCP_READ_SCOPE],
  env = process.env,
  { expectedResource } = {},
) {
  if (
    typeof authorizationHeader !== "string" ||
    !authorizationHeader.startsWith("Bearer ")
  ) {
    return null;
  }
  const payload = decryptPayloadWithFallback(
    authorizationHeader.slice(7),
    "sx-token",
    oauthVerificationSecrets(env),
  );
  const now = Math.floor(Date.now() / 1_000);
  if (
    !payload ||
    payload.typ !== "access_token" ||
    payload.iss !== resolveMcpIssuerUrl(env) ||
    !isAllowedMcpResourceUrl(payload.aud, env) ||
    (expectedResource
      ? payload.aud !== expectedResource
      : payload.aud === resolveChatGptMcpResource(env)) ||
    payload.nbf > now ||
    payload.exp <= now ||
    !Array.isArray(payload.scopes) ||
    !payload.subject ||
    !payload.memoryOwnerId ||
    !["owner", "member", "tester"].includes(payload.role)
  ) {
    throw new McpOAuthError(
      "Невалиден или изтекъл MCP token.",
      401,
      "invalid_token",
    );
  }
  assertClientAllowedForRole(payload.clientId, payload.role);
  if (
    requiredScopes.some((scope) => !payload.scopes.includes(scope)) ||
    (requiresOwnerRole(requiredScopes) && payload.role !== "owner")
  ) {
    throw new McpOAuthError(
      "MCP token няма необходимите права.",
      403,
      "insufficient_scope",
    );
  }
  return {
    id: payload.subject,
    memoryOwnerId: payload.memoryOwnerId,
    role: payload.role,
    scopes: payload.scopes,
    clientId: payload.clientId,
    grantId: payload.grantId || null,
  };
}

export function resetMcpOAuthStateForTests() {
  consumedAuthorizationCodes.clear();
  consumedRefreshTokens.clear();
  localMcpGrants.clear();
  deletedMcpOwners.clear();
  setFirestoreMcpOAuthStoreForTests(null);
  lastReplayCleanupAt = 0;
  activeReplayCleanup = null;
  oauthRuntimeStatus = Object.freeze({
    authorization: "not-attempted",
    authorizationDecision: null,
    authorizationErrorCode: null,
    authorizationUpdatedAt: null,
    tokenExchange: "not-attempted",
    grantType: null,
    errorCode: null,
    updatedAt: null,
  });
  openAiTunnelRuntimeStatus = Object.freeze({
    tokenExchange: "not-attempted",
    grantType: null,
    errorCode: null,
    updatedAt: null,
  });
}
