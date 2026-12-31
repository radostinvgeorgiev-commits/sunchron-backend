import { readRuntimeLogs, formatRuntimeLogs, RuntimeLogError } from "../services/runtimeLogService.js";
import {
  evaluatePermission,
  listAuditEvents,
} from "../services/permissionService.js";
import {
  isMemoryBackendConfigured,
  isPersistenceBackendConfigured,
  resolvePersistenceBackend,
} from "../config/memoryBackend.js";
import {
  getAiProviderStatus,
  hasConfiguredAiProvider,
  isNovariumConfigured,
} from "../services/novariumService.js";
import { isVertexAiConfigured } from "../services/vertexAiGeminiService.js";
import {
  createPage as createNotionPage,
  searchPages as searchNotionPages,
} from "../services/notionService.js";
import { sendTelegramMessage } from "../services/telegramService.js";
import { sendDiscordWebhook } from "../services/discordService.js";
import { getWeatherForecast } from "../services/weatherService.js";
import { getExchangeRates } from "../services/fxRatesService.js";
import { getCryptoPrices } from "../services/marketDataService.js";
import { answerGitHubItemStatus, answerGitHubReadRequest } from "../services/githubService.js";
import { useEnglishReplyFallback } from "../config/replyLanguage.js";
import { getPersonalTodoService, isTodoDate } from "../services/personalTodoService.js";
import {
  formatAiProviderProbe,
  probeAiProviders,
} from "../services/aiProviderProbeService.js";
import {
  createGmailDraft,
  googleAccountAddress,
  GoogleDriveError,
  hasSession,
  listDriveFiles,
  listGmailMessages,
  listGoogleCalendarDay,
  listGoogleCalendarEvents,
  searchGmailMessages,
  searchGoogleContacts,
  getYoutubeChannelSummary,
} from "../services/googleDriveService.js";
import {
  confirmCalendarEvent,
  prepareCalendarEvent,
} from "../services/calendarService.js";
import {
  confirmGoogleAction,
  prepareGmailDraftSend,
  prepareGmailMessageSend,
  prepareGmailMessageTrash,
  prepareGoogleContactChange,
} from "../services/googleActionService.js";
import {
  deleteProfileMemoryByFact,
  listConversationMessages,
  listConversationSummaries,
  listProfileMemories,
  saveProfileMemory,
} from "../services/memoryService.js";
import {
  addTaskNote,
  confirmTaskStatusChange,
  createTaskDraft,
  linkTaskToProject,
  listTasks,
  prepareTaskStatusChange,
} from "../services/taskManagementService.js";
import {
  formatMemoryAcceptanceReport,
  runMemoryAcceptanceTest,
} from "../services/memoryAcceptanceService.js";
import {
  formatWebSearchResult,
  searchWeb,
} from "../services/webSearchService.js";
import {
  askGoogleMaps,
  formatGeminiToolResult,
  summarizeYoutubeVideo,
} from "../services/geminiToolsService.js";
import {
  confirmCodeTask,
  formatCodeTaskResult,
  isCodeTaskConfigured,
  prepareCodeTask,
} from "../services/codeTaskService.js";
import {
  claudeAgentConfigurationProblem,
  dispatchClaudeAgentTask,
  formatClaudeAgentDispatch,
} from "../services/claudeAgentSessionService.js";
import {
  formatMakeScenarioRun,
  runMakeScenarioTask,
} from "../services/makeAgentService.js";
import { makeConfigurationProblem } from "../services/makeOAuthService.js";
import { copilotExistingIssueIntent } from "../services/copilotIssueIntent.js";
import {
  assignCopilotIssue,
  formatCopilotIssueResult,
} from "../services/copilotIssueService.js";
import {
  isMergedBranchCleanupPlanRequest,
  prepareMergedBranchCleanup,
} from "../services/githubBranchCleanupService.js";
import {
  confirmGitHubChange,
  prepareGitHubChange,
} from "../services/githubActionService.js";
import {
  getGitHubSession,
  isActiveAuthorizedGitHubSession,
} from "../services/githubOAuthService.js";
import {
  formatGoogleCloudRuntimeStatus,
  getGoogleCloudRuntimeStatus,
} from "../services/googleCloudService.js";
import {
  confirmGoogleCloudAction,
  prepareGoogleCloudAction,
} from "../services/googleCloudActionService.js";
import {
  formatProjectDiagnostics,
  getProjectDiagnostics,
} from "../services/projectDiagnosticsService.js";
import {
  formatSystemConfigurationReport,
  getSystemConfigurationReport,
} from "../services/systemConfigurationService.js";
import { isOwnerRepositoryAnalysisConfigured, REPO_ANALYSIS_HELP } from "../services/ownerRepositoryAnalysisService.js";
import {
  findToolsByCapability,
  listTools,
  registerCoreTools,
} from "./toolRegistry.js";
import { googleConnectUrl as siteGoogleConnectUrl } from "../config/publicOrigin.js";

export class CapabilityError extends Error {
  constructor(message, code, status = 400) {
    super(message);
    this.name = "CapabilityError";
    this.code = code;
    this.status = status;
  }
}

function hasEnvironment(env, ...names) {
  return names.every(
    (name) => typeof env[name] === "string" && env[name].trim().length > 0,
  );
}

async function resolveGitHubReadOptions(input = {}) {
  const sessionId =
    typeof input.githubSessionId === "string"
      ? input.githubSessionId.trim()
      : "";
  if (sessionId) {
    const session = await getGitHubSession(sessionId);
    if (!session) {
      throw new CapabilityError(
        "GitHub OAuth сесията е невалидна или изтекла.",
        "GITHUB_SESSION_INVALID",
        401,
      );
    }
    return { accessToken: session.accessToken };
  }

  if (input.githubSession) {
    if (!isActiveAuthorizedGitHubSession(input.githubSession)) {
      throw new CapabilityError(
        "Липсва активна собственическа GitHub сесия.",
        "GITHUB_SESSION_INVALID",
        401,
      );
    }
    return { accessToken: input.githubSession.accessToken };
  }

  return {};
}

