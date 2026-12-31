import { resolveWorkAgentModel, resolveWorkAgentProvider } from "./workModeService.js";

// Smart routing between Chat and Work modes, task complexity model selection,
// automatic topic-based specialist matching in Chat mode, and clean Bulgarian
// orthography guidance.

const COMPLEX_SPECIALISTS = new Set([
  "programmer",
  "lawyer",
  "accountant",
  "business",
  "architect",
  "writer",
]);

const TOPIC_SPECIALIST_RULES = Object.freeze([
  {
    id: "programmer",
    pattern:
      /(?:програмир|код(?:а|ът|ът|ове)?|функция|скрипт|грешка\s+в\s+код|javascript|typescript|python|html|css|sql|react|node\.?js|api|github|commit|pull\s*request|regex|база\s+данни|деплой)/iu,
  },
  {
    id: "lawyer",
    pattern:
      /(?:договор|закон(?:а|ът|и)?|чл\.?\s*\d+|съд(?:а|ът|ебен)?|нотариус|пълномощно|правен|юридическ|обезщетение|наследство|трудов\s+кодекс|зддс|ззд)/iu,
  },
  {
    id: "accountant",
    pattern:
      /(?:счетовод|фактур|(?<![а-яёa-z])ддс(?![а-яёa-z])|данък|данъц|осигуровк|баланс|оборот|(?<![а-яёa-z])нап(?![а-яёa-z])|фирмена\s+сметка|декларация\s+по\s+чл|разходна\s+норма)/iu,
  },
  {
    id: "marketing",
    pattern:
      /(?:реклам|кампани|маркетинг|социалн[аи]\s+мреж|пост\s+за\s+(?:фейсбук|инстаграм|тикток|facebook|instagram|tiktok)|слоган|таргетиране|аудитория|конверси)/iu,
  },
  {
    id: "translator",
    pattern:
      /(?:преведи|превод\s+(?:на|от)\s+(?:английски|немски|френски|испански|руски|италиански|български)|translate\s+(?:to|into|from))/iu,
  },
  {
    id: "editor",
    pattern:
      /(?:поправи\s+(?:правопис|текст|граматик)|редактирай\s+(?:текст|писмо|имейл)|провери\s+правопис)/iu,
  },
  {
    id: "doctor",
    pattern:
      /(?:симптом|холестерол|кръвно\s+налягане|лекарств|диагноз|болка\s+в|температура\s+\d|изследван(?:е|ия)\s+на\s+кръв)/iu,
  },
  {
    id: "chef",
    pattern:
      /(?:рецепт|как\s+да\s+сготв|какво\s+да\s+сготв|вечеря\s+с|обяд\s+с|съставки\s+за|печене\s+на)/iu,
  },
  {
    id: "coach",
    pattern:
      /(?:тренировк|фитнес|калории|хранителен\s+режим|отслабван|упражнения\s+за|кардио)/iu,
  },
  {
    id: "business",
    pattern:
      /(?:бизнес\s+план|стартъп|ценообразуване|марж|печалба\s+и\s+загуба|конкурент(?:и|ен)|стратегия\s+за\s+продажби)/iu,
  },
  {
    id: "architect",
    pattern:
      /(?:архитектур|разпределение\s+на\s+(?:апартамент|къща|стая)|интериор(?:ен)?\s+дизайн|чертеж\s+на|квадратура)/iu,
  },
  {
    id: "artist",
    pattern:
      /(?:нарисувай|картинк|илюстраци|акварел|маслен[аи]\s+бои|портрет\s+на)/iu,
  },
  {
    id: "videographer",
    pattern:
      /(?:видео|клип|сценарий\s+за\s+видео|монтаж\s+на\s+видео|кадри\s+за)/iu,
  },
  {
    id: "poet",
    pattern:
      /(?:стихотворени|стихче|поема|рима\s+за|лирика)/iu,
  },
  {
    id: "musician",
    pattern:
      /(?:акорди\s+за|тоналност|аранжимент|мелодия\s+за|текст\s+за\s+песен)/iu,
  },
  {
    id: "carpenter",
    pattern:
      /(?:мебел|гардероб|кухненски\s+шкаф|разкрой|пдч|мдф|обков|панти\s+за\s+шкаф)/iu,
  },
  {
    id: "mechanic",
    pattern:
      /(?:автомонтьор|двигател|спирачк|съединител|масло\s+на\s+кола|obd|грешка\s+p0\d+|чука\s+в\s+окачването)/iu,
  },
  {
    id: "guide",
    pattern:
      /(?:екскурзи|маршрут\s+за\s+\d+\s+дни|забележителности\s+в|пътуване\s+до|почивка\s+в)/iu,
  },
  {
    id: "meteorologist",
    pattern:
      /(?:прогноза\s+за\s+времето|какво\s+ще\s+е\s+времето|ще\s+вали\s+ли|температурата\s+в)/iu,
  },
]);

