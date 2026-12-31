import { isClaudeAgentConfigured } from "../services/claudeAgentSessionService.js";
import { isCodexCloudConfigured } from "../services/codexCloudAgentService.js";
import express from "express";
import { probeAiProviders, readCachedAiProviderProbes } from "../services/aiProviderProbeService.js";
import {
  isMemoryBackendConfigured,
  isPersistenceBackendConfigured,
  resolveMemoryBackend,
  resolvePersistenceBackend,
} from "../config/memoryBackend.js";
import { resolveRuntimeVersion } from "../config/runtimeVersion.js";
import { getMemoryStartupVerificationStatus } from "../services/memoryStartupVerificationService.js";
import {
  getGitHubSession,
  isAuthorizedGitHubLogin,
  isGitHubOAuthConfigured,
  parseGitHubCookies,
} from "../services/githubOAuthService.js";
import {
  MCP_TOOLS,
  createMcpRequestHandler,
} from "../services/mcpReadService.js";
import {
  getMcpOpenAiTunnelRuntimeStatus,
  getMcpOAuthRuntimeStatus,
  isMcpOAuthConfigured,
} from "../services/mcpOAuthService.js";
import { isOwnerRepositoryAnalysisConfigured } from "../services/ownerRepositoryAnalysisService.js";
import {
  getCodeTaskProviderStatus,
  isCodeTaskConfigured,
} from "../services/codeTaskService.js";
import {
  createSingleFlightCache,
  inspectStorageBackups,
  inspectStorageDependencies,
} from "../services/storageHealthService.js";
import { isToolExecutable } from "../tools/capabilityEngine.js";
import { listTools, registerCoreTools } from "../tools/toolRegistry.js";
import {
  getAiProviderStatus,
  isAiProviderConfigured,
  isNovariumConfigured,
} from "../services/novariumService.js";
import { createFirestoreMemoryStore } from "../services/firestoreMemoryStore.js";
import { getGoogleCloudRuntimeStatus } from "../services/googleCloudService.js";
import { isVertexAiConfigured } from "../services/vertexAiGeminiService.js";

const router = express.Router();
const DEFAULT_READINESS_TIMEOUT_MS = 2_000;
const DEFAULT_BACKUP_ROUTE_TIMEOUT_MS = 10_000;
const FAILED_BACKUP_CACHE_TTL_MS = 15_000;
const VERIFIED_BACKUP_CACHE_TTL_MS = 10 * 60_000;
const loadStorageDependencies = createSingleFlightCache(
  inspectStorageDependencies,
  { ttlMs: 30_000 },
);
const loadStorageBackups = createSingleFlightCache(inspectStorageBackups, {
  ttlMs: resolveStorageBackupCacheTtlMs,
});

router.use((_req, res, next) => {
  setPrivateHealthHeaders(res);
  next();
});

export function getRuntimeVersion(env = process.env) {
  return resolveRuntimeVersion(env);
}

router.get("/", (req, res) => {
  res.json({
    status: "ok",
    service: "synchron-backend",
    ...getRuntimeVersion(),
  });
});

function hasAllEnvironmentVariables(env, ...names) {
  return names.every((name) => Boolean(env[name]));
}

export function resolveStorageBackupCacheTtlMs(report) {
  // A confirmed or scheduled backup is read again after ten minutes;
  // anything else soon.
  if (HEALTHY_BACKUP_STATES.has(report?.status))
    return VERIFIED_BACKUP_CACHE_TTL_MS;
  return FAILED_BACKUP_CACHE_TTL_MS;
}