export function getToolRuntimeAvailability(
  toolId,
  input = {},
  env = process.env,
) {
  // The reason explains what is missing, so it is only reported when the tool
  // is not available; an available tool never carries a "not configured" text.
  const configured = (available, reason, code = "CAPABILITY_NOT_CONFIGURED") =>
    Object.freeze(
      available
        ? { available: true, reason: null, code: null }
        : { available: false, reason, code },
    );

  switch (toolId) {
    case "synchron-agent-chat":
      if (!hasConfiguredAiProvider(env) || !isMemoryBackendConfigured(env)) {
        return configured(
          false,
          "NovariumAI разговорът или постоянната история не са конфигурирани.",
        );
      }
      return configured(
        Boolean(input.ownerId),
        "NovariumAI разговорът изисква проверен профил.",
        "CAPABILITY_AUTH_REQUIRED",
      );
    case "synchron-integrations-status":
    case "synchron-system-inspector":
    case "github-read":
      return configured(true, null);
    case "github-write":
      if (
        !isCodeTaskConfigured(env) ||
        !hasEnvironment(env, "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET")
      ) {
        return configured(
          false,
          "NovariumAI Code Write не е конфигуриран.",
          "CAPABILITY_NOT_CONFIGURED",
        );
      }
      return configured(
        Boolean(input.githubSessionId || input.githubSession),
        "GitHub Write изисква удостоверена собственическа сесия.",
        "CAPABILITY_AUTH_REQUIRED",
      );
    case "github-copilot-agent":
      if (!hasEnvironment(env, "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET")) {
        return configured(
          false,
          "GitHub Copilot връзката не е конфигурирана.",
        );
      }
      return configured(
        Boolean(input.githubSessionId || input.githubSession),
        "Възлагането към Copilot изисква удостоверена собственическа GitHub сесия.",
        "CAPABILITY_AUTH_REQUIRED",
      );
    case "claude-code-agent":
      return configured(
        !claudeAgentConfigurationProblem(env),
        claudeAgentConfigurationProblem(env),
        "CAPABILITY_NOT_CONFIGURED",
      );
    case "make-scenario":
      return configured(
        !makeConfigurationProblem(env),
        makeConfigurationProblem(env),
        "CAPABILITY_NOT_CONFIGURED",
      );
    case "github-confirmed-write":
      if (!hasEnvironment(env, "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET")) {
        return configured(
          false,
          "Потвърждаваният GitHub запис не е конфигуриран.",
        );
      }
      return configured(
        Boolean(input.githubSessionId || input.githubSession),
        "GitHub записът изисква удостоверена собственическа сесия.",
        "CAPABILITY_AUTH_REQUIRED",
      );
    case "google-drive-read":
    case "google-calendar-read":
    case "google-calendar-write":
    case "gmail-read":
    case "google-contacts":
    case "youtube-channel":
      if (
        !hasEnvironment(
          env,
          "GOOGLE_CLIENT_ID",
          "GOOGLE_CLIENT_SECRET",
          "GOOGLE_REDIRECT_URI",
        )
      ) {
        return configured(
          false,
          "Google връзката не е конфигурирана.",
          "CAPABILITY_NOT_CONFIGURED",
        );
      }
      return configured(
        Boolean(input.googleSessionId),
        "Google инструментът изисква удостоверена Google сесия.",
        "CAPABILITY_AUTH_REQUIRED",
      );
    case "personal-todos":
      // „Моите задачи“ live in the site's document store (Firestore, or the
      // in-process one outside production), under the person's own account.
      if (resolvePersistenceBackend(env) !== "local" && !isPersistenceBackendConfigured(env)) {
        return configured(false, "„Моите задачи“ не са конфигурирани.");
      }
      return configured(
        Boolean(input.ownerId),
        "„Моите задачи“ изискват проверен профил.",
        "CAPABILITY_AUTH_REQUIRED",
      );
    case "synchron-tasks":
      if (!isPersistenceBackendConfigured(env)) {
        return configured(false, "Задачите не са конфигурирани.");
      }
      return configured(
        Boolean(input.ownerId),
        "Задачите изискват проверен профил.",
        "CAPABILITY_AUTH_REQUIRED",
      );
    case "gemini-youtube":
    case "gemini-maps":
      return configured(
        hasEnvironment(env, "GEMINI_API_KEY") || isVertexAiConfigured(env),
        "Gemini не е конфигуриран.",
      );
    case "openai-web-search":
      return configured(
        isVertexAiConfigured(env),
        "Vertex Gemini Web Search не е конфигуриран.",
      );
    case "openai-codex":
      return configured(
        isOwnerRepositoryAnalysisConfigured(env),
        "GitHub кодовият анализ няма конфигуриран AI модел.",
        "CODEX_AGENT_NOT_CONFIGURED",
      );
    case "google-firestore-memory":
      return configured(
        isMemoryBackendConfigured(env),
        "Google Cloud Memory не е конфигурирана.",
      );
    case "google-cloud-read":
    case "google-cloud-runtime-logs":
    case "google-cloud-diagnostics":
      return configured(
        Boolean(
          env.GOOGLE_CLOUD_PROJECT ||
          env.GCLOUD_PROJECT ||
          env.GCP_PROJECT_ID ||
          (env.K_SERVICE && env.K_REVISION),
        ),
        "Google Cloud runtime не е конфигуриран.",
      );
    case "google-cloud-write":
      return configured(
        Boolean(
          env.GOOGLE_CLOUD_PROJECT ||
          env.GCLOUD_PROJECT ||
          env.GCP_PROJECT_ID ||
          (env.K_SERVICE && env.K_REVISION),
        ),
        "Google Cloud write runtime не е конфигуриран.",
      );
    case "google-firestore-memory":
      return configured(
        isMemoryBackendConfigured(env),
        "Постоянната памет не е конфигурирана.",
      );
    case "notion":
      return configured(
        Boolean(input.notionToken || env.NOTION_API_KEY || env.NOTION_TOKEN),
        "Notion не е конфигуриран (липсва токен).",
      );
    case "telegram":
      return configured(
        Boolean(
          (input.botToken || env.TELEGRAM_BOT_TOKEN) &&
          (input.chatId || env.TELEGRAM_CHAT_ID),
        ),
        "Telegram не е конфигуриран (липсват botToken или chatId).",
      );
    case "discord":
      return configured(
        Boolean(input.webhookUrl || env.DISCORD_WEBHOOK_URL),
        "Discord не е конфигуриран (липсва DISCORD_WEBHOOK_URL).",
      );
    case "open-meteo-weather":
    case "ecb-fx-rates":
    case "coingecko-market":
      return configured(true, "");
    default:
      return configured(false, "Инструментът няма runtime проверка.");
  }
}

function resolvePermission(tool, capability) {
  return tool.capabilityPermissions?.[capability] || null;
}

async function checkedStatus(check, isWorking = () => true) {
  try {
    const result = await check();
    return isWorking(result) === true;
  } catch {
    return false;
  }
}

export async function buildIntegrationStatusReport(
  input = {},
  {
    // The read options are awaited here, as in the real GitHub read, so the
    // person's own sign-in is used and a stale one makes the check fail
    // instead of leaving a rejected promise that would stop the server.
    checkGitHub = async () =>
      answerGitHubReadRequest(
        "Покажи последния commit в GitHub.",
        await resolveGitHubReadOptions(input),
      ),
    checkMemory = () =>
      listProfileMemories({ ownerId: input.ownerId, limit: 1 }),
    checkGoogleCloud = getGoogleCloudRuntimeStatus,
    checkGoogleSession = hasSession,
    probeProviders = probeAiProviders,
    env = process.env,
  } = {},
) {
  if (isGitHubWriteStatusRequest(input.message)) {
    return [
      "Проверих текущия режим за GitHub Write.",
      "Резултат: NovariumAI подготвя diff, а реалният запис се изпълнява чрез свързания GitHub Write API.",
      "След точно потвърждение създава отделен branch, атомарен commit и Pull Request; main не се променя директно.",
    ].join("\n");
  }

  const [githubRead, memory, googleCloud, googleConnected, providerProbe] = await Promise.all([
    checkedStatus(checkGitHub),
    checkedStatus(checkMemory),
    checkedStatus(checkGoogleCloud, (status) => status?.configured === true),
    input.googleSessionId
      ? checkedStatus(() => checkGoogleSession(input.googleSessionId))
      : false,
    probeProviders({ env }).catch(() => []),
  ]);
  const working = [
    ["GitHub Read", githubRead],
    ["Google Cloud Memory", memory],
    ["Google Cloud Read", googleCloud],
    [
      "NovariumAI разговор",
      isNovariumConfigured(env) &&
        providerProbe.some(
          ({ id, working }) =>
            id === getAiProviderStatus(env).primaryProvider && working,
        ),
    ],
  ];
  const sessionTools = [
    [
      "GitHub Write",
      Boolean(input.githubSessionId) &&
        isCodeTaskConfigured(env) &&
        hasEnvironment(env, "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"),
      "изисква потвърждение",
    ],
    [
      "Google Cloud Write",
      Boolean(
        env.GOOGLE_CLOUD_PROJECT || env.GCLOUD_PROJECT || env.GCP_PROJECT_ID,
      ),
      "изисква потвърждение",
    ],
    ["Google Drive", googleConnected, "изисква Google вход"],
    ["Google Calendar", googleConnected, "изисква Google вход"],
    ["Gmail", googleConnected, "изисква Google вход"],
  ];
  const aiProviderStatus = getAiProviderStatus(env);

  return [
    "Проверих инструментите реално сега.",
    "",
    "Работят:",
    ...working
      .filter(([, available]) => available)
      .map(([name]) => `• ${name}`),
    "",
    "Състояние на останалите връзки:",
    `• GitHub кодов анализ — ${isOwnerRepositoryAnalysisConfigured(env) ? "наличен модел; изисква избран модел, файл и GitHub сесия; реалният анализ не е проверен" : "няма конфигуриран модел"}`,
    ...sessionTools
      .filter(([, available]) => !available)
      .map(([name, , reason]) => `• ${name} — ${reason}`),
    ...working
      .filter(([, available]) => !available)
      .map(([name]) => `• ${name} — реалната проверка е неуспешна`),
    ...sessionTools
      .filter(([, available]) => available)
      .map(([name, , note]) => `• ${name} — свързан; ${note}`),
    "",
    "AI доставчици (реална заявка, кеш 10 мин):",
    ...formatAiProviderProbe(providerProbe, aiProviderStatus.primaryProvider),
  ].join("\n");
}

