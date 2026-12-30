import { copilotExistingIssueIntent } from "./copilotIssueIntent.js";
import { latinToCyrillic } from "./latinCyrillic.js";
import { isVagueCodeChangeAsk, isVagueCodeTask } from "./vagueCodeTask.js";
import {
  DEFAULT_GEMINI_CHAT_MODEL,
  DEFAULT_OPENAI_PLANNER_MODEL,
  isAiProviderConfigured,
  requestAiResponse,
  requestGeminiResponse,
  requestOpenAIResponse,
} from "./novariumService.js";
import {
  isVertexAiConfigured,
  requestVertexAiGeminiResponse,
} from "./vertexAiGeminiService.js";
import { resolveChatModelChoice, resolveWorkAgentModel, resolveWorkAgentProvider } from "./workModeService.js";

const DEFAULT_PLANNER_TIMEOUT_MS = 40000;
// One engine that hangs must not use up the whole time: on the live site
// (15.12.2026) „kolko e dolara kum evroto dnes“ ended in AGENT_PLANNER_TIMEOUT
// every time, while the same words in Cyrillic planned fx.read at once.
const PROVIDER_TIMEOUT_MS = 18000;
const MAX_PLANNED_CALLS = 8;

// Every explicit current picker uses the same planner and canonical model
// mapping. Auto and unsupported/legacy IDs keep the established sequence.
export function selectedCapabilityPlannerModel(modelId) {
  const id = resolveChatModelChoice(modelId);
  return id && resolveWorkAgentProvider(id) && resolveWorkAgentModel(id) ? id : undefined;
}

const CAPABILITY_ACTIONS = Object.freeze({
  "system.integrations.status": "infrastructure.read",
  "system.configuration.read": "infrastructure.read",
  "calendar.read": "calendar.read",
  "calendar.write": "calendar.write",
  "code.read": "github.read",
  "code.task-status": "github.read",
  "code.copilot-task-status": "github.read",
  "code.write": "github.write",
  "code.copilot-task": "github.copilot.assignment",
  "github.pull-request.merge": "github.write",
  "infrastructure.googlecloud.read": "infrastructure.read",
  "infrastructure.googlecloud.diagnostics.read": "infrastructure.read",
  "infrastructure.googlecloud.write": "infrastructure.write",
  "files.read": "drive.read",
  "mail.read": "mail.read",
  "youtube.channel": "youtube.read",
  "memory.read": "memory.read",
  "memory.verify": "memory.test",
  "tasks.read": "tasks.read",
  "tasks.draft": "tasks.draft",
  "tasks.progress": "tasks.read",
  "web.search": "web.read",
  "video.read": "web.read",
  "places.search": "web.read",
  // The free public data tools (RADKO 15.12.2026: the specialists only
  // talked; the planner did not know these tools).
  "weather.read": "weather.read",
  "fx.read": "fx.read",
  "market.read": "market.read",
});

