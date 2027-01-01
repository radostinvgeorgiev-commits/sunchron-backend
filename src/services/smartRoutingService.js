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

// A request to change the photo that came with the message. It needs both an
// editing action and something in the picture, in the same part of the
// message. What a part refuses („без да променяш лицата“, „don't crop“) is cut
// away and does not cancel another part that asks for a change.
const EDIT_QUOTED = /[„“"«][^„“”"«»]*[“”"»]|(?<!\p{L})['‘][^'‘’]*['’](?!\p{L})/gu;
// Asking how it is done, whether to do it or what would happen is not asking
// to have it done. The question reaches to the end of its sentence, with every
// action it lists, unless a clear order of its own starts: „но…“, „…, please
// …“, or a Bulgarian imperative („…, махни го“). An English verb after a comma
// stays part of the question.
const ASKS_HOW = String.raw`как\s+(?:да|се|мога|може|можеш|става|бих|трябва)|как\s+(?:човек\s+)?(?:маха|сменя|изрязва|добавя|редактира)|по\s+какъв\s+начин|обясни(?:ш|те)?|научи\s+ме|инструкции|упътване|(?:стъпки(?:те)?|съвети?)\s+(?:за|как)|how(?!\s+(?:we|it|i|they)\s+(?:would|will|might)\s+look)\s+(?:to|do|does|can|could|would|should|might|i|you|one|we)|explain|instructions|teach\s+me|walk\s+me\s+through|(?:give|list|show|tell)\s+me\s+(?:the\s+)?steps|(?:tips|guide)\s+(?:on|for|to|me)|(?:what\s+is|what['’]s)\s+(?:the|a)\s+(?:best\s+)?way`;
const ASKS_WHETHER = String.raw`дали|какво\s+(?:ще|би)\s+(?:стане|станало|се\s+случи)|какво\s+ако|какво\s+(?:мислиш|смяташ|ще\s+кажеш)|(?:мислиш|смяташ|препоръчваш|трябва|струва|по-добре|добре)\s+ли|да\s+\p{L}+\s+ли|посъветвай\p{L}*|чудя\s+се|не\s+съм\s+сигур\p{L}*|(?:искам|бих\s+искал[а]?)\s+да\s+(?:знам|разбера|науча)|(?:мнението|съвета)\s+ти|whether|(?:tell|ask)\p{L}*\s+(?:me\s+)?if|if\s+(?:i|we)\s+should|should\s+(?:i|we)|what\s+if|what\s+(?:would\s+|will\s+)?happens?|(?:want|like|need)\s+to\s+know|let\s+me\s+know|wonder(?:ing|ed)?|not\s+sure|do\s+you\s+(?:think|recommend)|would\s+you\s+(?:recommend|suggest)|is\s+it\s+(?:a\s+good|better|worth)|advice|opinion`;
const ORDER_AGAIN_BG = "(?:махни|премахни|смени|замени|добави|сложи|направи|изрежи|изсветли|подобри|изчисти|редактирай|ретуширай)";
const ADVICE_ENDS = String.raw`[.!?;\n]|\s(?:но|а|обаче|but|however|instead)\s|,\s*(?:(?:and|и)\s+)?(?=(?:please|just|now|then\s+please|can\s+you|could\s+you|моля|можеш|можете|а\s+сега|сега|${ORDER_AGAIN_BG})(?!\p{L}))|\s(?:и|and)\s+(?=(?:please|моля|${ORDER_AGAIN_BG})(?!\p{L}))`;
const EDIT_ADVICE = new RegExp(
  String.raw`(?<!\p{L})(?:${ASKS_HOW}|${ASKS_WHETHER})(?!\p{L})[\s\S]*?(?=${ADVICE_ENDS}|$)`,
  "giu",
);
// „I want to crop this, how do I do that?“ is the question, not an order.
const EDIT_OWN_WISH = /^i(?:\s+(?:want|need)|\s+would\s+like|['’]d\s+like)\s+to(?!\p{L})/iu;
const EDIT_PART = /[,.;!?:\n]+|\s(?:но|а|обаче|but|however)\s|\sи\s(?=(?:махни|премахни|смени|замени|добави|сложи|направи|изрежи|изсветли|подобри|изчисти|редактирай|ретуширай)(?!\p{L}))/iu;
const EDIT_REFUSED =
  /(?<!\p{L})(?:не\s+(?:искам|желая|трябва|бива|е\s+нужно|(?:я\s+|го\s+|ги\s+|ми\s+)?(?:редакт|ретуш|обработ|пром[еия]|пипа|мах|сме[ниея]|добав|изрязв|изреж|изтри|правя|прави))|недей|без\s+(?:да(?!\p{L})|редакц|промен|обработк|ретуш)|don['’]?t(?!\p{L})|do\s+not|never|no\s+need|not\s+to|without\s+(?:any\s+)?(?:\p{L}+ing|edits?|changes?))[\s\S]*$/iu;
const EDIT_QUESTION =
  /^(?:(?:а|и|моля|please)\s+)*(?:как(?:во|ви|ъв|ва)?|кой|коя|кое|кои|къде|кога|защо|колко|дали|опиши|прочети|преведи|what|who|where|when|why|which|how|describe|read|translate|should|is|are|does|do|did|will|might|may|would(?!\s+you)|could(?!\s+(?:you|we))|can\s+i|could\s+i)(?!\p{L})/iu;
// „Подобри ли се?“ asks; „Можеш ли да…“ requests.
const EDIT_YES_NO = /(?<!\p{L})ли(?!\p{L})/iu;
const EDIT_POLITE = /(?<!\p{L})(?:може(?:ш|те)?|бихте|би)(?!\p{L})/iu;
// The result would be something other than the picture.
const EDIT_OTHER_RESULT =
  /(?<!\p{L})(?:описани|резюме|превод|таблиц|списък|списъка|анализ|задач|напомн|календар|паметта|бележк|контакт|имейл|поща|документ|разход|фактур|договор|профил|акаунт|разговор|сум[аи]|сметк|касов|drive|descri|summary|translat|table|list|task|remind|calendar|memory|note|contact|e-?mail|document|expense|invoice|contract|profile|account|conversation|receipt|recipe|total|numbers)/iu;
const word = (list) => new RegExp(String.raw`(?<!\p{L})(?:${list})(?!\p{L})`, "iu");
const EDIT_DIRECT = word("редактирай|редактираш|редактирате|ретуширай|ретушираш|разкраси|подмлади|отслаби|edit|retouch|enhance|photoshop|restyle|colori[sz]e|beautify");
const EDIT_CHANGE = word("(?:добави|махни|премахни|смени|замени|промени|сложи|изрежи|оцвети|изсветли|подобри|изчисти)(?:те)?|добавиш|махнеш|премахнеш|смениш|замениш|промениш|сложиш|изрежеш|оцветиш|изсветлиш|подобриш|изчистиш|изтрий|изтриеш|обработи|add|remove|erase|delete|replace|change|swap|crop|improve|brighten|put");
// Something one can see on a photo.
const EDIT_SEEN = word(String.raw`(?:снимк|фото|фон|кадър|кадъра|картин|изображени|интериор|стая|неб[ое]|лиц|очи|кос|усмивк|зъб|дрех|риза|рокл|очила|шапк|украс|отблясък|отблясъц|сенк|петн|бръчк|пъпк|хора|човек|мъж|жен|дете|кола|куче|котк|маса|стол|стена|бутилк|чаш|надпис|лого|рамк|цвет|светлин|яркост|контраст|сняг|балон|дърв|шум)\p{L}*|зад\s+(?:нас|мен)|(?:photo|picture|image|background|backdrop|interior|room|sky|face|eye|hair|smile|teeth|tooth|cloth(?:es|ing)|shirt|dress|glasses|hat|decor(?:ation)?|glare|reflection|shadow|blemish|wrinkle|acne|person|people|man|woman|car|dog|cat|table\s?cloth|watermark|logo|frame|colou?r|lighting|lights?|brightness|contrast|snow|balloon|tree|wall|bottle|noise|blur|red[\s-]?eye)(?:s|es)?|behind\s+(?:us|me)`);
// „Retouch it“, „Махни го“: the attached photo is what is pointed at.
const EDIT_IT = /^(?:(?:а|и|моля|please|can\s+you|could\s+you|можеш\s+ли\s+да)\s+)*\p{L}+\s+(?:it|this|them|us|me|я|го|ги|ни|нас|ме|тази|тая)(?:\s+(?:please|моля|малко))*$/iu;
// Words added to a picture („добави текст върху снимката“).
const EDIT_TEXT = word(String.raw`текст\p{L}*|text|caption`);
const EDIT_ON_PHOTO = /(?<!\p{L})(?:(?:върху|на|по|от|в)\s+(?:тази\s+)?(?:снимк|фото|картин|изображени)|(?:on|onto|to|in|from)\s+(?:the\s+|this\s+|my\s+|our\s+)?(?:photo|picture|image))/iu;
// „Направи …“ changes the picture only when what follows is the picture, the
// people on it or how it should look; „направи рецепта по тази снимка“ does not.
const BG_MAKE = String.raw`(?:направи|направиш|направите|превърни)(?:\s+(?:ми|малко|тази|тая))*`;
const BG_SCENE = String.raw`(?:снимк\p{L}*|фото\p{L}*|картин\p{L}*|фона|интериора)`;
const BG_PERSON = "(?:я|го|ги|ни|нас|ме|мен)";
const BG_ADJECTIVE = String.raw`(?:(?:по[\s-])(?:хубав|красив|млад|слаб|светл|тъмн|ярк|остр|ясн|цветн|весел|добр|празнич)\p{L}*|празнич\p{L}*|черно[\s-]?бял\p{L}*|цветн\p{L}*|в\s+стил|като\s+(?:рисунка|картина|портрет|анимация)|на\s+(?:рисунка|картина|портрет|анимация))`;
const EN_MAKE = String.raw`(?:make|turn)\s+(?:me|us|it|them|this(?:\s+(?:photo|picture|image))?|(?:the|our|my)\s+(?:photo|picture|image|background|interior|room|sky|colou?rs))`;
const EN_LOOK = String.raw`(?:younger|slimmer|thinner|better|nicer|prettier|brighter|darker|sharper|festive|black[\s-]and[\s-]white|more\s+\p{L}+|look|into)`;
const EDIT_LOOK = new RegExp(
  String.raw`(?<!\p{L})(?:${BG_MAKE}\s+(?:${BG_SCENE}(?!\p{L}).{0,60}?(?<!\p{L})(?:по-\p{L}+|${BG_ADJECTIVE})|${BG_PERSON}(?!\p{L}).{0,60}?(?<!\p{L})${BG_ADJECTIVE}|${BG_ADJECTIVE})|${EN_MAKE}(?!\p{L}).{0,60}?(?<!\p{L})${EN_LOOK})(?!\p{L})`,
  "iu",
);

// Deleting the attached file or filing it away is not an edit of its pixels:
// „изтрий снимката“, „добави я в албума“. „Махни снимката на стената“ and
// „премахни човека от снимката“ name something else and stay edits.
const FILE_PHOTO = String.raw`(?:(?:the|this|that|my|our|attached|uploaded|whole|тази|тая|моята|нашата|приложената|прикачената|качената|цялата|последната)\s+)*(?:снимк\p{L}*|фото\p{L}*|изображени\p{L}*|файл\p{L}*|photo(?:graph)?|image|picture|file)(?!\p{L})`;
const FILE_PLACE = String.raw`(?:албум|галери|папк|библиотек|архив|колекци|любим|телефон|чат|album|gallery|folder|library|archive|collection|favou?rites|phone|chat|camera\s+roll)\p{L}*`;
const FILE_DISCARD = "(?:изтрий|изтриеш|махни|махнеш|премахни|премахнеш|delete|remove|erase)";
const FILE_MOVE = "(?:добави|добавиш|сложи|сложиш|премести|преместиш|запази|запазиш|качи|качиш|add|put|move|save|upload)";
const FILE_MANAGEMENT = new RegExp(
  String.raw`(?<!\p{L})(?:(?:${FILE_DISCARD}|${FILE_MOVE})\s+${FILE_PHOTO}\s+(?:от|в|във|към|from|to|in|into)\s+(?:\p{L}+\s+){0,2}?${FILE_PLACE}|${FILE_DISCARD}\s+${FILE_PHOTO}(?:\s+(?:моля|сега|веднага|напълно|завинаги|please|now|permanently|for\s+me))*$)`,
  "iu",
);

function asksToEdit(part) {
  if (!part || EDIT_QUESTION.test(part) || (EDIT_YES_NO.test(part) && !EDIT_POLITE.test(part))) return false;
  if (EDIT_OTHER_RESULT.test(part) || FILE_MANAGEMENT.test(part)) return false;
  if (EDIT_LOOK.test(part)) return true;
  const change = EDIT_CHANGE.test(part);
  if (!change && !EDIT_DIRECT.test(part)) return false;
  return EDIT_SEEN.test(part) || (EDIT_IT.test(part) && !/(?<!\p{L})(?:изтрий|изтриеш|delete)(?!\p{L})/iu.test(part)) || (change && EDIT_TEXT.test(part) && EDIT_ON_PHOTO.test(part));
}

// An order is an imperative or a polite request. A part with a condition („if…“,
// „ако…“) is a supposition, and a sentence that ends in „?“ asks something
// unless it is worded as a request. When in doubt the photo is only read.
const EDIT_POLITE_IF = /(?<!\p{L})(?:if\s+(?:you\s+(?:can|could|like)|possible)|ако\s+(?:може(?:ш|те)?|обичаш|е\s+възможно))(?=\s*(?:[,.;!?]|$))/giu;
const EDIT_SUPPOSED = /(?<!\p{L})(?:(?<!as\s)(?<!even\s)if|unless|ако|щеше)(?!\p{L})/iu;
const EDIT_REQUEST = /(?<!\p{L})(?:(?:can|could|will|would)\s+(?:you|we)|please|pls|моля|(?:можеш|можете|може|бихте|би)\s+ли)(?!\p{L})/iu;
const EDIT_CONTRAST = /(\s(?:но|а|обаче|but|however|instead)\s)/iu;

// The message without its suppositions and its questions.
function withoutSuppositions(text) {
  return (text.replace(EDIT_POLITE_IF, " ").match(/[^.!?\n]+[.!?]*|[.!?\n]+/gu) || [])
    .map((sentence) => {
      const parts = sentence.split(EDIT_CONTRAST);
      return parts
        .map((part, index) => {
          if (index % 2) return part;
          const asked = index === parts.length - 1 && part.includes("?") && !EDIT_REQUEST.test(part);
          return asked || EDIT_SUPPOSED.test(part) ? "." : part;
        })
        .join("");
    })
    .join(" ");
}

export function isImageEditRequest(message) {
  if (typeof message !== "string") return false;
  const quoted = withoutSuppositions(message.replace(EDIT_QUOTED, " "));
  const ordered = quoted.replace(EDIT_ADVICE, " ");
  return ordered
    .split(EDIT_PART)
    .map((part) => part.replace(EDIT_REFUSED, " ").trim())
    .some((part) => !(ordered !== quoted && EDIT_OWN_WISH.test(part)) && asksToEdit(part));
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