const EXPLICIT_MEDIA_PATTERN =
  /(?:картинк|изображени|рисун|нарисувай|илюстраци|видео|клип|снимк|плакат|банер|лого|реклам|кампани|draw|image|picture|photo|video|clip|poster|banner|logo)/iu;

const COMPLEX_TASK_PATTERN =
  /(?:анализирай|сравни\s+подробно|архитектур|стратеги|бизнес\s+план|договор|напиши\s+(?:код|скрипт|функция|клас|тест|модул)|поправи\s+(?:бъг|грешка|код)|рефакторирай|одит|план\s+по\s+стъпки|таблица\s+с|документация|пресметни\s+подробно)/iu;

const SIMPLE_GREETING_PATTERN =
  /^(?:здравей(?:те)?|здрасти|привет|добро\s+утро|добър\s+ден|добър\s+вечер|как\s+си|мерси|благодаря|ок|да|не|супер|hi|hello|hey|thanks|ok)[.!?\s]*$/iu;

export function inferChatSpecialist(message) {
  const clean = typeof message === "string" ? message.trim() : "";
  if (!clean || clean.length < 4 || SIMPLE_GREETING_PATTERN.test(clean)) {
    return null;
  }
  for (const rule of TOPIC_SPECIALIST_RULES) {
    if (rule.pattern.test(clean)) return rule.id;
  }
  return null;
}

export function hasExplicitMediaIntent(message) {
  const clean = typeof message === "string" ? message.trim() : "";
  if (!clean) return false;
  return EXPLICIT_MEDIA_PATTERN.test(clean);
}