const PLANNER_INSTRUCTIONS = [
  "Ти си планировчикът на NovariumAI.",
  "Определи кои реални способности трябва да бъдат извикани, за да се изпълни последната заявка.",
  "Не отговаряй на потребителя и не обяснявай решението си.",
  "Върни само валиден JSON във формат:",
  '{"calls":[{"capability":"code.read","request":"точната подзадача","scope":"project"}]}',
  "Разрешени способности:",
  "- system.integrations.status: обща реална проверка кои инструменти работят и кои връзки липсват",
  "- system.configuration.read: защитена проверка на ядрото и Google Cloud runtime настройките без техните стойности",
  "- code.read: четене и проверка на разрешеното GitHub хранилище",
  "- code.task-status: реално проследяване на конкретна GitHub задача или Pull Request по номер, проверките и production статуса",
  "- code.copilot-task: изпращане на изрично поисканата кодова задача към Copilot cloud agent в конфигурираното хранилище; без допълнителен prompt за всяка задача, без merge и deploy",
  "- code.copilot-task-status: прочит на GitHub Issue по номер, включително състоянието му и проверките на свързан PR",
  "- code.write: legacy директен път; превърни заявените промени в кода в code.copilot-task",
  "- github.pull-request.merge: сливане на конкретен Pull Request към main след зелени проверки; винаги изисква точно потвърждение",
  "- infrastructure.googlecloud.read: реална проверка на текущия Google Cloud / Cloud Run runtime без стойности на secrets",
  "- infrastructure.googlecloud.diagnostics.read: проверка само за четене на Cloud Run, Firestore, Cloud Build, Monitoring, Logging, Cloud Resource Manager и метаданни за версии на тайни",
  "- infrastructure.googlecloud.write: точна IAM, Cloud Run service identity или synchron-main-deploy Cloud Build trigger промяна; винаги изисква отделно потвърждение и exact 40-символен commit SHA при build",
  "- calendar.read: четене на Google Calendar",
  "- calendar.write: подготвяне на ново Google Calendar събитие или напомняне; винаги изисква точно потвърждение преди запис",
  "- files.read: четене на Google Drive",
  "- mail.read: четене на Gmail",
  "- youtube.channel: статистика на собствения YouTube канал на човека и последните му видеа",
  "- memory.read: четене на постоянната памет",
  "- memory.verify: реален изолиран тест на запис, извличане, промяна, защита и изтриване в постоянната памет",
  "- tasks.read: показване на запазените задачи",
  "- tasks.progress: показване само на незавършените задачи",
  "- tasks.draft: създаване на нова чернова на задача в постоянния Task Journal",
  "- web.search: актуална проверка в интернет",
  "- video.read: обобщение или въпрос за видео в YouTube по линк в съобщението",
  "- places.search: места, адреси, работно време и маршрути през Google Карти",
  "- weather.read: прогноза за времето за град и дни (Open-Meteo); за въпрос за времето ползвай това, не web.search",
  "- fx.read: валутни курсове на ЕЦБ и превръщане на сума от една валута в друга",
  "- market.read: текущи цени на криптовалути и пазарни котировки",
  "Правила:",
  "- Извиквай способност само за действие, което потребителят иска да се изпълни сега.",
  "- Само споменаване на календар, GitHub, Drive, Gmail, памет или интернет не е заявка за инструмент.",
  "- Текст в пример, личен факт, временна бележка, цитат, отрицателна инструкция или описание какво да не се прави не е заявка за инструмент.",
  "- При „само за четене“, „read-only“ или обща забрана да се правят промени никога не планирай code.write.",
  "- Записът и изтриването на памет се обработват отделно от сървъра; не планирай memory.save или memory.delete.",
  "- Когато потребителят изрично иска паметта да се тества сама или да се докаже реално, използвай memory.verify, а не memory.read.",
  "- За промяна в кода на проекта използвай code.copilot-task по подразбиране; при заявка за сливане или deploy не изпълнявай тези действия.",
  "- За въпрос какво става с конкретна GitHub задача или Pull Request по номер използвай code.task-status, а не code.read.",
  "- Използвай code.copilot-task, когато човек изрично поиска кодова промяна в проекта; самото обсъждане или предложение не е разрешение за възлагане.",
  "- За възлагане изпращай точната последна заявка на човека; не добавяй тайни, профилна памет или неподкрепени изисквания.",
  "- Не дублирай една и съща способност за една и съща подзадача.",
  '- Ако не е нужен инструмент, върни {"calls":[]}.',
].join("\n");

export function hasExplicitReadOnlyBoundary(message) {
  const text = typeof message === "string" ? message.trim() : "";
  if (!text) return false;
  return (
    /(?:само\s+за\s+четене|само\s+прочети|read[\s-]*only)/iu.test(text) ||
    /(?:без|никакви?)\s+(?:кодови\s+)?промени/iu.test(text) ||
    /(?:покажи|провери)\s+само\s+(?:статуса|статус|състоянието)/iu.test(text) ||
    /(?:^|[.!?]\s*)не\s+(?:прави|извършвай)\s+(?:никакви\s+)?промени(?=\s*[.!?]?\s*$)/iu.test(
      text,
    )
  );
}