async function withTimeout(promise, timeoutMs, code = "READINESS_TIMEOUT") {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(code)), timeoutMs);
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function getReadinessStatus({
  env = process.env,
  loadFirestoreMemoryStore = createFirestoreMemoryStore,
  loadMemoryVerificationStatus = getMemoryStartupVerificationStatus,
  timeoutMs = DEFAULT_READINESS_TIMEOUT_MS,
} = {}) {
  const aiProviderStatus = getAiProviderStatus(env);
  const chatAgentReady = aiProviderStatus.configured;
  let memory = { ready: false, status: "unavailable" };

  const memoryBackend = resolveMemoryBackend(env);
  try {
    if (memoryBackend === "firestore") {
      const store = loadFirestoreMemoryStore({ env });
      const response = await withTimeout(store.probe(), timeoutMs);
      memory = {
        ready: response?.status === "green",
        status: response?.status || "unknown",
        backend: "firestore",
      };
    } else {
      memory = { ready: false, status: "invalid-backend", backend: null };
    }
  } catch {
    memory = {
      ready: false,
      status: "unavailable",
      backend: memoryBackend === "firestore" ? "firestore" : null,
    };
  }

  const bridge = (await getBridgeDiagnosticsStatus({ env, timeoutMs })).bridge;
  const memoryVerification = loadMemoryVerificationStatus();
  const memoryVerificationRequired = env.NODE_ENV === "production";
  const memoryVerificationReady =
    !memoryVerificationRequired || memoryVerification.status === "works";
  const ready = chatAgentReady && memory.ready && memoryVerificationReady;
  return {
    status: ready ? "ready" : "not-ready",
    ...getRuntimeVersion(env),
    checks: {
      chatAgent: {
        ready: chatAgentReady,
        status: chatAgentReady ? "configured" : "not-configured",
        primaryProvider: aiProviderStatus.selectedProvider,
        providers: aiProviderStatus.providers,
      },
      memory,
      memoryAcceptance: {
        required: memoryVerificationRequired,
        ready: memoryVerificationReady,
        status: memoryVerification.status,
        attempts: memoryVerification.attempts,
        startedAt: memoryVerification.startedAt,
        finishedAt: memoryVerification.finishedAt,
        isolated: memoryVerification.isolated,
        realMemoryUnchanged: memoryVerification.realMemoryUnchanged,
        cleanupCompleted: memoryVerification.cleanupCompleted,
        passedSteps: memoryVerification.passedSteps,
        errorCode: memoryVerification.errorCode,
      },
      bridge,
    },
  };
}

export function createReadinessHandler(options = {}) {
  return async function readinessHandler(req, res) {
    const result = await getReadinessStatus(options);
    res.status(result.status === "ready" ? 200 : 503).json(result);
  };
}

router.get("/ready", createReadinessHandler());

function setPrivateHealthHeaders(res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
}

export function createStorageDependenciesHandler({
  loadStatus = loadStorageDependencies,
} = {}) {
  return async function storageDependenciesHandler(_req, res) {
    setPrivateHealthHeaders(res);
    const result = await loadStatus();
    res.status(result.status === "healthy" ? 200 : 503).json(result);
  };
}

// "verified": a recent backup exists. "scheduled": the schedule is on and its
// first backup is still to come. Both answer 200; anything else 503. A state
// the top and the Firestore check do not agree on counts as unverified.
const HEALTHY_BACKUP_STATES = new Set(["verified", "scheduled"]);

function publicBackupStatus(report) {
  const firestore = report.checks?.firestore || {};
  const healthy =
    HEALTHY_BACKUP_STATES.has(report.status) &&
    firestore.status === report.status;
  const status = healthy
    ? report.status
    : HEALTHY_BACKUP_STATES.has(report.status)
      ? "unverified"
      : report.status;
  return {
    status,
    checkedAt: report.checkedAt,
    checks: {
      firestore: {
        status: healthy
          ? firestore.status
          : HEALTHY_BACKUP_STATES.has(firestore.status)
            ? "unverified"
            : firestore.status || "unverified",
        errorCode: healthy
          ? null
          : firestore.errorCode ||
            "FIRESTORE_BACKUP_STATUS_NOT_VISIBLE_TO_RUNTIME",
        readOnlyCheck: true,
        restoreTested: false,
        provesRestore: false,
        scheduleCount: Number.isInteger(firestore.scheduleCount)
          ? firestore.scheduleCount
          : null,
        recurrence: ["daily", "weekly"].includes(firestore.recurrence)
          ? firestore.recurrence
          : null,
        latestBackupAt:
          typeof firestore.latestBackupAt === "string"
            ? firestore.latestBackupAt
            : null,
        firstBackupPending: healthy && firestore.firstBackupPending === true,
        retentionDays: Number.isInteger(firestore.retentionDays)
          ? firestore.retentionDays
          : null,
        pointInTimeRecovery:
          typeof firestore.pointInTimeRecovery === "boolean"
            ? firestore.pointInTimeRecovery
            : null,
      },
    },
  };
}