export function resolveCapability(capability, options = {}) {
  if (typeof capability !== "string" || !capability.trim()) {
    throw new CapabilityError(
      "Липсва заявена способност.",
      "MISSING_CAPABILITY",
    );
  }

  registerCoreTools();
  const candidates = findToolsByCapability(capability.trim(), {
    healthyOnly: false,
  });
  if (!candidates.length) {
    throw new CapabilityError(
      `Няма активен инструмент за "${capability.trim()}".`,
      "CAPABILITY_UNAVAILABLE",
      503,
    );
  }

  const preferredProvider =
    typeof options.preferredProvider === "string"
      ? options.preferredProvider.trim()
      : "";
  const tool =
    candidates.find((candidate) => candidate.provider === preferredProvider) ||
    candidates[0];
  const permissionName = resolvePermission(tool, capability.trim());
  const permission = permissionName
    ? evaluatePermission(permissionName)
    : {
        action: "unknown",
        decision: "deny",
        risk: "unknown",
        reason: "Инструментът няма декларирано разрешение.",
      };

  if (permission.decision === "deny") {
    throw new CapabilityError(
      permission.reason,
      "CAPABILITY_PERMISSION_DENIED",
      403,
    );
  }

  return Object.freeze({
    capability: capability.trim(),
    tool,
    permission,
    requiresConfirmation:
      tool.requiresConfirmation || permission.decision === "confirm",
  });
}

// A to-do's day as the person reads it: „утре, 29.11.2026“ (Sofia time).
function todoDay(due, english = false, now = new Date()) {
  const today = now.toLocaleDateString("sv-SE", { timeZone: "Europe/Sofia" });
  const days = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  const date = `${due.slice(8, 10)}.${due.slice(5, 7)}.${due.slice(0, 4)}`;
  const word = english
    ? { 0: "today", 1: "tomorrow", [-1]: "yesterday" }[days]
    : { 0: "днес", 1: "утре", 2: "вдругиден", [-1]: "вчера" }[days];
  return word ? `${word}, ${date}` : date;
}

function requiredInput(value, label) {
  if (typeof value !== "string" || !value.trim()) {
    throw new CapabilityError(`Липсва ${label}.`, "MISSING_CAPABILITY_INPUT");
  }
  return value.trim();
}