export function isReadOnlyIntegrationStatusRequest(message) {
  const text = typeof message === "string" ? message.trim() : "";
  if (!text) return false;

  const mentionsIntegration =
    /(?:инструмент(?:ите)?|връзк(?:и|ите)|интеграци(?:и|ите)|ai\s*(?:двигател(?:и|ите)?|доставчик(?:и|ите)?|provider(?:s)?)|openai|gemini|grok|google\s*drive|драйв|gmail|джимейл|google\s*calendar|календар)/iu.test(
      text,
    );
  const asksForStatus =
    /(?:статус|състояние|конфигуриран|достъпен|достъпни|активен|активни|свързан|свързани|работи|работят|мога\s+да\s+(?:ги\s+)?използвам|кои\s+.*(?:работят|достъпни|активни))/iu.test(
      text,
    );
  // The data itself, also when it is named right after the verb („Покажи
  // календара ми, ако работи“, review r6); „Покажи статуса на календара“
  // still asks for the status.
  const asksForData =
    (/(?:покажи|прочети|намери|изброй|търси|анализирай).{0,45}(?:файлове|писма|имейли|съобщения|събития|срещи)/iu.test(
      text,
    ) ||
      /(?:покажи|прочети)\s+(?:ми\s+)?(?:календара|програмата|пощата|контактите)/iu.test(text)) &&
    !/(?:само\s+(?:статуса|статус|състоянието)|без\s+да\s+(?:четеш|показваш|отваряш))/iu.test(
      text,
    );

  return mentionsIntegration && asksForStatus && !asksForData;
}

export class AgentPlannerError extends Error {
  constructor(message, code = "AGENT_PLANNER_ERROR") {
    super(message);
    this.name = "AgentPlannerError";
    this.code = code;
  }
}

function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function extractJsonObject(content, { strict = false } = {}) {
  const cleanContent = String(content || "")
    .replace(/^```(?:json)?\s*/iu, "")
    .replace(/\s*```$/u, "")
    .trim();
  const firstBrace = cleanContent.indexOf("{");
  const lastBrace = cleanContent.lastIndexOf("}");
  if (firstBrace < 0 || lastBrace <= firstBrace) {
    throw new AgentPlannerError(
      "AI планировчикът не върна JSON план.",
      "AGENT_PLANNER_INVALID_RESPONSE",
    );
  }
  try {
    return JSON.parse(strict ? cleanContent : cleanContent.slice(firstBrace, lastBrace + 1));
  } catch {
    throw new AgentPlannerError(
      "AI планировчикът върна невалиден JSON план.",
      "AGENT_PLANNER_INVALID_JSON",
    );
  }
}

function cleanScope(value) {
  return value === "personal" || value === "project" ? value : undefined;
}

function extractCommitSha(value) {
  const match = String(value || "").match(/\b[a-f0-9]{40}\b/iu);
  return match?.[0]?.toLowerCase() || null;
}

function sanitizeCloudBuildInput(call, originalMessage) {
  const rawInput =
    call?.input && typeof call.input === "object" && !Array.isArray(call.input)
      ? call.input
      : {};
  const commitSha =
    typeof rawInput.commitSha === "string"
      ? rawInput.commitSha.trim().toLowerCase()
      : typeof call?.commitSha === "string"
        ? call.commitSha.trim().toLowerCase()
        : extractCommitSha(originalMessage);
  if (!/^[a-f0-9]{40}$/u.test(commitSha || "")) return null;
  const input = { commitSha, branch: "main" };
  for (const field of ["triggerId", "triggerName", "location"]) {
    if (typeof rawInput[field] === "string" && rawInput[field].trim()) {
      input[field] = rawInput[field].trim();
    }
  }
  return input;
}