export function createStorageBackupsHandler({
  loadStatus = loadStorageBackups,
  timeoutMs = DEFAULT_BACKUP_ROUTE_TIMEOUT_MS,
} = {}) {
  return async function storageBackupsHandler(_req, res) {
    setPrivateHealthHeaders(res);
    let report;
    try {
      report = await withTimeout(
        loadStatus(),
        timeoutMs,
        "BACKUP_HEALTH_TIMEOUT",
      );
    } catch {
      report = unavailableBackupReport();
    }
    const result = publicBackupStatus(report);
    res
      .status(HEALTHY_BACKUP_STATES.has(result.status) ? 200 : 503)
      .json(result);
  };
}

function unavailableDependencyReport() {
  return {
    status: "unavailable",
    checkedAt: new Date().toISOString(),
    checks: {
      firestore: {
        status: "unavailable",
        errorCode: "STORAGE_DEPENDENCY_REPORT_FAILED",
      },
      identityPlatform: {
        status: "unavailable",
        errorCode: "STORAGE_DEPENDENCY_REPORT_FAILED",
      },
    },
  };
}

function unavailableBackupReport() {
  return {
    status: "unavailable",
    checkedAt: new Date().toISOString(),
    checks: {
      firestore: {
        status: "unverified",
        errorCode: "FIRESTORE_BACKUP_STATUS_NOT_VISIBLE_TO_RUNTIME",
        readOnlyCheck: true,
        restoreTested: false,
        provesRestore: false,
      },
    },
  };
}

export function createStorageReportHandler({
  loadDependencies = loadStorageDependencies,
  loadBackups = loadStorageBackups,
  now = () => new Date(),
} = {}) {
  return async function storageReportHandler(_req, res) {
    setPrivateHealthHeaders(res);
    const [dependenciesResult, backupsResult] = await Promise.allSettled([
      loadDependencies(),
      loadBackups(),
    ]);
    const dependencies =
      dependenciesResult.status === "fulfilled"
        ? dependenciesResult.value
        : unavailableDependencyReport();
    const backups =
      backupsResult.status === "fulfilled"
        ? publicBackupStatus(backupsResult.value)
        : unavailableBackupReport();

    res.status(200).json({
      status: "reported",
      checkedAt: now().toISOString(),
      dependencies,
      backups,
    });
  };
}

router.get("/dependencies", createStorageDependenciesHandler());
router.get("/backups", createStorageBackupsHandler());
router.get("/storage-report", createStorageReportHandler());

export async function getBridgeDiagnosticsStatus({
  env = process.env,
  handleMcpRequest = createMcpRequestHandler(),
  timeoutMs = 1_000,
} = {}) {
  const configured =
    typeof env.MCP_ACCESS_TOKEN === "string" &&
    env.MCP_ACCESS_TOKEN.length >= 32;
  let responding = false;
  const readOnlyTools = MCP_TOOLS.filter(
    (tool) => tool.annotations?.readOnlyHint === true,
  ).length;
  const destructiveTools = MCP_TOOLS.filter(
    (tool) => tool.annotations?.destructiveHint === true,
  ).length;

  try {
    const response = await withTimeout(
      handleMcpRequest(
        { jsonrpc: "2.0", id: "diagnostics", method: "initialize" },
        env.MEMORY_OWNER_ID || "primary-user",
      ),
      timeoutMs,
    );
    responding = response?.result?.serverInfo?.name === "novarium-memory";
  } catch {
    responding = false;
  }

  return {
    status: configured && responding ? "operational" : "incomplete",
    ...getRuntimeVersion(env),
    bridge: {
      protocol: "mcp-streamable-http",
      endpoint: "/mcp",
      configured,
      reachable: true,
      responding,
      readOnly: destructiveTools === 0,
      tools: MCP_TOOLS.length,
      readOnlyTools,
      destructiveTools,
      authentication: {
        mode: "oauth2-with-legacy-static-bearer",
        chatgptOAuthReady: isMcpOAuthConfigured(env),
        discovery: "/.well-known/oauth-protected-resource",
        tokenExchange: getMcpOAuthRuntimeStatus(),
        secureTunnel: getMcpOpenAiTunnelRuntimeStatus(env),
      },
    },
  };
}