// A request to change the photo that came with the message. Questions about the
// photo, how-to questions, refusals and work whose result is not the picture
// (a description, a table, a calendar entry) stay with reading it.
const EDIT_QUOTED = /[„“"«][^„“”"«»]*[“”"»]/gu;
const EDIT_QUESTION =
  /^(?:(?:а|и|моля|please)[,\s]+)*(?:как(?:во|ви|ъв|ва)?|кой|коя|кое|кои|къде|кога|защо|колко|дали|опиши|прочети|преведи|what|who|where|when|why|which|how|describe|read|translate|should|is|are|does|do|did|will|(?:can|could) i)(?!\p{L})|(?:^|\s)(?:как да|how to|how (?:do|can) i)(?!\p{L})/iu;
// „Подобри ли се?“ asks; „Можеш ли да…“ requests.
const EDIT_YES_NO = /(?<!\p{L})ли(?!\p{L})/iu;
const EDIT_POLITE = /(?<!\p{L})(?:може(?:ш|те)?|бихте|би)(?!\p{L})/iu;
const EDIT_REFUSED =
  /(?<!\p{L})(?:не\s+(?:я\s+|го\s+|ми\s+)?(?:редактирай|ретуширай|обработвай|променяй|пипай|прави)|без\s+(?:да\s+(?:я\s+|го\s+)?)?(?:редакт|ретуш|обработ|промен|пипа)|(?:do not|don't|dont|without)\s+(?:edit|chang|modif|alter|retouch))/iu;
const EDIT_OTHER_RESULT =
  /(?<!\p{L})(?:описани|резюме|превод|таблиц|списък|списъка|текст|анализ|задач|напомн|календар|паметта|бележк|контакт|имейл|поща|документ|разход|фактур|договор|сум[аи]|сметк|касов|drive|descri|summary|translat|table|list|text|task|remind|calendar|memory|note|contact|e-?mail|document|expense|invoice|contract|receipt|recipe|total|numbers)/iu;
const EDIT_DIRECT =
  /(?<!\p{L})(?:редактирай|редактираш|редактирате|ретуширай|ретушираш|разкраси|подмлади|отслаби|edit|retouch|enhance|photoshop|restyle|colori[sz]e|beautify)(?!\p{L})/iu;
const EDIT_CHANGE =
  /(?<!\p{L})(?:добави|махни|премахни|изтрий|смени|замени|промени|сложи|изрежи|оцвети|изсветли|подобри|изчисти|обработи|add|remove|erase|delete|replace|change|swap|crop|improve|brighten)(?!\p{L})/iu;
// „Направи …“ changes the picture only when what follows is the picture, the
// people on it or a comparison („по-хубава“, „по млади“); „направи рецепта по
// тази снимка“ does not.
const BG_MAKE = String.raw`(?:направи|направиш|превърни)(?:\s+(?:ми|малко|тази|тая))*`;
const BG_TARGET = String.raw`(?:снимк\p{L}*|фото\p{L}*|картин\p{L}*|фона|интериора|я|го|ги|ни|нас|ме|мен)`;
const BG_LOOK = String.raw`(?:по-\p{L}+|по\s+(?:хубав|красив|млад|слаб|светл|тъмн|ярк|весел|добр|празнич)\p{L}*|празнич\p{L}*|черно[\s-]?бял\p{L}*|цветн\p{L}*|в\s+стил|като\s+(?:рисунка|картина|портрет|анимация)|на\s+(?:рисунка|картина|портрет|анимация))`;
const EN_MAKE = String.raw`(?:make|turn)\s+(?:me|us|it|them|this(?:\s+(?:photo|picture|image))?|(?:the|our|my)\s+(?:photo|picture|image|background|interior|room|sky|colou?rs))`;
const EN_LOOK = String.raw`(?:younger|slimmer|thinner|better|nicer|prettier|brighter|darker|sharper|festive|black[\s-]and[\s-]white|more\s+\p{L}+|look|into)`;
const EDIT_LOOK = new RegExp(
  String.raw`(?<!\p{L})(?:${BG_MAKE}\s+(?:${BG_TARGET}(?!\p{L}).{0,60}?(?<!\p{L})${BG_LOOK}|${BG_LOOK})|${EN_MAKE}(?!\p{L}).{0,60}?(?<!\p{L})${EN_LOOK})(?!\p{L})`,
  "iu",
);

export function isImageEditRequest(message) {
  const clean = typeof message === "string" ? message.replace(EDIT_QUOTED, " ").trim() : "";
  if (!clean || EDIT_QUESTION.test(clean) || EDIT_REFUSED.test(clean) || EDIT_OTHER_RESULT.test(clean)) return false;
  if (EDIT_YES_NO.test(clean) && !EDIT_POLITE.test(clean)) return false;
  return EDIT_DIRECT.test(clean) || EDIT_CHANGE.test(clean) || EDIT_LOOK.test(clean);
}

const DIRECT_VIDEO_OR_CAMPAIGN_PATTERN =
  /(?:видео|клип|реклам|кампани|сценарий|video|clip|campaign|script)/iu;

const DIRECT_IMAGE_PATTERNS = Object.freeze([
  /^(?:моля(?:,\s*|\s+))?(?:направи|създай|генерирай)\s+(?:ми\s+)?(?:(\d)\s+)?(?:една\s+|две\s+|три\s+|четири\s+)?(?:картинк[аи]|картин[аи]|изображени[ея]|илюстраци[яи])\s*(?:(?:на|за|с|от)\s+)?([\s\S]+)$/iu,
  /^(?:моля(?:,\s*|\s+))?нарисувай\s+(?:ми\s+)?(?:(\d)\s+)?(?:една\s+|две\s+|три\s+|четири\s+)?(?:(?:картинк[аи]|картин[аи]|изображени[ея])\s+)?(?:(?:на|за|с)\s+)?([\s\S]+)$/iu,
  /^(?:please\s+)?(?:draw|generate|create|make)\s+(?:me\s+)?(?:(?:a|an|(\d))\s+)?(?:pictures?|images?|illustrations?)\s*(?:of\s+)?([\s\S]+)$/iu,
  /^(?:please\s+)?draw\s+(?:me\s+)?(?:a|an)?\s*([\s\S]+)$/iu,
]);

const BG_COUNT_WORDS = new Map([
  ["една", 1],
  ["две", 2],
  ["три", 3],
  ["четири", 4],
]);

// Recognizes a direct "make/draw picture ..." command regardless of model,
// mode, or specialist so image generation starts immediately without an extra
// confirmation turn. Leaves multi-media ad/campaign/video requests to the AI.
export function parseDirectImageRequest(message) {
  const clean = typeof message === "string" ? message.trim() : "";
  if (!clean || clean.length < 8 || clean.length > 1500) return null;
  if (DIRECT_VIDEO_OR_CAMPAIGN_PATTERN.test(clean)) return null;
  for (const pattern of DIRECT_IMAGE_PATTERNS) {
    const match = pattern.exec(clean);
    if (!match) continue;
    const rawCount = match.length === 3 ? match[1] : undefined;
    const rawPrompt = (match.length === 3 ? match[2] : match[1] || "").trim();
    if (rawPrompt.length < 3) return null;
    let count = rawCount ? Number.parseInt(rawCount, 10) : 1;
    if (!rawCount) {
      const wordMatch = /\b(една|две|три|четири)\b/iu.exec(clean.slice(0, 40));
      if (wordMatch) count = BG_COUNT_WORDS.get(wordMatch[1].toLowerCase()) || 1;
    }
    count = Math.max(1, Math.min(4, Number.isFinite(count) ? count : 1));
    return {
      count,
      prompt: rawPrompt.slice(0, 1500),
    };
  }
  return null;
}

export function classifyTaskComplexity({
  message = "",
  mode = "chat",
  assistant = null,
  hasImage = false,
} = {}) {
  const clean = typeof message === "string" ? message.trim() : "";
  if (!clean || SIMPLE_GREETING_PATTERN.test(clean)) return "simple";
  if (hasImage) return "complex";
  if (mode === "work") {
    return clean.length >= 25 || COMPLEX_TASK_PATTERN.test(clean)
      ? "complex"
      : "simple";
  }
  const assistantId =
    typeof assistant === "string" ? assistant : assistant?.id || "";
  if (COMPLEX_SPECIALISTS.has(assistantId) && clean.length >= 40) {
    return "complex";
  }
  if (clean.length >= 220 || clean.includes("```") || COMPLEX_TASK_PATTERN.test(clean)) {
    return "complex";
  }
  return "simple";
}

const VERTEX_ROUTED_PROVIDERS = new Set(["gemini", "vertex-gemini", "vertex-open"]);

// Keep the owner's strong Gemini default and the already configured, one-unit
// DeepSeek text model. Auto never chooses a premium external provider or Gemma
// just because its credentials exist. Configuration is not proof of health.
export const AUTO_AVATAR_MODEL = "vertex-gemini-3.8-flash";
export const AUTO_FALLBACK_MODEL = "vertex-deepseek-v4.1-flash";

/**
 * @typedef {"explicit"|"vision"|"code-text"|"complex-general"|"plain-chat"|"configured-default"} RoutingReason
 * @typedef {{ modelId?: string, reason: RoutingReason, complexity: "simple"|"complex" }} SmartModelDecision
 */
export function resolveSmartModel({
  mode = "chat",
  explicitModel = undefined,
  message = "",
  assistant = null,
  workRole = null,
  allowCodeRouting = true,
  hasImage = false,
  defaultProvider = "vertex-gemini",
  isProviderConfigured = () => false,
} = {}) {
  const complexity = classifyTaskComplexity({ message, mode, assistant, hasImage });
  const result = (modelId, reason) => Object.freeze({ modelId, reason, complexity });
  if (explicitModel && explicitModel !== "auto") return result(explicitModel, "explicit");
  if (!VERTEX_ROUTED_PROVIDERS.has(defaultProvider) || !isProviderConfigured("vertex-gemini"))
    return result(undefined, "configured-default");
  if (hasImage) return result(AUTO_AVATAR_MODEL, "vision");
  const assistantId = typeof assistant === "string" ? assistant : assistant?.id;
  // Structured code context, selected coding role, or existing specialist
  // matcher; context/complexity matter, not a single new keyword or phrase.
  const codeText = typeof message === "string" && message.includes("```");
  const codingSpecialist = assistantId === "programmer" || workRole === "coder";
  if (allowCodeRouting && complexity === "complex" && (codeText || codingSpecialist) && isProviderConfigured("vertex-open"))
    return result(AUTO_FALLBACK_MODEL, "code-text");
  return result(AUTO_AVATAR_MODEL, complexity === "complex" ? "complex-general" : "plain-chat");
}

// Keep the existing public selector contract for call sites.
export function selectSmartModel(options) {
  return resolveSmartModel(options).modelId;
}

// A single request gets at most two configured adapters, and no open
// text endpoint ever serves as an image backup. No trial fan-out.
export function resolveAutoModelAttempts({
  decision,
  defaultProvider,
  isProviderConfigured,
  hasImage = false,
} = {}) {
  const provider = resolveWorkAgentProvider(decision?.modelId) || defaultProvider;
  const model = resolveWorkAgentModel(decision?.modelId);
  const primary = provider && isProviderConfigured(provider) ? [{ provider, model }] : [];
  const backupId = provider === "vertex-gemini" && !hasImage ? AUTO_FALLBACK_MODEL : AUTO_AVATAR_MODEL;
  const backupProvider = resolveWorkAgentProvider(backupId);
  if (backupProvider !== provider && isProviderConfigured(backupProvider)) {
    primary.push({ provider: backupProvider, model: resolveWorkAgentModel(backupId) });
  }
  return primary;
}

const KNOWN_MODEL_REJECTIONS = new Set([
  "OPENAI_NOT_CONFIGURED", "GEMINI_NOT_CONFIGURED", "GROK_NOT_CONFIGURED", "GROQ_NOT_CONFIGURED", "CLAUDE_NOT_CONFIGURED",
  "VERTEX_GEMINI_DISABLED", "VERTEX_GEMINI_API_DISABLED", "VERTEX_GEMINI_MODEL_NOT_FOUND",
  "VERTEX_GEMINI_UNAUTHORIZED", "VERTEX_GEMINI_ADC_AUTH_FAILED", "VERTEX_GEMINI_NOT_CONFIGURED",
  "VERTEX_OPEN_MODEL_DISABLED", "VERTEX_OPEN_MODEL_AUTH_FAILED", "VERTEX_OPEN_MODEL_NOT_FOUND",
]);

// Only known configuration/auth/model rejection is safe to retry. Never
// retry a budget, policy, safety, quota, timeout or unknown transport result.
export function isKnownAutoModelRejection(error) {
  if (!["NovariumError", "VertexAiGeminiError", "VertexOpenModelError"].includes(error?.name)) return false;
  return KNOWN_MODEL_REJECTIONS.has(error.code) ||
    (error.status === 401 && /^(OPENAI|GEMINI|GROK|GROQ|CLAUDE)_UPSTREAM_ERROR$/u.test(error.code || ""));
}

// Whether an "auto" chat turn counts as plain talk. Plain talk stays free for
// a member whatever model answers it, as it was when Gemma answered it.
export function isAutoSimpleChat({ mode = "chat", explicitModel, message = "", assistant = null, hasImage = false } = {}) {
  if (mode !== "chat" || explicitModel) return false;
  return classifyTaskComplexity({ message, mode, assistant, hasImage }) === "simple";
}

export function buildModeBehaviorRule({ mode = "chat", language = "bg" } = {}) {
  const english = String(language || "").toLowerCase().startsWith("en");
  if (english) {
    return mode === "work"
      ? "[MODE: WORK] Focus directly on executing the task with concrete, verifiable results instead of small talk. When user choice is needed, present 2-3 short numbered options (1., 2., 3.) so the user can reply with a number or 'yes'."
      : "[MODE: CHAT] Keep this a natural, helpful conversation. Do not offer or trigger images, video, or heavy work plans unless the user explicitly asks for them. When presenting options, number them clearly (1., 2., 3.) so the user can reply with a number or 'yes'.";
  }
  const orthographyRule =
    "Пиши на безупречен, граматически правилен и естествен български език — без правописни, граматически или машинни грешки, без измислени думи и без излишни чуждици.";
  if (mode === "work") {
    return `[РЕЖИМ РАБОТА] Действай директно по задачата без излишни уводи и празни приказки. Използвай наличните инструменти и давай конкретен готов резултат. Когато е нужен избор от човека, предложи 2–3 кратки номерирани варианта (1., 2., 3.), за да може да отговори само с цифра или „да“. ${orthographyRule}`;
  }
  return `[РЕЖИМ ЧАТ] Води естествен, спокоен и полезен разговор. Не предлагай и не пускай картинки, видео или тежки работни планове, освен ако човекът изрично не го поиска. Когато даваш варианти за избор, номерирай ги кратко с 1., 2., 3., за да може човекът да отговори само с цифра или „да“. ${orthographyRule}`;
}