// A selected GitHub read must not depend on the planner repeating magic
// GitHub/commit words. For a standalone latest-revision question, ground
// the read in the current user turn and dispatch the existing exact main
// SHA operation. This does not select a tool: an actual code.read plan is
// still required. Other questions keep their existing routing.
export function asksForLatestProjectRevision(message) {
  const text = typeof message === "string" ? message.trim() : "";
  return /^(?:коя\s+ревизия\s+беше\s+добавена\s+най[ -]скоро\s+в\s+(?:нашия\s+)?проект(?:а)?|коя\s+е\s+(?:последната|най-новата)\s+ревизия\s+(?:на|в)\s+(?:нашия\s+)?проект(?:а)?|what\s+is\s+the\s+(?:latest|most\s+recent)\s+revision\s+(?:of|in)\s+(?:our|the)\s+project)\s*[?!.]?$/iu.test(text);
}

export function sanitizeCapabilityPlan(plan, originalMessage) {
  const calls = Array.isArray(plan?.calls) ? plan.calls : [];
  const requests = [];
  const seen = new Set();
  const statusOnlyRequest = isReadOnlyIntegrationStatusRequest(originalMessage);
  const latestRevisionRead = asksForLatestProjectRevision(originalMessage);
  const existingIssueIntent = copilotExistingIssueIntent(originalMessage);

  for (const call of calls.slice(0, MAX_PLANNED_CALLS)) {
    const requestedCapability =
      typeof call?.capability === "string" ? call.capability.trim() : "";
    const capability =
      requestedCapability === "code.write"
        ? "code.copilot-task"
        : requestedCapability;
    const action = CAPABILITY_ACTIONS[capability];
    if (!action) continue;
    if (existingIssueIntent?.kind === "existing" && capability !== "code.copilot-task") continue;
    if (existingIssueIntent?.kind === "ambiguous" && ["code.copilot-task", "github.pull-request.merge"].includes(capability)) continue;
    if (latestRevisionRead && capability !== "code.read") continue;
    if (statusOnlyRequest && capability !== "system.integrations.status") {
      continue;
    }
    if (
      ["code.write", "code.copilot-task", "github.pull-request.merge"].includes(capability) &&
      hasExplicitReadOnlyBoundary(originalMessage)
    ) {
      continue;
    }
    // A code task with no „what“ is asked about in the answer, not assigned,
    // and not answered with the last commit either (live 15.12.2026: the
    // planner read GitHub and showed #877 instead of asking).
    if (capability === "code.copilot-task" && isVagueCodeTask(originalMessage)) continue;
    if (capability.startsWith("code.") && isVagueCodeChangeAsk(originalMessage)) continue;

    const plannedRequest =
      typeof call?.request === "string" ? call.request.trim() : "";
    const requestMessage = latestRevisionRead
      ? "Покажи SHA на последния commit в main."
      : ["code.write", "code.copilot-task", "github.pull-request.merge"].includes(capability)
        ? originalMessage
        : plannedRequest || originalMessage;
    const cloudBuildInput =
      capability === "infrastructure.googlecloud.write" &&
      call?.operation === "run_cloud_build_trigger"
        ? sanitizeCloudBuildInput(call, originalMessage)
        : null;
    if (
      capability === "infrastructure.googlecloud.write" &&
      call?.operation === "run_cloud_build_trigger" &&
      !cloudBuildInput
    ) {
      continue;
    }
    const scope = latestRevisionRead ? undefined : cleanScope(call?.scope);
    const key = `${capability}\u0000${requestMessage}\u0000${scope || ""}\u0000${JSON.stringify(cloudBuildInput)}`;
    if (seen.has(key)) continue;
    seen.add(key);

    requests.push({
      capability,
      action,
      message: requestMessage,
      ...(scope ? { scope } : {}),
      ...(cloudBuildInput
        ? { operation: "run_cloud_build_trigger", input: cloudBuildInput }
        : {}),
    });
  }

  return requests;
}