export function createBridgeDiagnosticsHandler(options = {}) {
  return async function bridgeDiagnosticsHandler(_req, res) {
    const result = await getBridgeDiagnosticsStatus(options);
    res.status(result.status === "operational" ? 200 : 503).json(result);
  };
}

router.get("/bridge", createBridgeDiagnosticsHandler());
router.get("/mcp-status", createBridgeDiagnosticsHandler());

function hasAllProcessEnvironmentVariables(...names) {
  return hasAllEnvironmentVariables(process.env, ...names);
}

function resolveToolHealthStatus(tool, configuration = {}) {
  if (
    !tool.enabled ||
    configuration.runtimeEnabled === false ||
    !configuration.configured
  ) {
    return "unavailable";
  }
  if (configuration.authenticated === false) return "degraded";
  if (configuration.liveVerified === false) return "degraded";
  return "healthy";
}

export function getIntegrationStatus({ githubAuthenticated = false } = {}) {
  registerCoreTools();
  const googleCloud = getGoogleCloudRuntimeStatus();
  const configuration = {
    "synchron-agent-chat": {
      configured:
        isNovariumConfigured() && isMemoryBackendConfigured(process.env),
      authenticated: true,
    },
    "synchron-integrations-status": {
      configured: true,
      authenticated: true,
    },
    "synchron-system-inspector": {
      configured: true,
      authenticated: true,
    },
    "github-read": {
      configured: true,
      authenticated: true,
    },
    "github-write": {
      configured: isGitHubOAuthConfigured() && isCodeTaskConfigured(),
      authenticated: githubAuthenticated,
      runtimeEnabled: true,
      availabilityCode: null,
      availabilityReason: null,
    },
    "github-copilot-agent": {
      configured: isGitHubOAuthConfigured(),
      authenticated: githubAuthenticated,
    },
    "claude-code-agent": {
      configured: isClaudeAgentConfigured(),
      authenticated: false,
      runtimeEnabled: isClaudeAgentConfigured(),
      availabilityCode: isClaudeAgentConfigured()
        ? "CLAUDE_AGENT_START_NOT_VERIFIED"
        : "CAPABILITY_NOT_CONFIGURED",
      availabilityReason: null,
    },
    "codex-cloud-agent": {
      configured: isCodexCloudConfigured(),
      authenticated: false,
      runtimeEnabled: isCodexCloudConfigured(),
      availabilityCode: isCodexCloudConfigured()
        ? "CODEX_CLOUD_START_NOT_VERIFIED"
        : "CAPABILITY_NOT_CONFIGURED",
      availabilityReason: null,
    },
    "github-confirmed-write": {
      configured: isGitHubOAuthConfigured(),
      authenticated: githubAuthenticated,
    },
    "google-drive-read": {
      configured: hasAllProcessEnvironmentVariables(
        "GOOGLE_CLIENT_ID",
        "GOOGLE_CLIENT_SECRET",
        "GOOGLE_REDIRECT_URI",
      ),
      authenticated: false,
    },
    "google-calendar-read": {
      configured: hasAllProcessEnvironmentVariables(
        "GOOGLE_CLIENT_ID",
        "GOOGLE_CLIENT_SECRET",
        "GOOGLE_REDIRECT_URI",
      ),
      authenticated: false,
    },
    "google-calendar-write": {
      configured: hasAllProcessEnvironmentVariables(
        "GOOGLE_CLIENT_ID",
        "GOOGLE_CLIENT_SECRET",
        "GOOGLE_REDIRECT_URI",
      ),
      authenticated: false,
    },
    "gmail-read": {
      configured: hasAllProcessEnvironmentVariables(
        "GOOGLE_CLIENT_ID",
        "GOOGLE_CLIENT_SECRET",
        "GOOGLE_REDIRECT_URI",
      ),
      authenticated: false,
    },
    "google-contacts": {
      configured: hasAllProcessEnvironmentVariables(
        "GOOGLE_CLIENT_ID",
        "GOOGLE_CLIENT_SECRET",
        "GOOGLE_REDIRECT_URI",
      ),
      authenticated: false,
    },
    "youtube-channel": {
      configured: hasAllProcessEnvironmentVariables(
        "GOOGLE_CLIENT_ID",
        "GOOGLE_CLIENT_SECRET",
        "GOOGLE_REDIRECT_URI",
      ),
      authenticated: false,
    },
    "synchron-tasks": {
      configured: isPersistenceBackendConfigured(process.env),
      authenticated: true,
    },
    // „Моите задачи“ of each person: the same store as the chat's own check
    // (capabilityEngine), so the tools list does not call it not set up.
    "personal-todos": {
      configured:
        resolvePersistenceBackend(process.env) === "local" ||
        isPersistenceBackendConfigured(process.env),
      authenticated: true,
    },
    "openai-web-search": {
      configured: Boolean(process.env.OPENAI_API_KEY),
    },
    "gemini-youtube": {
      configured:
        Boolean(process.env.GEMINI_API_KEY) || isVertexAiConfigured(process.env),
    },
    "gemini-maps": {
      configured:
        Boolean(process.env.GEMINI_API_KEY) || isVertexAiConfigured(process.env),
    },
    "openai-codex": {
      configured: isOwnerRepositoryAnalysisConfigured(),
      authenticated: githubAuthenticated,
      liveVerified: false, // Selected model + exact repository file have not been tested by this status check.
      runtimeEnabled:
        String(process.env.CODEX_AGENT_ENABLED || "").toLowerCase() !== "false",
      availabilityCode:
        String(process.env.CODEX_AGENT_ENABLED || "").toLowerCase() === "false"
          ? "CODEX_AGENT_DISABLED"
          : null,
      availabilityReason:
        String(process.env.CODEX_AGENT_ENABLED || "").toLowerCase() === "false"
          ? "GitHub кодовият анализ е изключен от конфигурацията."
          : null,
    },
    "google-cloud-read": {
      configured: googleCloud.configured,
      authenticated: true,
      liveVerified: googleCloud.cloudRunDetected,
      availabilityCode: googleCloud.configured
        ? googleCloud.cloudRunDetected
          ? null
          : "GOOGLE_CLOUD_RUNTIME_NOT_DETECTED"
        : "GOOGLE_CLOUD_NOT_CONFIGURED",
      availabilityReason:
        googleCloud.configured && !googleCloud.cloudRunDetected
          ? "Google Cloud project е конфигуриран, но процесът не е потвърден като Cloud Run runtime."
          : null,
    },
    // Same runtime requirement as the read tool; it was missing here, so the
    // tools screen showed it as not configured although it works.
    "google-cloud-diagnostics": {
      configured: googleCloud.configured,
      authenticated: true,
      liveVerified: googleCloud.cloudRunDetected,
      availabilityCode: googleCloud.configured
        ? googleCloud.cloudRunDetected
          ? null
          : "GOOGLE_CLOUD_RUNTIME_NOT_DETECTED"
        : "GOOGLE_CLOUD_NOT_CONFIGURED",
      availabilityReason:
        googleCloud.configured && !googleCloud.cloudRunDetected
          ? "Google Cloud project е конфигуриран, но процесът не е потвърден като Cloud Run runtime."
          : null,
    },
    "google-cloud-runtime-logs": {
      configured: googleCloud.configured,
      authenticated: true,
      // A general runtime check never proves permission to read Logging.
      liveVerified: false,
      availabilityCode: googleCloud.configured ? "RUNTIME_LOGS_NOT_VERIFIED" : "GOOGLE_CLOUD_NOT_CONFIGURED",
      availabilityReason: "Четенето на логовете се доказва само с реална owner заявка.",
    },
    "google-cloud-write": {
      configured: googleCloud.configured,
      authenticated: true,
      liveVerified: googleCloud.cloudRunDetected,
      availabilityCode: googleCloud.configured
        ? googleCloud.cloudRunDetected
          ? null
          : "GOOGLE_CLOUD_RUNTIME_NOT_DETECTED"
        : "GOOGLE_CLOUD_NOT_CONFIGURED",
      availabilityReason:
        googleCloud.configured && !googleCloud.cloudRunDetected
          ? "Google Cloud project е конфигуриран, но процесът не е потвърден като Cloud Run runtime."
          : null,
    },
    "google-firestore-memory": {
      configured: isMemoryBackendConfigured(process.env),
    },
    notion: {
      configured: Boolean(process.env.NOTION_API_KEY || process.env.NOTION_TOKEN),
    },
    telegram: {
      configured: Boolean(
        process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID,
      ),
    },
    discord: {
      configured: Boolean(process.env.DISCORD_WEBHOOK_URL),
    },
    "open-meteo-weather": {
      configured: true,
      authenticated: true,
    },
    "ecb-fx-rates": {
      configured: true,
      authenticated: true,
    },
    "coingecko-market": {
      configured: true,
      authenticated: true,
    },
  };

  return {
    status: "ok",
    ...getRuntimeVersion(),
    core: {
      chatAgent: {
        ...getAiProviderStatus(),
      },
      codeTask: { providers: getCodeTaskProviderStatus() },
      openai: {
        configured: Boolean(process.env.OPENAI_API_KEY),
      },
      memory: {
        ...configuration["google-firestore-memory"],
        backend:
          resolveMemoryBackend(process.env) === "firestore"
            ? "firestore"
            : null,
      },
    },
    tools: listTools().map((tool) => {
      const toolConfiguration = configuration[tool.id] || {};
      return {
        id: tool.id,
        name: tool.name,
        enabled: tool.enabled && toolConfiguration.runtimeEnabled !== false,
        executable: isToolExecutable(tool.id),
        configured: Boolean(toolConfiguration.configured),
        authenticated: toolConfiguration.authenticated,
        healthStatus: resolveToolHealthStatus(tool, toolConfiguration),
        availabilityCode: toolConfiguration.availabilityCode || null,
        availabilityReason: toolConfiguration.availabilityReason || null,
      };
    }),
  };
}

