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

export function selectSmartModel({
  mode = "chat",
  explicitModel = undefined,
  message = "",
  assistant = null,
  hasImage = false,
  defaultProvider = "vertex-gemini",
  isProviderConfigured = () => false,
} = {}) {
  if (explicitModel) return explicitModel;
  if (!VERTEX_ROUTED_PROVIDERS.has(defaultProvider)) return undefined;
  const complexity = classifyTaskComplexity({ message, mode, assistant, hasImage });
  if (complexity === "complex") {
    if (isProviderConfigured("vertex-gemini")) return "vertex-gemini-2.5-flash";
    return undefined;
  }
  // Simple tasks prefer the economical open model when available, saving cost.
  if (mode === "chat" && isProviderConfigured("vertex-open")) {
    return "vertex-gemma-4-26b";
  }
  return undefined;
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