// Every real message is read by its meaning (RADKO 15.12.2026, live on
// 342ecad: „колко е доларът към еврото днес“ and „kakvo imam v kalendara
// utre“ ran no tool, because only known words opened the planner; a month of
// adding words did not fix it). The planner itself decides whether a tool is
// needed and which; it plans nothing for plain conversation. Only a greeting,
// a thank-you or a question about the tool list (answered from that list)
// skips it, and a very long pasted text is left to the detector.
const SMALL_TALK_PHRASE = "(?:как\\s+(?:си|сте|е|върви)|какво\\s+(?:правиш|става|ново|мислиш|можеш)|кой\\s+си|здрав(?:ей|ейте|ко)|здрасти|хей|ей|благодаря|мерси|добро\\s+(?:утро|вечер)|добър\\s+ден|лека\\s+нощ|чао|ок(?:ей)?|добре|супер|давай|точно|разбрах|ясно|да|не|hi|hello|hey|thanks?|ok|okay|yes|no|go)";
// One or more such words alone: „супер, давай“, „ок добре“, „Как си днес?“.
const SMALL_TALK = new RegExp(`^${SMALL_TALK_PHRASE}(?:[\\s,!.?]+(?:${SMALL_TALK_PHRASE}|днес|много|бе|де))*[\\s!.,?)(]*$`, "iu");
const TOOL_LIST_QUESTION = /инструмент|възможност|\btools?\b/iu;
const MAX_PLANNED_CHARS = 1500;
export function asksForSomething(message) {
  const raw = typeof message === "string" ? message.trim() : "";
  if (!raw || raw.length > MAX_PLANNED_CHARS) return false;
  const text = /[a-z]{3}/iu.test(raw) ? latinToCyrillic(raw) : raw;
  if (!/\p{L}/u.test(text) || SMALL_TALK.test(text) || SMALL_TALK.test(raw)) return false;
  if (TOOL_LIST_QUESTION.test(text) || TOOL_LIST_QUESTION.test(raw)) return false;
  return text.split(/\s+/u).length >= 2;
}

export function shouldUseAgentPlanner(message, fallbackRequests = []) {
  if (Array.isArray(fallbackRequests) && fallbackRequests.length > 0) {
    return true;
  }
  const text = typeof message === "string" ? message.trim() : "";
  if (!text) return false;
  if (asksForSomething(text)) return true;
  return (
    /(?:^|\s)(?:изпълни|направи|провери|покажи|намери|прочети|потърси|обнови|подобри|промени|редактирай|създай|свържи|изпрати|резервирай|напомни|improve)(?=\s|:|$)/iu.test(
      text,
    ) &&
    /(?:github|ги[тд][\s-]*хъб|хъб(?:ът|а)?|хранилищ|репозитор|код|календар|calendar|напомни|напомнян|drive|драйв|gmail|имейл|поща|памет|задач|task|интернет|web|сайт|google\s*cloud|cloud\s*run|гуг[ъал]+\s*клауд|гуг[ъал]+\s*конзол|ai\s*(?:двигател|доставчик|provider)|openai|gemini|grok)/iu.test(
      text,
    )
  );
}