// Public status page data: whether the site answers and which AI models
// work right now. Uses the cached probe (one tiny request per provider every
// ten minutes at most) and returns no reasons, keys or internal details.
export function createPublicStatusHandler({
  probe = probeAiProviders,
  cachedProbe = readCachedAiProviderProbes,
  ready = async () => (await getReadinessStatus()).status === "ready",
  env = process.env,
} = {}) {
  return async (req, res) => {
    const cachedOnly = req?.query?.cached === "1";
    res.setHeader("Cache-Control", "public, max-age=60");
    let probeModels = [];
    try {
      probeModels = (await (cachedOnly ? cachedProbe({ env }) : probe())).map(
        ({ id, label, configured, working }) => ({
          id,
          name: label,
          working: configured === true && working === true,
          state:
            configured === true
              ? working === true
                ? "working"
                : cachedOnly && working === null ? "unknown" : "error"
              : "disabled",
        }),
      );
    } catch {
      probeModels = [];
    }

    const mandatoryModels = [
      { id: "openai", name: "OpenAI" },
      { id: "claude", name: "Claude" },
    ].map(({ id, name }) => {
      const probed = probeModels.find((model) => model.id === id);
      if (probed) return { ...probed, name };
      return isAiProviderConfigured(id, env)
        ? {
            id,
            name,
            working: false,
            state: cachedOnly ? "unknown" : "error",
          }
        : {
            id,
            name,
            working: false,
            state: "disabled",
          };
    });

    const models = [
      ...mandatoryModels,
      ...probeModels.filter(
        (model) => model.id !== "openai" && model.id !== "claude",
      ),
    ].map(({ name, working, state }) => ({
      name,
      working,
      state,
    }));

    let siteReady = false;
    try {
      siteReady = (await ready()) === true;
    } catch {
      siteReady = false;
    }

    const enabledModels = models.filter(({ state }) => state !== "disabled");
    const allModels =
      enabledModels.length > 0 &&
      enabledModels.every(({ working }) => working === true);
    const someModels = enabledModels.some(({ working }) => working === true);
    const unknownModels = cachedOnly && enabledModels.some(({ state }) => state === "unknown");
    res.json({
      status:
        !siteReady || (!someModels && !unknownModels && enabledModels.length > 0)
          ? "down"
          : allModels
            ? "ok"
            : "partial",
      site: siteReady,
      models,
      ...(cachedOnly ? { probeMode: "cached" } : {}),
      checkedAt: new Date().toISOString(),
    });
  };
}
router.get("/status", createPublicStatusHandler());

router.get("/integrations", async (req, res) => {
  const cookies = parseGitHubCookies(req.headers.cookie);
  const session = await getGitHubSession(cookies.synchron_github_session);
  const githubAuthenticated = Boolean(
    session && isAuthorizedGitHubLogin(session.login),
  );
  res.json(getIntegrationStatus({ githubAuthenticated }));
});

export default router;