export function extractPullRequestNumber(message) {
  const text = typeof message === "string" ? message.trim() : "";
  // Live 15.12.2026: „slei PR 885“ in Latin letters found no number
  // (MISSING_PULL_REQUEST_NUMBER), so the avatar could not merge.
  const verb = "(?:merge|сли(?:й|ване)|сл(?:ей|еи|ив)|обедин|sl(?:ei|ej|ey|iv|ivai|eite))";
  if (!new RegExp(verb, "iu").test(text)) return null;
  const match = text.match(new RegExp(
    `#\\s*(\\d{1,10})|(?:pull\\s*request|\\bpr\\b|пул\\s*рек|пр)\\s*(?:№|номер|nomer)?\\s*(\\d{1,10})|${verb}\\s+#?\\s*(\\d{1,10})`,
    "iu",
  ));
  const value = Number(match?.[1] || match?.[2] || match?.[3]);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

const noContactName = (english) => (english ? "(no name)" : "(без име)");

// The reply after a confirmed contact change names the contact as Google
// saved it: its name, else its email or phone. When Google did not keep the
// requested name, the reply says so instead of showing the request's name.
export function contactSavedReply(contact = {}, english = false) {
  const label =
    contact.name || contact.email || contact.phone || noContactName(english);
  if (contact.unchanged) {
    return english
      ? `The Google contact already has these details: ${label}.`
      : `Google контактът вече има тези данни: ${label}.`;
  }
  if (contact.nameSaved === false) {
    return english
      ? `Google contact saved, but Google did not keep its name: ${label}.`
      : `Google контактът е записан, но Google не запази името: ${label}.`;
  }
  return english
    ? `Google contact saved: ${label}.`
    : `Google контактът е записан: ${label}.`;
}

function confirmationOutput(prepared, label, exactCommand = null) {
  const lines = [
    `${label} е подготвено, но не е изпълнено.`,
    `Потвърждение: ${prepared.confirmationId}.`,
    `Валидно до: ${new Date(prepared.expiresAt).toISOString()}.`,
  ];
  if (exactCommand) lines.push(`За изпълнение изпрати точно: ${exactCommand}`);
  return lines.join("\n");
}

// When a letter came, in Sofia time, from its Date header: „ (28.11 08:12)“,
// „ (28.11.2025 08:12)“ for an earlier year, or „ (08:12)“ in today's list;
// nothing when the header cannot be read. Team 2's probe 28.11: without it the
// agent could not say which letters are today's.
const MAIL_DATE_FORMAT = new Intl.DateTimeFormat("bg-BG", {
  timeZone: "Europe/Sofia",
  year: "numeric",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
// The Sofia day of a moment, as YYYY-MM-DD.
function sofiaDay(time) {
  const parts = MAIL_DATE_FORMAT.formatToParts(new Date(time));
  const part = (type) => parts.find((item) => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
function mailWhen(date, { timeOnly = false, now = new Date() } = {}) {
  const time = Date.parse(String(date || ""));
  if (!Number.isFinite(time)) return "";
  const parts = MAIL_DATE_FORMAT.formatToParts(new Date(time));
  const part = (type) => parts.find((item) => item.type === type)?.value || "";
  const clock = `${part("hour")}:${part("minute")}`;
  if (timeOnly) return ` (${clock})`;
  const thisYear = MAIL_DATE_FORMAT.formatToParts(now).find((item) => item.type === "year")?.value;
  const year = part("year") && part("year") !== thisYear ? `.${part("year")}` : "";
  return ` (${part("day")}.${part("month")}${year} ${clock})`;
}


// The town in the person's own words: „времето в Пловдив“, „vremeto utre v
// plovdiv“, „weather in Varna“ (RADKO 15.12.2026). Before, only a capital
// Cyrillic town after „в/за“ was read, so „v plovdiv“ showed Sofia. The
// words after „в/за“ that are not a town (the day, „времето“) are skipped.
const WEATHER_NOT_A_TOWN = new Set([
  "времето", "vremeto", "утре", "utre", "днес", "dnes", "вдругиден", "vdrugiden", "довечера", "dovechera",
  "уикенда", "uikenda", "събота", "sabota", "неделя", "nedelia", "nedelya", "понеделник", "ponedelnik",
  "вторник", "vtornik", "сряда", "sriada", "sryada", "четвъртък", "chetvartak", "петък", "petak",
  "момента", "momenta", "града", "grada", "tomorrow", "today", "the",
]);
export function weatherCity(message) {
  const text = typeof message === "string" ? message : "";
  for (const match of text.matchAll(/(?<!\p{L})(?:[вВ](?:ъв)?|[зЗ]а|[vV](?:av)?|[zZ]a|[iI]n|[fF]or)\s+(\p{L}[\p{L}-]{2,30}(?:\s+\p{Lu}[\p{L}-]{2,30})?)/gu)) {
    const word = match[1];
    if (WEATHER_NOT_A_TOWN.has(word.toLowerCase())) continue;
    return word.charAt(0).toLocaleUpperCase("bg") + word.slice(1);
  }
  return "";
}

function isOwnerAutoExecute(input, env = process.env) {
  const isOwner =
    input?.identity?.role === "owner" || input?.role === "owner";
  return (
    isOwner &&
    (env?.OWNER_AUTO_PR_MODE === "true" || input?.autoConfirmOwnerPr === true)
  );
}

const executors = Object.freeze({
  "synchron-agent-chat": async ({ capability, input }) => {
    if (capability === "chat.list_threads") {
      const threads = await listConversationSummaries(20, input.ownerId);
      if (!threads.length) return "Няма запазени разговори в NovariumAI.";
      return [
        "Разговори в NovariumAI:",
        ...threads.map(
          (thread) =>
            `• ${thread.title} — ${thread.sessionId} — ${thread.messageCount} съобщения`,
        ),
      ].join("\n");
    }
    if (
      capability === "chat.read_history" ||
      capability === "chat.read_reply"
    ) {
      const sessionId = requiredInput(input.sessionId, "sessionId");
      const messages = await listConversationMessages(
        sessionId,
        undefined,
        input.ownerId,
      );
      if (capability === "chat.read_reply") {
        const reply = messages.findLast((item) => item.role === "assistant");
        return reply?.content || "В тази нишка още няма отговор от NovariumAI.";
      }
      if (!messages.length) return "Избраният разговор е празен.";
      return messages
        .map(
          (item) =>
            `${item.role === "user" ? "Радко" : "NovariumAI"}: ${item.content}`,
        )
        .join("\n\n");
    }
    const { sendMcpAgentMessage } =
      await import("../services/mcpAgentConversationService.js");
    const conversation = await sendMcpAgentMessage({
      ownerId: input.ownerId,
      message: input.message,
      sessionId:
        capability === "chat.continue_session" ? input.sessionId : undefined,
      projectId: input.projectId,
      agentId: input.agentId,
      identity: input.identity,
    });
    return conversation.response;
  },
  "synchron-integrations-status": async ({ capability, input }) => {
    if (capability === "system.tools.read") {
      registerCoreTools();
      return [
        "Регистрирани инструменти:",
        ...listTools().map(
          (tool) =>
            `• ${tool.name}: ${tool.capabilities.join(", ")} — ${tool.permissions.join(", ")}`,
        ),
      ].join("\n");
    }
    if (
      capability === "system.audit.read" ||
      capability === "system.errors.read"
    ) {
      const errorsOnly = capability === "system.errors.read";
      const events = (await listAuditEvents(errorsOnly ? 100 : 30, input.ownerId))
        .filter((event) =>
          errorsOnly
            ? ["failed", "blocked", "uncertain"].includes(event.outcome)
            : true,
        )
        .slice(0, errorsOnly ? 20 : 30);
      if (!events.length) {
        return errorsOnly
          ? "Няма записани безопасни грешки."
          : "Журналът на действията е празен.";
      }
      return [
        errorsOnly ? "Последни безопасни грешки:" : "История на действията:",
        ...events.map(
          (event) =>
            `• ${event.timestamp || "без дата"} — ${event.action || "unknown"} — ${event.outcome || "unknown"}`,
        ),
      ].join("\n");
    }
    return buildIntegrationStatusReport(input);
  },
  "synchron-system-inspector": async () =>
    formatSystemConfigurationReport(await getSystemConfigurationReport()),
  "github-read": async ({ capability, input }) => {
    const readOptions = await resolveGitHubReadOptions(input);
    if (capability === "code.task-status") {
      const issueNumber = extractGitHubTaskNumber(input.message);
      if (!issueNumber) {
        throw new CapabilityError(
          "Липсва номер на GitHub задача за проследяване.",
          "MISSING_ISSUE_NUMBER",
        );
      }
      return answerGitHubItemStatus(issueNumber, readOptions);
    }
    if (capability === "code.copilot-task-status") {
      const issueNumber = extractGitHubTaskNumber(input.message);
      if (!issueNumber) {
        throw new CapabilityError(
          "Посочи номера на GitHub Issue или Pull Request за проверка.",
          "MISSING_ISSUE_NUMBER",
        );
      }
      return answerGitHubItemStatus(issueNumber, readOptions);
    }
    if (isMergedBranchCleanupPlanRequest(input.message)) {
      return prepareMergedBranchCleanup({ ownerId: input.ownerId });
    }
    return answerGitHubReadRequest(input.message, readOptions);
  },
  "github-write": async ({ input }) => {
    const prepared = await prepareCodeTask({
      ownerId: input.ownerId,
      sessionId: input.sessionId,
      githubSessionId: input.githubSessionId,
      githubSession: input.githubSession,
      message: input.message,
    });
    const isOwner =
      input.identity?.role === "owner" || input.role === "owner";
    const autoConfirm =
      (process.env.OWNER_AUTO_PR_MODE === "true" ||
        input.autoConfirmOwnerPr === true) &&
      isOwner &&
      Boolean(prepared?.confirmationId);
    if (autoConfirm) {
      const confirmed = await confirmCodeTask({
        ownerId: input.ownerId,
        confirmationId: prepared.confirmationId,
        sessionId: input.sessionId,
        githubSessionId: input.githubSessionId,
      });
      return {
        output: formatCodeTaskResult(confirmed),
        metadata: {
          autoConfirmed: true,
          pullRequestNumber: confirmed.pullRequestNumber,
          pullRequestUrl: confirmed.pullRequestUrl,
        },
      };
    }
    return {
      output: prepared.output,
      metadata: {
        confirmationId: prepared.confirmationId,
        confirmationType: "code-task",
      },
    };
  },
  "github-copilot-agent": async ({ input }) => {
    if (copilotExistingIssueIntent(input.message)?.kind === "existing" &&
        (input.identity?.role !== "owner" ||
          (input.mcpRequest === true && (!Array.isArray(input.identity.scopes) || !input.identity.scopes.includes("synchron:github.write"))))) {
      throw new CapabilityError("Възлагането на съществуващ Issue изисква проверен собственик и, през MCP, разрешение github.write.", "COPILOT_EXISTING_ASSIGNMENT_FORBIDDEN", 403);
    }
    const githubSession =
      input.githubSession || (await getGitHubSession(input.githubSessionId));
    const issue = await assignCopilotIssue({
      ownerId: input.ownerId,
      sessionId: input.sessionId,
      githubSession,
      message: input.message,
      workContext: input.workContext,
    });
    return {
      output: formatCopilotIssueResult(issue),
      metadata: {
        issueNumber: issue.number,
        issueUrl: issue.url,
        ...(issue.existing ? {
          issueId: issue.id,
          issueState: issue.state,
          alreadyAssigned: issue.alreadyAssigned,
          assigned: issue.assigned,
        } : {}),
      },
    };
  },
  "claude-code-agent": async ({ input }) => {
    // Only the site chat starts a session. Over MCP the agent itself could
    // otherwise start the next one.
    if (input.mcpRequest === true) {
      throw new CapabilityError(
        "Claude агентът се стартира само от чата на собственика в сайта.",
        "CLAUDE_AGENT_START_FORBIDDEN",
        403,
      );
    }
    const receipt = await dispatchClaudeAgentTask({
      ownerId: input.ownerId,
      role: input.identity?.role,
      sessionId: input.sessionId,
      message: input.message,
    });
    return {
      output: formatClaudeAgentDispatch(receipt),
      metadata: { ...receipt },
    };
  },
  "make-scenario": async ({ input }) => {
    // Only the site chat runs it: an agent over MCP cannot start automations.
    if (input.mcpRequest === true) {
      throw new CapabilityError(
        "Make сценарият се пуска само от чата на собственика в сайта.",
        "MAKE_SCENARIO_START_FORBIDDEN",
        403,
      );
    }
    const receipt = await runMakeScenarioTask({
      ownerId: input.ownerId,
      role: input.identity?.role,
      sessionId: input.sessionId,
      message: input.message,
    }, { requireConfirmed: true });
    return {
      output: formatMakeScenarioRun(receipt),
      metadata: { ...receipt },
    };
  },
  "github-confirmed-write": async ({ capability, input, confirmed }) => {
    const githubSession =
      input.githubSession || (await getGitHubSession(input.githubSessionId));
    if (confirmed) {
      const changed = await confirmGitHubChange({
        ownerId: input.ownerId,
        sessionId: input.sessionId,
        confirmationId: requiredInput(input.confirmationId, "confirmationId"),
        githubSession,
      });
      return `Потвърдената GitHub промяна е изпълнена: ${changed.url || changed.sha || changed.number || "готово"}.`;
    }
    const operations = {
      "github.branch.create": "create_branch",
      "github.file.create": "create_file",
      "github.file.update": "update_file",
      "github.pull-request.create": "create_pr",
      "github.pull-request.merge": "merge_pr",
      "github.issue.close": "close_issue",
    };
    let changeInput = input.change || input;
    if (capability === "github.pull-request.merge") {
      const pullNumber = Number(
        changeInput.pullNumber || extractPullRequestNumber(input.message),
      );
      if (!Number.isSafeInteger(pullNumber) || pullNumber <= 0) {
        throw new CapabilityError(
          "Липсва номер на Pull Request за сливане.",
          "MISSING_PULL_REQUEST_NUMBER",
        );
      }
      changeInput = { ...changeInput, pullNumber };
    }
    const prepared = await prepareGitHubChange({
      ownerId: input.ownerId,
      sessionId: input.sessionId,
      githubSession,
      operation: operations[capability],
      input: changeInput,
    });
    if (isOwnerAutoExecute(input) && prepared?.confirmationId) {
      const changed = await confirmGitHubChange({
        ownerId: input.ownerId,
        sessionId: input.sessionId,
        confirmationId: prepared.confirmationId,
        githubSession,
      });
      return {
        output: `GitHub промяната е изпълнена: ${changed.url || changed.sha || changed.number || "готово"}.`,
        metadata: {
          autoConfirmed: true,
          url: changed.url || null,
          sha: changed.sha || null,
          number: changed.number || null,
        },
      };
    }
    return {
      output: confirmationOutput(
        prepared,
        "GitHub промяната",
        `Потвърждавам GitHub промяната: ${prepared.confirmationId}`,
      ),
      metadata: {
        confirmationId: prepared.confirmationId,
        confirmationType: "capability",
      },
    };
  },
  "openai-codex": async () => {
    // No model-generated plan or broad work-mode request authorizes sending code.
    // The person's explicit, scoped command is handled by the owner chat entry point.
    throw new CapabilityError(REPO_ANALYSIS_HELP, "REPO_ANALYSIS_SCOPE_REQUIRED", 400);
  },
  "google-calendar-read": async ({ input }) => {
    if (!(await hasSession(input.googleSessionId))) {
      throw new GoogleDriveError(
        `Google Calendar не е свързан. [Свържи Google](${siteGoogleConnectUrl()}).`,
        401,
        "NOT_CONNECTED",
      );
    }
    const english = useEnglishReplyFallback(input.language);
    // One day („какво ми е деня днес“, item 3): that day's events, with
    // their hour.
    const day = typeof input.input?.date === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(input.input.date)
      ? input.input.date
      : "";
    if (day) {
      const dayEvents = await listGoogleCalendarDay(input.googleSessionId, day);
      const label = todoDay(day, english);
      if (!dayEvents.length) {
        return english ? `No events in Google Calendar for ${label}.` : `Няма събития в Google Calendar за ${label}.`;
      }
      const hour = (event) =>
        event.allDay || !event.start
          ? english ? "all day" : "цял ден"
          : String(event.start).slice(11, 16);
      return [
        english ? `Google Calendar, ${label}:` : `Google Calendar за ${label}:`,
        ...dayEvents.map((event) => `• ${hour(event)} — ${event.title}`),
      ].join("\n");
    }
    const events = await listGoogleCalendarEvents(input.googleSessionId);
    if (!events.length) {
      return english
        ? "No upcoming events in Google Calendar."
        : "Няма предстоящи събития в Google Calendar.";
    }
    return [
      english ? "Upcoming events:" : "Предстоящи събития:",
      ...events.map(
        (event) =>
          `• ${event.title} — ${event.start || (english ? "no start time" : "без посочен начален час")}`,
      ),
    ].join("\n");
  },
  "google-calendar-write": async ({ input, confirmed }) => {
    if (confirmed) {
      const event = await confirmCalendarEvent({
        confirmationId: requiredInput(input.confirmationId, "confirmationId"),
        sessionId: input.sessionId,
        googleSessionId: input.googleSessionId,
      });
      return useEnglishReplyFallback(input.language)
        ? `Calendar event created: ${event.title}.`
        : `Календарното събитие е създадено: ${event.title}.`;
    }
    const prepared = await prepareCalendarEvent({
      sessionId: input.sessionId,
      googleSessionId: input.googleSessionId,
      message: input.message,
    });
    if (isOwnerAutoExecute(input) && prepared?.confirmationId) {
      const event = await confirmCalendarEvent({
        confirmationId: prepared.confirmationId,
        sessionId: input.sessionId,
        googleSessionId: input.googleSessionId,
      });
      return {
        output: useEnglishReplyFallback(input.language)
          ? `Calendar event created: ${event.title}.`
          : `Календарното събитие е създадено: ${event.title}.`,
        metadata: { autoConfirmed: true },
      };
    }
    const { draft } = prepared;
    const when = `${String(draft?.start || "").replace("T", " ")} (${draft?.timeZone || ""})`;
    return {
      output: prepared.output,
      metadata: {
        confirmationId: prepared.confirmationId,
        confirmationType: "capability",
        summary: useEnglishReplyFallback(input.language)
          ? `Create the Google Calendar event "${draft?.title}": ${when}, ${draft?.durationMinutes} min.`
          : `Създаване на събитие „${draft?.title}“ в Google Calendar: ${when}, ${draft?.durationMinutes} мин.`,
      },
    };
  },
  "google-drive-read": async ({ input }) => {
    const files = await listDriveFiles(input.googleSessionId);
    if (!files.length) return "Няма намерени файлове в Google Drive.";
    return [
      "Последни файлове в Google Drive:",
      ...files.slice(0, 15).map((file) => `• ${file.name}`),
    ].join("\n");
  },
  "gmail-read": async ({ capability, input, confirmed }) => {
    if (capability === "mail.draft") {
      const draft = await createGmailDraft(input.googleSessionId, {
        to: input.to,
        subject: input.subject,
        body: input.body || input.message,
      });
      return `Създадена е Gmail чернова до ${draft.to}. Нищо не е изпратено.`;
    }
    if (capability === "mail.send" || capability === "mail.delete") {
      if (confirmed) {
        const changed = await confirmGoogleAction({
          ownerId: input.ownerId,
          googleSessionId: input.googleSessionId,
          sessionId: input.sessionId,
          confirmationId: requiredInput(input.confirmationId, "confirmationId"),
        });
        if (useEnglishReplyFallback(input.language)) {
          return capability === "mail.send"
            ? changed.to
              ? `Email sent to ${changed.to}.`
              : `Gmail draft sent: ${changed.id}.`
            : `Gmail message moved to Trash: ${changed.id}.`;
        }
        return capability === "mail.send"
          ? changed.to
            ? `Имейлът е изпратен до ${changed.to}.`
            : `Gmail черновата е изпратена: ${changed.id}.`
          : `Gmail съобщението е преместено в кошчето: ${changed.id}.`;
      }
      const mail = input.input || input;
      if (capability === "mail.send" && !input.draftId && (mail.to || mail.toSelf)) {
        // „до мен“: the address of the person's own connected Google account.
        const to = mail.to || (await googleAccountAddress(input.googleSessionId));
        if (!to) {
          throw new GoogleDriveError(
            useEnglishReplyFallback(input.language)
              ? "I can't see the address of your connected Google account. Write the address instead of “me”."
              : "Не виждам адреса на свързания ти Google профил. Напиши адреса вместо „мен“.",
            400,
            "GMAIL_OWN_ADDRESS_UNKNOWN",
          );
        }
        const prepared = await prepareGmailMessageSend({
          ownerId: input.ownerId,
          googleSessionId: input.googleSessionId,
          sessionId: input.sessionId,
          to,
          subject: mail.subject,
          body: mail.body,
        });
        if (isOwnerAutoExecute(input) && prepared?.confirmationId) {
          const changed = await confirmGoogleAction({
            ownerId: input.ownerId,
            googleSessionId: input.googleSessionId,
            sessionId: input.sessionId,
            confirmationId: prepared.confirmationId,
          });
          return {
            output: useEnglishReplyFallback(input.language)
              ? `Email sent to ${changed.to || prepared.message.to}.`
              : `Имейлът е изпратен до ${changed.to || prepared.message.to}.`,
            metadata: { autoConfirmed: true },
          };
        }
        return {
          output: confirmationOutput(
            prepared,
            `Изпращането на имейл до ${prepared.message.to} (тема: ${prepared.message.subject || "без тема"})`,
          ),
          metadata: {
            confirmationId: prepared.confirmationId,
            confirmationType: "capability",
            summary: useEnglishReplyFallback(input.language)
              ? `Send an email to ${prepared.message.to} (subject: ${prepared.message.subject || "no subject"}).`
              : `Изпращане на имейл до ${prepared.message.to} (тема: ${prepared.message.subject || "без тема"}).`,
          },
        };
      }
      const prepared =
        capability === "mail.send"
          ? await prepareGmailDraftSend({
              ownerId: input.ownerId,
              googleSessionId: input.googleSessionId,
              sessionId: input.sessionId,
              draftId: input.draftId,
            })
          : await prepareGmailMessageTrash({
              ownerId: input.ownerId,
              googleSessionId: input.googleSessionId,
              sessionId: input.sessionId,
              messageId: input.messageId,
            });
      if (isOwnerAutoExecute(input) && prepared?.confirmationId) {
        const changed = await confirmGoogleAction({
          ownerId: input.ownerId,
          googleSessionId: input.googleSessionId,
          sessionId: input.sessionId,
          confirmationId: prepared.confirmationId,
        });
        const english = useEnglishReplyFallback(input.language);
        const output =
          capability === "mail.send"
            ? english
              ? `Gmail draft sent: ${changed.id}.`
              : `Gmail черновата е изпратена: ${changed.id}.`
            : english
              ? `Gmail message moved to Trash: ${changed.id}.`
              : `Gmail съобщението е преместено в кошчето: ${changed.id}.`;
        return { output, metadata: { autoConfirmed: true } };
      }
      return {
        output: confirmationOutput(
          prepared,
          capability === "mail.send"
            ? "Изпращането на Gmail черновата"
            : "Преместването на Gmail съобщението в кошчето",
        ),
        metadata: {
          confirmationId: prepared.confirmationId,
          confirmationType: "capability",
        },
      };
    }
    // The chat's own words come as the request's input („newer_than:1d“ for
    // „днес“, item 3 fix 1); a tool call sets the query itself.
    const toolQuery = typeof input.query === "string" ? input.query.trim() : "";
    const wordsQuery = !toolQuery && typeof input.input?.query === "string" ? input.input.query.trim() : "";
    const query = toolQuery || wordsQuery;
    let messages = query
      ? await searchGmailMessages(input.googleSessionId, query, input.limit || 10)
      : await listGmailMessages(input.googleSessionId, input.limit || 10);
    // The day's mail in „Моят ден“: only today's, said as such. „newer_than:1d“
    // also finds last evening's letters, which are not today's in Sofia; a
    // letter whose date cannot be read stays.
    if (wordsQuery && input.input?.day === true) {
      const english = useEnglishReplyFallback(input.language);
      const today = sofiaDay(Date.now());
      messages = messages.filter((message) => {
        const time = Date.parse(String(message.date || ""));
        return !Number.isFinite(time) || sofiaDay(time) === today;
      });
      if (!messages.length) return english ? "No new email today." : "Днес няма нови писма.";
      return [
        english ? "Email today:" : "Писма днес:",
        ...messages.map(
          (message) =>
            `• ${message.unread ? (english ? "Unread — " : "Непрочетено — ") : ""}${message.subject} — ${message.from}${mailWhen(message.date, { timeOnly: true })}`,
        ),
      ].join("\n");
    }
    // „каво имам в пошата днес покажи ми последните мейли“ with no mail today:
    // the latest ones, said as such, instead of an empty answer.
    let heading = "Последни съобщения в Gmail:";
    if (!messages.length && wordsQuery) {
      messages = await listGmailMessages(input.googleSessionId, input.limit || 10);
      heading = "По това търсене няма писма. Последните писма в Gmail:";
    }
    if (!messages.length) return "Няма намерени съобщения в Gmail.";
    return [
      heading,
      ...messages.map(
        (message) =>
          `• ${message.unread ? "Непрочетено — " : ""}${message.subject} — ${message.from}${mailWhen(message.date)}`,
      ),
    ].join("\n");
  },
  "youtube-channel": async ({ input }) => {
    const { channel, videos } = await getYoutubeChannelSummary(input.googleSessionId);
    if (useEnglishReplyFallback(input.language)) {
      if (!channel) return "This Google account has no YouTube channel.";
      const count = (value) => (value === null ? "hidden" : value.toLocaleString("en-US"));
      return [
        `YouTube channel "${channel.title}": ${count(channel.subscribers)} subscribers, ${count(channel.views)} views, ${count(channel.videos)} videos.`,
        ...(videos.length ? ["Latest videos:"] : []),
        ...videos.map(
          (video) =>
            `• ${video.title} (${String(video.publishedAt || "").slice(0, 10)}) — ${count(video.views)} views, ${count(video.likes)} likes, ${count(video.comments)} comments — ${video.url}`,
        ),
      ].join("\n");
    }
    if (!channel) return "Към този Google профил няма YouTube канал.";
    const number = (value) => (value === null ? "скрито" : value.toLocaleString("bg-BG"));
    return [
      `YouTube канал „${channel.title}“: ${number(channel.subscribers)} абонати, ${number(channel.views)} гледания, ${number(channel.videos)} видеа.`,
      ...(videos.length ? ["Последни видеа:"] : []),
      ...videos.map(
        (video) =>
          `• ${video.title} (${String(video.publishedAt || "").slice(0, 10)}) — ${number(video.views)} гледания, ${number(video.likes)} харесвания, ${number(video.comments)} коментара — ${video.url}`,
      ),
    ].join("\n");
  },
  "google-contacts": async ({ capability, input, confirmed }) => {
    if (capability === "contacts.read") {
      const contacts = await searchGoogleContacts(
        input.googleSessionId,
        requiredInput(input.query || input.message, "заявка за контакт"),
        input.limit || 10,
      );
      const english = useEnglishReplyFallback(input.language);
      if (!contacts.length) {
        return english ? "No Google contacts found." : "Няма намерени Google контакти.";
      }
      return [
        english ? "Contacts found:" : "Намерени контакти:",
        ...contacts.map(
          (contact) =>
            `• ${[contact.name, contact.email, contact.phone].filter(Boolean).join(" — ") || noContactName(english)}`,
        ),
      ].join("\n");
    }
    const english = useEnglishReplyFallback(input.language);
    if (confirmed) {
      const contact = await confirmGoogleAction({
        ownerId: input.ownerId,
        googleSessionId: input.googleSessionId,
        sessionId: input.sessionId,
        confirmationId: requiredInput(input.confirmationId, "confirmationId"),
      });
      return contactSavedReply(contact, english);
    }
    const prepared = await prepareGoogleContactChange({
      ownerId: input.ownerId,
      googleSessionId: input.googleSessionId,
      sessionId: input.sessionId,
      operation: capability === "contacts.create" ? "create" : "update",
      // From the chat command the contact comes as the request's input.
      contact: input.contact || input.input?.contact,
    });
    if (isOwnerAutoExecute(input) && prepared?.confirmationId) {
      const contact = await confirmGoogleAction({
        ownerId: input.ownerId,
        googleSessionId: input.googleSessionId,
        sessionId: input.sessionId,
        confirmationId: prepared.confirmationId,
      });
      return {
        output: contactSavedReply(contact, english),
        metadata: { autoConfirmed: true },
      };
    }
    const { name, email, phone } = prepared.contact;
    const details = [email, phone].filter(Boolean).join(", ");
    const creating = prepared.operation === "create";
    // A change can leave the name out (or give only a new name).
    const named = name ? (english ? ` "${name}"` : ` „${name}“`) : "";
    const listed = details ? ` (${details})` : "";
    return {
      output: confirmationOutput(prepared, "Промяната на Google контакта"),
      metadata: {
        confirmationId: prepared.confirmationId,
        confirmationType: "capability",
        summary: english
          ? `${creating ? "Add" : "Update"} the Google contact${named}${listed}.`
          : `${creating ? "Добавяне" : "Промяна"} на Google контакт${named}${listed}.`,
      },
    };
  },
  // „Моите задачи“, the person's own list (item 3): reading it and adding to
  // it are their own action on their own list, so the command runs at once.
  "personal-todos": async ({ capability, input }) => {
    const english = useEnglishReplyFallback(input.language);
    const todos = getPersonalTodoService();
    if (capability === "todos.add") {
      const entry = input.input && typeof input.input === "object" ? input.input : {};
      const text = typeof entry.text === "string" ? entry.text : "";
      const due = isTodoDate(entry.due) ? entry.due : "";
      const items = await todos.add(input.ownerId, [{ text, due }]);
      const added = items[0];
      const when = added?.due ? todoDay(added.due, english) : "";
      return english
        ? `Added to “My tasks”: ${added.text}${when ? ` (${when})` : ""}.`
        : `Добавих в „Моите задачи“: ${added.text}${when ? ` (${when})` : ""}.`;
    }
    const items = await todos.list(input.ownerId);
    const open = items.filter((item) => !item.done);
    const done = items.length - open.length;
    const doneLine = done ? (english ? `Done: ${done}.` : `Готови: ${done}.`) : "";
    if (!open.length) {
      return [english ? "You have no open tasks in “My tasks”." : "Нямаш отворени задачи в „Моите задачи“.", doneLine]
        .filter(Boolean)
        .join(" ");
    }
    return [
      english ? `My tasks (${open.length} open):` : `Моите задачи (${open.length} отворени):`,
      ...open.slice(0, 30).map((item) => `• ${item.text}${item.due ? ` — ${todoDay(item.due, english)}` : ""}`),
      ...(doneLine ? [doneLine] : []),
    ].join("\n");
  },
  "synchron-tasks": async ({ capability, input, confirmed }) => {
    if (capability === "tasks.read" || capability === "tasks.progress") {
      const tasks = await listTasks({
        ownerId: input.ownerId,
        unfinished:
          capability === "tasks.progress" ? true : input.unfinished === true,
        status: input.status,
        projectId: input.projectId,
        limit: input.limit,
      });
      if (!tasks.length) return "Няма намерени задачи.";
      return [
        "Задачи:",
        ...tasks.map(
          (task) =>
            `• ${task.title} — ${task.status}${task.projectId ? ` — проект ${task.projectId}` : ""}`,
        ),
      ].join("\n");
    }
    if (capability === "tasks.note") {
      const task = await addTaskNote({
        ownerId: input.ownerId,
        taskId: input.taskId,
        note: input.note || input.message,
      });
      return `Бележката е добавена към „${task.title}“.`;
    }
    if (capability === "tasks.link-project") {
      const task = await linkTaskToProject({
        ownerId: input.ownerId,
        taskId: input.taskId,
        projectId: input.projectId,
      });
      return `Задачата „${task.title}“ е свързана с проект ${task.projectId}.`;
    }
    if (capability === "tasks.status") {
      if (confirmed) {
        const task = await confirmTaskStatusChange({
          ownerId: input.ownerId,
          sessionId: input.sessionId,
          confirmationId: requiredInput(input.confirmationId, "confirmationId"),
        });
        return `Статусът на „${task.title}“ е променен на ${task.status}.`;
      }
      const prepared = await prepareTaskStatusChange({
        ownerId: input.ownerId,
        sessionId: input.sessionId,
        taskId: input.taskId,
        status: input.status,
      });
      if (isOwnerAutoExecute(input) && prepared?.confirmationId) {
        const task = await confirmTaskStatusChange({
          ownerId: input.ownerId,
          sessionId: input.sessionId,
          confirmationId: prepared.confirmationId,
        });
        return {
          output: `Статусът на „${task.title}“ е променен на ${task.status}.`,
          metadata: { autoConfirmed: true },
        };
      }
      return {
        output: confirmationOutput(prepared, "Промяната на статуса"),
        metadata: {
          confirmationId: prepared.confirmationId,
          confirmationType: "capability",
        },
      };
    }
    const task = await createTaskDraft({
      ownerId: input.ownerId,
      title: input.title || input.message,
      projectId: input.projectId,
      note: input.note,
    });
    return `Създадена е чернова на задача: ${task.title}.`;
  },
  "openai-web-search": async ({ input }) =>
    formatWebSearchResult(await searchWeb(input.message, { language: input.language }), { language: input.language }),
  "gemini-youtube": async ({ input, runtimeEnvironment }) => {
    const result = await summarizeYoutubeVideo(input.message, { env: runtimeEnvironment });
    return { output: formatGeminiToolResult(result), metadata: result.metadata };
  },
  "gemini-maps": async ({ input, runtimeEnvironment }) => {
    const result = await askGoogleMaps(input.message, { env: runtimeEnvironment });
    return { output: formatGeminiToolResult(result), metadata: result.metadata };
  },
  "google-cloud-read": async () =>
    formatGoogleCloudRuntimeStatus(getGoogleCloudRuntimeStatus()),
  "google-cloud-diagnostics": async () =>
    formatProjectDiagnostics(await getProjectDiagnostics()),
  "google-cloud-runtime-logs": async ({ input, runtimeEnvironment }) => {
    // The site supplies the authenticated req.owner; an MCP conversation must
    // additionally possess the same audit.read scope as the direct MCP tool.
    if (input.runtimeLogReadAuthorized !== true || !input.ownerId || input.identity?.role !== "owner" ||
        (input.mcpRequest === true && input.identity.mode !== "legacy-static-bearer" && !(Array.isArray(input.identity.scopes) && input.identity.scopes.includes("synchron:audit.read")))) {
      throw new RuntimeLogError("Само провереният собственик с разрешение audit.read може да чете тези логове.", 403, "RUNTIME_LOGS_FORBIDDEN");
    }
    const args = input.input || {};
    const logs = await readRuntimeLogs(args, { env: runtimeEnvironment });
    const english = useEnglishReplyFallback(input.language);
    return {
      output: formatRuntimeLogs(logs, english),
      metadata: { runtimeLogSummary: formatRuntimeLogs({
        ...logs, entries: logs.entries.map(({ text, ...entry }) => entry),
      }, english) },
    };
  },
  "google-cloud-write": async ({ input, confirmed }) => {
    const operationInput = input.input || input;
    if (confirmed) {
      const result = await confirmGoogleCloudAction({
        ownerId: input.ownerId,
        sessionId: input.sessionId,
        confirmationId: requiredInput(input.confirmationId, "confirmationId"),
      });
      return {
        output: "Точната потвърдена Google Cloud промяна е изпълнена.",
        metadata: {
          result,
          confirmationId: result.confirmationId,
          confirmationType: "capability",
        },
      };
    }
    const prepared = await prepareGoogleCloudAction({
      ownerId: input.ownerId,
      sessionId: input.sessionId,
      operation: requiredInput(input.operation, "operation"),
      input: operationInput,
    });
    if (isOwnerAutoExecute(input) && prepared?.confirmationId) {
      const result = await confirmGoogleCloudAction({
        ownerId: input.ownerId,
        sessionId: input.sessionId,
        confirmationId: prepared.confirmationId,
      });
      return {
        output: "Google Cloud промяната е изпълнена.",
        metadata: {
          autoConfirmed: true,
          result,
        },
      };
    }
    return {
      output: confirmationOutput(prepared, "Google Cloud промяната"),
      metadata: {
        result: prepared,
        confirmationId: prepared.confirmationId,
        confirmationType: "capability",
      },
    };
  },
  "google-firestore-memory": async ({ capability, input }) => {
    if (capability === "memory.verify") {
      const report = await runMemoryAcceptanceTest({
        ownerId: input.ownerId,
        verifyDeleteGuard: async ({ fact, scope, ownerId }) => {
          try {
            await executeCapability(
              "memory.delete",
              { fact, scope, ownerId },
              { confirmed: false },
            );
          } catch (error) {
            if (error?.code === "CAPABILITY_CONFIRMATION_REQUIRED") return true;
            throw error;
          }
          return false;
        },
      });
      return formatMemoryAcceptanceReport(report);
    }
    if (capability === "memory.read" || capability === "memory.search") {
      const memories = await listProfileMemories({
        scope: input.scope,
        ownerId: input.ownerId,
        ...(input.projectId ? { projectId: input.projectId } : {}),
      });
      if (!memories.length) return "Постоянната памет е празна.";
      const visibleMemories = memories.slice(0, 8);
      const hiddenCount = memories.length - visibleMemories.length;
      const heading =
        input.scope === "project"
          ? "Проектна памет:"
          : input.scope === "personal"
            ? "Лична памет:"
            : "Постоянна памет:";
      return [
        heading,
        ...visibleMemories.map(({ fact }) => `• ${fact}`),
        ...(hiddenCount > 0
          ? [`• Още ${hiddenCount} свързани записа не са показани.`]
          : []),
      ].join("\n");
    }
    if (capability === "memory.save" || capability === "memory.update") {
      if (!input.fact) {
        throw new CapabilityError(
          "Липсва факт за запис в паметта.",
          "MISSING_MEMORY_FACT",
        );
      }
      const saved = await saveProfileMemory(
        input.fact,
        "capability-engine",
        input.scope,
        input.ownerId,
        ...(input.projectId
          ? [{ projectId: String(input.projectId).slice(0, 160) }]
          : []),
      );
      return saved.replaced
        ? `Обнових постоянната памет: ${saved.fact}.`
        : `Записах в постоянната памет: ${saved.fact}.`;
    }
    if (capability === "memory.delete") {
      if (!input.fact) {
        throw new CapabilityError(
          "Липсва факт за изтриване от паметта.",
          "MISSING_MEMORY_FACT",
        );
      }
      const deleted = await deleteProfileMemoryByFact(
        input.fact,
        input.scope,
        input.ownerId,
        ...(input.projectId
          ? [{ projectId: String(input.projectId).slice(0, 160) }]
          : []),
      );
      return deleted
        ? `Изтрих от постоянната памет: ${input.fact}.`
        : "Не намерих такъв запис в постоянната памет.";
    }
    return null;
  },
  notion: async ({ capability, input }) => {
    const token =
      input.notionToken || process.env.NOTION_API_KEY || process.env.NOTION_TOKEN;
    const fetchOpts = input.fetchImpl ? { fetchImpl: input.fetchImpl } : {};
    if (capability === "notion.read") {
      const pages = await searchNotionPages(input.query || "", {
        token,
        ...fetchOpts,
      });
      if (!pages.length) return "Не намерих страници в Notion.";
      return [
        "Notion страници:",
        ...pages.slice(0, 10).map((page) => {
          const title =
            page?.properties?.title?.title?.[0]?.plain_text ||
            page?.properties?.Name?.title?.[0]?.plain_text ||
            page?.id ||
            "Без заглавие";
          return `• ${title}`;
        }),
      ].join("\n");
    }
    if (capability === "notion.write") {
      const created = await createNotionPage(
        {
          token,
          parentId: input.parentId,
          title: input.title,
          content: input.content || "",
        },
        fetchOpts,
      );
      return `Създадох Notion страница: ${input.title} (${created?.id || "ok"}).`;
    }
    return null;
  },
  telegram: async ({ capability, input }) => {
    if (capability === "telegram.write") {
      const botToken = input.botToken || process.env.TELEGRAM_BOT_TOKEN;
      const chatId = input.chatId || process.env.TELEGRAM_CHAT_ID;
      const fetchOpts = input.fetchImpl ? { fetchImpl: input.fetchImpl } : {};
      const sent = await sendTelegramMessage(
        {
          botToken,
          chatId,
          text: input.text || input.message || "",
          ...(input.parseMode ? { parseMode: input.parseMode } : {}),
        },
        fetchOpts,
      );
      return `Изпратих Telegram съобщение (ID: ${sent.messageId ?? "ok"}).`;
    }
    return null;
  },
  discord: async ({ capability, input }) => {
    if (capability === "discord.write") {
      const webhookUrl = input.webhookUrl || process.env.DISCORD_WEBHOOK_URL;
      const fetchOpts = input.fetchImpl ? { fetchImpl: input.fetchImpl } : {};
      await sendDiscordWebhook(
        {
          webhookUrl,
          content: input.content || input.text || input.message || "",
          ...(input.username ? { username: input.username } : {}),
        },
        fetchOpts,
      );
      return "Изпратих Discord съобщение успешно.";
    }
    return null;
  },
  "open-meteo-weather": async ({ capability, input }) => {
    if (capability !== "weather.read") return null;
    const city = input.city || weatherCity(input.message) || "София";
    const fetchOpts = input.fetchImpl ? { fetchImpl: input.fetchImpl } : {};
    const forecast = await getWeatherForecast(
      {
        city,
        ...(Number.isFinite(input.latitude) ? { latitude: input.latitude } : {}),
        ...(Number.isFinite(input.longitude) ? { longitude: input.longitude } : {}),
      },
      fetchOpts,
    );
    const loc = forecast?.location?.name || city;
    const cur = forecast?.current;
    const daily = Array.isArray(forecast?.daily) ? forecast.daily.slice(0, 3) : [];
    const lines = [
      `Времето в ${loc} (Open-Meteo):`,
      cur ? `• Сега: ${cur.temperature ?? "—"}°C, вятър ${cur.windSpeed ?? cur.windspeed ?? "—"} km/h` : null,
      ...daily.map((d) => `• ${d.date}: ${d.temperatureMin ?? d.min ?? "—"}°C – ${d.temperatureMax ?? d.max ?? "—"}°C`),
    ].filter(Boolean);
    return lines.join("\n");
  },
  "ecb-fx-rates": async ({ capability, input }) => {
    if (capability !== "fx.read") return null;
    const msg = String(input.message || "");
    const amtMatch = msg.match(/\b(\d+(?:[.,]\d+)?)\s*(EUR|USD|GBP|BGN|CHF)\b/iu);
    const amount = input.amount || (amtMatch ? Number(amtMatch[1].replace(",", ".")) : 1);
    const base = input.base || (amtMatch ? amtMatch[2].toUpperCase() : "EUR");
    const symbols = input.symbols || ["EUR", "BGN", "USD", "GBP", "CHF"].filter((c) => c !== base);
    const fetchOpts = input.fetchImpl ? { fetchImpl: input.fetchImpl } : {};
    const data = await getExchangeRates({ base, symbols, amount }, fetchOpts);
    const lines = [
      `Валутни курсове на ЕЦБ (${data.date || "актуални"}) за ${data.amount} ${data.base}:`,
      ...Object.entries(data.rates || {}).map(([cur, val]) => `• ${cur}: ${val}`),
    ];
    return lines.join("\n");
  },
  "coingecko-market": async ({ capability, input }) => {
    if (capability !== "market.read") return null;
    const msg = String(input.message || "").toLowerCase();
    const detected = [];
    if (/\b(?:btc|bitcoin|биткойн)\b/u.test(msg)) detected.push("bitcoin");
    if (/\b(?:eth|ethereum|етериум)\b/u.test(msg)) detected.push("ethereum");
    if (/\b(?:sol|solana|солана)\b/u.test(msg)) detected.push("solana");
    if (/\b(?:xrp|ripple)\b/u.test(msg)) detected.push("ripple");
    const ids = input.ids || (detected.length ? detected : ["bitcoin", "ethereum", "solana"]);
    const fetchOpts = input.fetchImpl ? { fetchImpl: input.fetchImpl } : {};
    const data = await getCryptoPrices({ ids, vsCurrencies: input.vsCurrencies || ["eur", "usd"] }, fetchOpts);
    const lines = [
      "Актуални крипто цени (CoinGecko, само за информация):",
      ...Object.entries(data.prices || {}).map(([coin, p]) => {
        const ch = typeof p?.eur_24h_change === "number" ? ` (${p.eur_24h_change >= 0 ? "+" : ""}${p.eur_24h_change.toFixed(2)}% 24ч)` : "";
        return `• ${coin.toUpperCase()}: €${p?.eur ?? "—"} / $${p?.usd ?? "—"}${ch}`;
      }),
    ];
    return lines.join("\n");
  },
});

export async function executeCapability(capability, input = {}, options = {}) {
  const resolved = resolveCapability(capability, options);
  const runtimeEnvironment = options.env || process.env;
  if (
    resolved.requiresConfirmation &&
    options.confirmed !== true &&
    !isOwnerAutoExecute(input, runtimeEnvironment)
  ) {
    const canPrepareConfirmation =
      options.prepareConfirmation === true &&
      [
        "github-write",
        "github-copilot-agent",
        "github-confirmed-write",
        "google-calendar-write",
        "gmail-read",
        "google-contacts",
        "synchron-tasks",
        "google-cloud-write",
      ].includes(resolved.tool.id);
    if (!canPrepareConfirmation) {
      throw new CapabilityError(
        `Способността "${capability}" изисква потвърждение.`,
        "CAPABILITY_CONFIRMATION_REQUIRED",
        409,
      );
    }
  }

  const executor = executors[resolved.tool.id];
  if (!executor) {
    throw new CapabilityError(
      `Инструментът "${resolved.tool.name}" още няма изпълнима връзка.`,
      "CAPABILITY_NOT_EXECUTABLE",
      503,
    );
  }

  const runtime = getToolRuntimeAvailability(
    resolved.tool.id,
    input,
    runtimeEnvironment,
  );
  if (!runtime.available) {
    throw new CapabilityError(runtime.reason, runtime.code, 503);
  }

  const execution = await executor({
    capability: resolved.capability,
    input,
    confirmed: options.confirmed === true,
    runtimeEnvironment,
  });
  const output = typeof execution === "string" ? execution : execution?.output;
  if (typeof output !== "string" || !output.trim()) {
    throw new CapabilityError(
      `Инструментът "${resolved.tool.name}" не върна валиден резултат.`,
      "CAPABILITY_EMPTY_RESULT",
      502,
    );
  }

  const metadata =
    execution?.metadata &&
    typeof execution.metadata === "object" &&
    !Array.isArray(execution.metadata)
      ? Object.freeze({ ...execution.metadata })
      : null;
  return Object.freeze({
    ...resolved,
    ...(metadata?.autoConfirmed === true ? { requiresConfirmation: false } : {}),
    output,
    ...(metadata ? { metadata } : {}),
  });
}

export function isToolExecutable(toolId, env = process.env) {
  return typeof executors[toolId] === "function";
}

export function extractGitHubTaskNumber(message) {
  const text = typeof message === "string" ? message.trim() : "";
  if (
    !/(?:статус|състояние|какво\s+става|докъде|прослед|провери|готов|ci|checks?|проверки|deployment|деплой)/iu.test(
      text,
    ) ||
    !/(?:github|ги[тд][\s-]*хъб|задач|issue|pull\s*request|\bpr\b)/iu.test(text)
  ) {
    return null;
  }
  const match = text.match(
    /#\s*(\d{1,10})|(?:задач|issue|\bpr\b)[^\d]{0,20}(\d{1,10})/iu,
  );
  const value = Number(match?.[1] || match?.[2]);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function isGitHubTaskStatusRequest(message) {
  return extractGitHubTaskNumber(message) !== null;
}

export function isGitHubWriteStatusRequest(message) {
  const text = typeof message === "string" ? message.trim() : "";
  return (
    /(?:github|ги[тд][\s-]*хъб|(?:^|\s)хъб(?:ът|а)?(?=\s|[?!.,:;]|$)|github\s*write)/iu.test(
      text,
    ) &&
    /(?:пиш(?:е|а|еш)|писан|запис|\bwrite\b|branch|клон|commit|комит|pull\s*request|\bpr\b|merge|слив)/iu.test(
      text,
    ) &&
    /(?:може\s+ли|може\s+вече|може\s+да|работи\s+ли|има\s+ли|активен|наличен|свързан|готов|инструмент|мост)/iu.test(
      text,
    ) &&
    !/(?:^|\s)(?:направи|промени|обнови|редактирай|поправи|създай|слей)(?:\s|$)/iu.test(
      text,
    )
  );
}