export async function planCapabilities({
  geminiApiKey = process.env.GEMINI_API_KEY,
  openAiApiKey = process.env.OPENAI_API_KEY,
  geminiModel = process.env.GEMINI_PLANNER_MODEL ||
    process.env.GEMINI_MODEL ||
    DEFAULT_GEMINI_CHAT_MODEL,
  openAiModel = process.env.OPENAI_PLANNER_MODEL ||
    DEFAULT_OPENAI_PLANNER_MODEL,
  message,
  fetchImpl = fetch,
  timeoutMs = process.env.GEMINI_PLANNER_TIMEOUT_MS ||
    process.env.OPENAI_PLANNER_TIMEOUT_MS,
  // Vertex Gemini through the service's own Google account, first: on the
  // live site the API key and OpenAI both failed (RADKO 14.12.2026, „защо не
  // може от там да ти го даде като задача“), so a plain ask for a GitHub
  // task, a calendar entry or a memory planned nothing.
  vertexReady = isVertexAiConfigured(),
  vertexRequest = requestVertexAiGeminiResponse,
  onPlannerReceipt,
  selectedPlannerModel,
  selectedRequester = requestAiResponse,
  selectedProviderConfigured = isAiProviderConfigured,
}) {
  const selectedId = selectedCapabilityPlannerModel(selectedPlannerModel);
  const selected = selectedId ? {
    name: resolveWorkAgentProvider(selectedId),
    model: resolveWorkAgentModel(selectedId),
    request: selectedRequester,
  } : null;
  if (selected && !selectedProviderConfigured(selected.name)) {
    throw new AgentPlannerError(
      "Избраният AI планировчик не е конфигуриран.",
      "AGENT_PLANNER_SELECTED_NOT_CONFIGURED",
    );
  }
  // One selected provider attempt. No budget-consuming provider switch or
  // automatic retry after uncertain dispatch or missing/wrong model evidence.
  const providers = selected ? [selected] : [
    vertexReady && {
      name: "vertex",
      request: vertexRequest,
      // Live 15.12.2026: Vertex took past 18 s on „kolko e dolara kum
      // evroto dnes“ while thinking; the plan is a few lines of JSON.
      thinkingLevel: "LOW",
    },
    geminiApiKey && {
      name: "gemini",
      apiKey: geminiApiKey,
      model: geminiModel,
      request: requestGeminiResponse,
    },
    openAiApiKey && {
      name: "openai",
      apiKey: openAiApiKey,
      model: openAiModel,
      request: requestOpenAIResponse,
    },
  ].filter(Boolean);

  if (!providers.length) {
    throw new AgentPlannerError(
      "AI планировчикът не е конфигуриран.",
      "AGENT_PLANNER_NOT_CONFIGURED",
    );
  }

  const controller = new AbortController();
  const totalMs = parsePositiveInteger(timeoutMs, DEFAULT_PLANNER_TIMEOUT_MS);
  const startedAt = Date.now();
  const timeout = setTimeout(() => controller.abort(), totalMs);

  try {
    // Latin letters („kolko e dolara“) go to the planner with the same words
    // in Cyrillic beside them, so the engine reads Bulgarian it knows.
    const raw = typeof message === "string" ? message : String(message ?? "");
    const cyrillic = /[a-z]{3}/iu.test(raw) ? latinToCyrillic(raw) : raw;
    const request = cyrillic !== raw
      ? `${raw}\n(същото на кирилица: ${cyrillic})`
      : raw;
    const plannerInput = `${PLANNER_INSTRUCTIONS}\n\n[ЗАЯВКА]\n${request}`;
    let timedOut = false;
    let adapterAttempts = 0;
    for (const provider of providers) {
      const remaining = totalMs - (Date.now() - startedAt);
      if (remaining <= 0 || controller.signal.aborted) {
        timedOut = true;
        break;
      }
      const own = new AbortController();
      const stopOwn = () => own.abort();
      controller.signal.addEventListener("abort", stopOwn, { once: true });
      const ownTimeout = setTimeout(
        stopOwn,
        Math.min(remaining, Math.max(PROVIDER_TIMEOUT_MS, Math.floor(totalMs / providers.length))),
      );
      const providerStart = Date.now();
      try {
        adapterAttempts += 1;
        const response = await provider.request({
          apiKey: provider.apiKey,
          ...(selected ? { provider: selected.name, maxTokens: 4096 } : {}),
          requireReportedModel: true,
          input: [{ role: "user", content: plannerInput }],
          model: provider.model,
          fetchImpl,
          signal: own.signal,
          verbosity: "low",
          jsonMode: true,
          maxOutputTokens: 4096,
          ...(provider.thinkingLevel || selected?.name === "vertex-gemini" ? { thinkingLevel: provider.thinkingLevel || "LOW" } : {}),
        }).catch((error) => {
          // A model that does not take the thinking setting is asked once
          // more without it, rather than losing the plan.
          if (provider.thinkingLevel && error?.status === 400 && !own.signal.aborted) {
            adapterAttempts += 1;
            return provider.request({
              requireReportedModel: true,
              input: [{ role: "user", content: plannerInput }],
              fetchImpl,
              signal: own.signal,
              jsonMode: true,
              maxOutputTokens: 4096,
            });
          }
          throw error;
        });
        // The response's actual model is evidence, not the echoed request or
        // a generic alias. Discard unverified, late and truncated plans before
        // any capability is executed. Legacy Auto evidence stays optional.
        if (selected && (own.signal.aborted || response?.truncated)) {
          throw new AgentPlannerError("Избраният модел не върна навреме цял план.", "AGENT_PLANNER_SELECTED_INCOMPLETE");
        }
        if (selected && (response?.provider !== selected.name || response?.reportedModel !== selected.model)) {
          throw new AgentPlannerError("Избраният модел не е потвърден от доставчика.", "AGENT_PLANNER_SELECTED_MODEL_UNVERIFIED");
        }
        const content =
          typeof response === "string" ? response : response?.text || "";
        const plan = extractJsonObject(content, { strict: Boolean(selected) });
        if (selected && !Array.isArray(plan?.calls)) {
          throw new AgentPlannerError("Избраният модел не върна валиден план.", "AGENT_PLANNER_INVALID_RESPONSE");
        }
        if (plan) {
          const requests = sanitizeCapabilityPlan(plan, message);
          const rawModel = response?.reportedModel;
          const reportedModel = typeof rawModel === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/u.test(rawModel) ? rawModel : null;
          // Optional evidence only. Missing upstream model metadata must not
          // reject a usable plan or trigger another provider request.
          try {
            onPlannerReceipt?.(Object.freeze({
              provider: provider.name === "vertex" ? "vertex-gemini" : provider.name,
              reportedModel, adapterAttempts,
            }));
          } catch { /* evidence collection must not alter execution */ }
          return requests;
        }
        console.warn(`[Planner] ${provider.name} no-plan ${Date.now() - providerStart}ms`);
      } catch (error) {
        const code = error?.name === "AbortError" || own.signal.aborted
          ? "timeout"
          : error?.code || error?.name || "error";
        console.warn(`[Planner] ${provider.name} ${code} ${Date.now() - providerStart}ms`);
        if (selected) {
          if (error instanceof AgentPlannerError) throw error;
          throw new AgentPlannerError(
            "Избраният AI планировчик не върна проверим план.",
            own.signal.aborted ? "AGENT_PLANNER_TIMEOUT" : "AGENT_PLANNER_SELECTED_UNAVAILABLE",
          );
        }
        if (controller.signal.aborted) {
          timedOut = true;
          break;
        }
      } finally {
        clearTimeout(ownTimeout);
        controller.signal.removeEventListener("abort", stopOwn);
      }
    }
    if (timedOut) {
      throw new AgentPlannerError(
        "AI планировчикът не отговори навреме.",
        "AGENT_PLANNER_TIMEOUT",
      );
    }
    throw new AgentPlannerError(
      "AI планировчикът временно не е достъпен.",
      "AGENT_PLANNER_UNAVAILABLE",
    );
  } catch (error) {
    if (error instanceof AgentPlannerError) throw error;
    if (error?.name === "AbortError") {
      throw new AgentPlannerError(
        "AI планировчикът не отговори навреме.",
        "AGENT_PLANNER_TIMEOUT",
      );
    }
    throw new AgentPlannerError(
      "AI планировчикът временно не е достъпен.",
      "AGENT_PLANNER_UNAVAILABLE",
    );
  } finally {
    clearTimeout(timeout);
  }
}
